const Order = require('../models/Order');
const Product = require('../models/Product');
const Retailer = require('../models/Retailer');
const Delivery = require('../models/Delivery');
const InventoryTransaction = require('../models/InventoryTransaction');
const AuditLog = require('../models/AuditLog');
const TradeScheme = require('../models/TradeScheme');
const StockBatch = require('../models/StockBatch');
const {
  evaluateCartPricingAndSchemes,
  round2,
} = require('./pricingAndSchemeService');
const {
  allocateBatchFEFO,
  calculateInventoryCOGS,
} = require('./wmsService');
const {
  assertValidOrderTransition,
  assertGenericStatusEndpointAllowed,
  STOCK_RESERVED_STATUSES,
} = require('../utils/orderStateMachine');
const { runInTransaction, withSession } = require('../utils/transaction');
const { evaluateGeofence, isValidCoordinate } = require('../utils/geofence');
const { recordPaymentInSession } = require('./ledgerService');

const READY_CASH_DISCOUNT = 2.0;

/**
 * Pure helper: normalizes and aggregates duplicate product lines in an order payload.
 * Preserves optional unitPrice override when converting quotations/estimates/projects.
 */
function aggregateOrderItems(rawItems) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    return [];
  }
  const byProduct = new Map();
  for (const item of rawItems) {
    const productId = String(item?.product || item?.productId || item?.id || '').trim();
    const quantity = Number(item?.quantity ?? item?.qty);
    if (!productId || !Number.isFinite(quantity) || quantity <= 0) {
      const err = new Error('Each order item must have a valid product ID and positive quantity.');
      err.statusCode = 400;
      throw err;
    }
    const unitPriceRaw = item?.unitPrice ?? item?.quotedPrice ?? item?.price;
    const unitPrice = unitPriceRaw !== undefined && Number.isFinite(Number(unitPriceRaw))
      ? Number(unitPriceRaw)
      : undefined;

    const existing = byProduct.get(productId);
    if (existing) {
      existing.quantity += quantity;
    } else {
      const entry = { product: productId, quantity };
      if (unitPrice !== undefined) entry.unitPrice = unitPrice;
      byProduct.set(productId, entry);
    }
  }
  return Array.from(byProduct.values());
}

/**
 * Atomically creates an Order with credit checks, Ready Cash bypass, atomic $gte stock
 * reservation, retailer balance update, inventory ledger, and optional in-tx callback
 * (used by quotation, estimate, and project-order conversions).
 */
async function createOrderAtomic({
  retailerId,
  salesmanId,
  actorId,
  items,
  deliveryInfo,
  paymentTerms = 'Credit',
  gpsCoordinates = null,
  clientSyncId = null,
  discountOverride = null,
  promoCode = '',
  ipAddress = '',
  sourceReason = 'Order Reserved',
  beforeCommit = null,
}) {
  const normalizedItems = aggregateOrderItems(items);
  if (normalizedItems.length === 0) {
    const err = new Error('Order items are required.');
    err.statusCode = 400;
    throw err;
  }

  const normalizedTerms = paymentTerms === 'Ready Cash' ? 'Ready Cash' : 'Credit';
  const isReadyCash = normalizedTerms === 'Ready Cash';

  return runInTransaction(async (session, { registerCompensation }) => {
    const retailer = await Retailer.findById(retailerId).session(session || null);
    if (!retailer) {
      const err = new Error('Retailer not found.');
      err.statusCode = 404;
      throw err;
    }

    // Ready Cash bypasses both creditFrozen and creditLimit; Credit orders are blocked if frozen
    if (!isReadyCash && retailer.creditFrozen) {
      const err = new Error(
        `Credit is frozen for ${retailer.shopName}${retailer.freezeReason ? `: ${retailer.freezeReason}` : ''}.`
      );
      err.statusCode = 403;
      throw err;
    }

    const hasExplicitDiscountOverride =
      discountOverride !== null && Number.isFinite(Number(discountOverride)) && Number(discountOverride) >= 0;

    const evalRes = await evaluateCartPricingAndSchemes({
      retailer,
      normalizedItems,
      paymentTerms: normalizedTerms,
      promoCode: hasExplicitDiscountOverride ? '' : promoCode,
      session,
    });

    if (!hasExplicitDiscountOverride && promoCode && evalRes.promoCodeError) {
      const err = new Error(evalRes.promoCodeError);
      err.statusCode = 400;
      throw err;
    }

    const { productMap } = evalRes;
    const warnings = [...evalRes.warnings];
    const orderItems = [];

    for (const item of evalRes.pricedItems) {
      const product = item.productDoc;
      if (product.inventory.stockCount < item.quantity) {
        const err = new Error(`Insufficient stock for ${product.name}`);
        err.statusCode = 400;
        throw err;
      }
      orderItems.push({
        product: product._id,
        quantity: item.quantity,
        wholesalePriceAtTime: item.unitPrice,
        subTotal: item.subTotal,
        isFreeItem: false,
        rateSheetApplied: item.rateSheetApplied || null,
        locationSnap: item.locationSnap || 'Unassigned',
      });
    }

    const grossTotal = evalRes.grossTotal;
    let schemeDiscountAmt = 0;
    let readyCashDiscountAmt = 0;
    let discountAmt = 0;
    let appliedSchemes = [];
    let pendingFreeItems = [];

    if (hasExplicitDiscountOverride) {
      discountAmt = round2(Number(discountOverride));
    } else {
      schemeDiscountAmt = evalRes.schemeDiscountTotal;
      readyCashDiscountAmt = evalRes.readyCashDiscount;
      discountAmt = evalRes.totalDiscount;
      appliedSchemes = evalRes.appliedSchemes.map((s) => ({
        schemeId: s.schemeId,
        name: s.name,
        type: s.type,
        code: s.code || '',
        discountAmount: s.discountAmount,
        freeItems: (s.freeItems || []).map((fi) => ({
          product: fi.product,
          quantity: fi.quantity,
          valuation: fi.valuation,
        })),
        schemeLiability: s.schemeLiability,
        budgetExceeded: Boolean(s.budgetExceeded),
      }));
      pendingFreeItems = [...evalRes.freeItems];
    }

    const netPayable = round2(Math.max(0, grossTotal - discountAmt));

    // Fix F-19: use nullish coalescing so explicit creditLimit: 0 is respected, and compare netPayable
    const currentDebt = Number(retailer.outstandingBalance ?? 0);
    const limit = Number(retailer.creditLimit ?? 50000);
    const isOverLimit = isReadyCash ? false : (currentDebt + netPayable > limit);

    let finalStatus = 'Pending';
    const reservedTxDocs = [];
    const skippedFreeSchemeIds = new Set();

    if (!isOverLimit) {
      // Bulk-load ACTIVE StockBatches only for batch/serial-tracked SKUs (zero N+1, opt-in)
      const trackedProductIds = [...new Set(
        [...evalRes.pricedItems, ...pendingFreeItems]
          .map((it) => String(it.product))
          .filter((pid) => {
            const p = productMap.get(pid);
            return p && p.trackingMode && p.trackingMode !== 'NONE';
          })
      )];
      const batchesByProduct = new Map();
      if (trackedProductIds.length > 0) {
        const activeBatches = await StockBatch.find({
          product: { $in: trackedProductIds },
          status: 'ACTIVE',
          qtyAvailable: { $gt: 0 },
        })
          .session(session || null)
          .lean();
        for (const b of activeBatches) {
          const pid = String(b.product);
          if (!batchesByProduct.has(pid)) batchesByProduct.set(pid, []);
          batchesByProduct.get(pid).push({ ...b });
        }
      }

      // 1. Reserve paid items atomically (hard-fail 400 if stock short; 409 if tracked FEFO batch stock short)
      for (let idx = 0; idx < evalRes.pricedItems.length; idx += 1) {
        const item = evalRes.pricedItems[idx];
        const prod = productMap.get(String(item.product));
        const isTracked = Boolean(prod?.trackingMode && prod.trackingMode !== 'NONE');

        const updated = await Product.findOneAndUpdate(
          {
            _id: item.product,
            'inventory.stockCount': { $gte: item.quantity },
          },
          { $inc: { 'inventory.stockCount': -item.quantity } },
          withSession(session, { new: true })
        );
        if (!updated) {
          const productName = prod?.name || item.product;
          const err = new Error(`Insufficient stock for ${productName}`);
          err.statusCode = 400;
          throw err;
        }
        registerCompensation(async () => {
          await Product.findByIdAndUpdate(item.product, {
            $inc: { 'inventory.stockCount': item.quantity },
          });
        });

        if (isTracked) {
          const prodBatches = batchesByProduct.get(String(item.product)) || [];
          const fefo = allocateBatchFEFO({
            batches: prodBatches,
            requiredQty: item.quantity,
            minShelfLifeDays: prod.minShelfLifeDays || 0,
          });
          if (!fefo.fulfilled) {
            const err = new Error(
              `Insufficient non-expired FEFO batch stock for ${prod.name} (short by ${fefo.shortfallQty})`
            );
            err.statusCode = 409;
            throw err;
          }

          const cogs = calculateInventoryCOGS({
            method: prod.valuationMethod || 'FIFO',
            layers: prodBatches,
            qtyOut: item.quantity,
          });

          const itemAllocations = [];
          for (const alloc of fefo.allocations) {
            const decBatch = await StockBatch.findOneAndUpdate(
              {
                _id: alloc.batchId,
                status: 'ACTIVE',
                qtyAvailable: { $gte: alloc.quantity },
              },
              { $inc: { qtyAvailable: -alloc.quantity } },
              withSession(session, { new: true })
            );
            if (!decBatch) {
              const err = new Error(`Concurrent batch depletion for ${prod.name} (${alloc.batchNumber})`);
              err.statusCode = 409;
              throw err;
            }
            if (decBatch.qtyAvailable === 0) {
              await StockBatch.findByIdAndUpdate(decBatch._id, { $set: { status: 'DEPLETED' } }, withSession(session));
            }
            registerCompensation(async () => {
              await StockBatch.findByIdAndUpdate(decBatch._id, {
                $inc: { qtyAvailable: alloc.quantity },
                $set: { status: 'ACTIVE' },
              });
            });

            // Mirror deduction in local batchesByProduct snapshot for subsequent lines (e.g. free SKU)
            const localRef = prodBatches.find((b) => String(b._id) === String(alloc.batchId));
            if (localRef) localRef.qtyAvailable = Math.max(0, Number(localRef.qtyAvailable) - alloc.quantity);

            const allocUnitCost = prod.valuationMethod === 'WEIGHTED_AVG' ? cogs.unitCost : alloc.unitCost;
            itemAllocations.push({
              batchId: alloc.batchId,
              batchNumber: alloc.batchNumber,
              warehouseId: alloc.warehouseId,
              quantity: alloc.quantity,
              unitCost: allocUnitCost,
            });

            reservedTxDocs.push({
              productId: item.product,
              quantity: -alloc.quantity,
              warehouseId: alloc.warehouseId,
              batchId: alloc.batchId,
              unitCost: allocUnitCost,
              reason: `${sourceReason} (FEFO ${alloc.batchNumber})`,
            });
          }

          if (orderItems[idx]) {
            orderItems[idx].batchAllocations = itemAllocations;
          }
        } else {
          reservedTxDocs.push({
            productId: item.product,
            quantity: -item.quantity,
            unitCost: round2(prod?.basePrice ?? item.unitPrice ?? 0),
            reason: sourceReason,
          });
        }
      }

      // 2. Reserve free-SKU items atomically (skip with warning if free stock short)
      for (const fi of pendingFreeItems) {
        const prod = productMap.get(String(fi.product));
        const isTracked = Boolean(prod?.trackingMode && prod.trackingMode !== 'NONE');

        if (isTracked) {
          const prodBatches = batchesByProduct.get(String(fi.product)) || [];
          const fefo = allocateBatchFEFO({
            batches: prodBatches,
            requiredQty: fi.quantity,
            minShelfLifeDays: prod.minShelfLifeDays || 0,
          });
          if (!fefo.fulfilled) {
            skippedFreeSchemeIds.add(String(fi.schemeId));
            warnings.push(
              `Skipped free SKU '${fi.productName}' (qty ${fi.quantity}) due to insufficient non-expired batch stock.`
            );
            continue;
          }
        }

        const updated = await Product.findOneAndUpdate(
          {
            _id: fi.product,
            'inventory.stockCount': { $gte: fi.quantity },
          },
          { $inc: { 'inventory.stockCount': -fi.quantity } },
          withSession(session, { new: true })
        );
        if (!updated) {
          skippedFreeSchemeIds.add(String(fi.schemeId));
          warnings.push(
            `Skipped free SKU '${fi.productName}' (qty ${fi.quantity}) due to concurrent stock depletion.`
          );
          continue;
        }
        registerCompensation(async () => {
          await Product.findByIdAndUpdate(fi.product, {
            $inc: { 'inventory.stockCount': fi.quantity },
          });
        });

        const freeAllocations = [];
        if (isTracked) {
          const prodBatches = batchesByProduct.get(String(fi.product)) || [];
          const fefo = allocateBatchFEFO({
            batches: prodBatches,
            requiredQty: fi.quantity,
            minShelfLifeDays: prod.minShelfLifeDays || 0,
          });
          for (const alloc of fefo.allocations) {
            const decBatch = await StockBatch.findOneAndUpdate(
              { _id: alloc.batchId, status: 'ACTIVE', qtyAvailable: { $gte: alloc.quantity } },
              { $inc: { qtyAvailable: -alloc.quantity } },
              withSession(session, { new: true })
            );
            if (decBatch) {
              if (decBatch.qtyAvailable === 0) {
                await StockBatch.findByIdAndUpdate(decBatch._id, { $set: { status: 'DEPLETED' } }, withSession(session));
              }
              registerCompensation(async () => {
                await StockBatch.findByIdAndUpdate(decBatch._id, {
                  $inc: { qtyAvailable: alloc.quantity },
                  $set: { status: 'ACTIVE' },
                });
              });
              freeAllocations.push({
                batchId: alloc.batchId,
                batchNumber: alloc.batchNumber,
                warehouseId: alloc.warehouseId,
                quantity: alloc.quantity,
                unitCost: alloc.unitCost,
              });
              reservedTxDocs.push({
                productId: fi.product,
                quantity: -alloc.quantity,
                warehouseId: alloc.warehouseId,
                batchId: alloc.batchId,
                unitCost: alloc.unitCost,
                reason: `${sourceReason} (Free Scheme SKU ${alloc.batchNumber})`,
              });
            }
          }
        } else {
          reservedTxDocs.push({
            productId: fi.product,
            quantity: -fi.quantity,
            unitCost: round2(prod?.basePrice ?? 0),
            reason: `${sourceReason} (Free Scheme SKU)`,
          });
        }

        orderItems.push({
          product: fi.product,
          quantity: fi.quantity,
          wholesalePriceAtTime: 0,
          subTotal: 0,
          isFreeItem: true,
          rateSheetApplied: null,
          batchAllocations: freeAllocations,
          locationSnap: fi.locationSnap || 'Unassigned',
        });
      }
      finalStatus = 'Processing';
    } else {
      // Pending credit-hold order attaches feasible free items for approval-time reservation
      for (const fi of pendingFreeItems) {
        orderItems.push({
          product: fi.product,
          quantity: fi.quantity,
          wholesalePriceAtTime: 0,
          subTotal: 0,
          isFreeItem: true,
          rateSheetApplied: null,
          locationSnap: fi.locationSnap || 'Unassigned',
        });
      }
    }

    if (skippedFreeSchemeIds.size > 0) {
      appliedSchemes = appliedSchemes.filter(
        (s) => !(s.type === 'BUY_X_GET_Y' && skippedFreeSchemeIds.has(String(s.schemeId)))
      );
    }

    const geoCheck = isValidCoordinate(gpsCoordinates)
      ? evaluateGeofence(retailer.gpsLocation, gpsCoordinates)
      : { verified: false };

    const orderDoc = {
      salesman: salesmanId,
      retailer: retailerId,
      items: orderItems,
      paymentTerms: normalizedTerms,
      totalOrderValue: grossTotal,
      discountApplied: discountAmt,
      schemeDiscountApplied: schemeDiscountAmt,
      readyCashDiscountApplied: readyCashDiscountAmt,
      promoCodeUsed: !hasExplicitDiscountOverride && promoCode ? String(promoCode).trim().toUpperCase() : undefined,
      appliedSchemes,
      netPayable,
      staffIncentiveAmount: netPayable * ((retailer.incentivePercentage || 0) / 100),
      status: finalStatus,
      geofenceVerified: Boolean(geoCheck.verified),
      deliveryInfo,
    };
    if (clientSyncId) {
      orderDoc.clientSyncId = clientSyncId;
    }

    const [createdOrder] = await Order.create([orderDoc], withSession(session));
    registerCompensation(async () => {
      await Order.deleteOne({ _id: createdOrder._id });
    });

    // Atomically increment TradeScheme.budgetUsed (soft-cap warning already flagged on appliedSchemes)
    const schemeBudgetOps = appliedSchemes
      .filter((s) => s.schemeId && Number(s.schemeLiability) > 0)
      .map((s) => ({
        updateOne: {
          filter: { _id: s.schemeId },
          update: { $inc: { budgetUsed: round2(s.schemeLiability) } },
        },
      }));
    if (schemeBudgetOps.length > 0) {
      await TradeScheme.bulkWrite(schemeBudgetOps, withSession(session));
      registerCompensation(async () => {
        await TradeScheme.bulkWrite(
          appliedSchemes
            .filter((s) => s.schemeId && Number(s.schemeLiability) > 0)
            .map((s) => ({
              updateOne: {
                filter: { _id: s.schemeId },
                update: { $inc: { budgetUsed: -round2(s.schemeLiability) } },
              },
            }))
        );
      });
    }

    const retailerUpdate = {
      $set: { lastOrderDate: new Date() },
    };
    if (!isOverLimit) {
      retailerUpdate.$inc = { outstandingBalance: netPayable };
    }
    await Retailer.findByIdAndUpdate(retailerId, retailerUpdate, withSession(session));
    if (!isOverLimit) {
      registerCompensation(async () => {
        await Retailer.findByIdAndUpdate(retailerId, {
          $inc: { outstandingBalance: -netPayable },
        });
      });
    }

    if (!isOverLimit && reservedTxDocs.length > 0) {
      const txDocs = reservedTxDocs.map((item) => ({
        productId: item.productId,
        user: actorId || salesmanId,
        type: 'OUTWARD',
        quantity: item.quantity,
        warehouseId: item.warehouseId || null,
        batchId: item.batchId || null,
        unitCost: item.unitCost !== undefined ? item.unitCost : null,
        reason: item.reason,
        referenceId: createdOrder._id.toString(),
      }));
      await InventoryTransaction.insertMany(txDocs, withSession(session));
    }

    if (typeof beforeCommit === 'function') {
      await beforeCommit({ session, order: createdOrder, isOverLimit, registerCompensation });
    }

    const auditEntries = [
      {
        action: isOverLimit ? 'ORDER_CREATED_PENDING_CREDIT' : 'ORDER_CREATED_RESERVED',
        performedBy: actorId || salesmanId,
        targetId: createdOrder._id.toString(),
        details: {
          retailerId,
          paymentTerms: normalizedTerms,
          netPayable,
          schemeDiscountApplied: schemeDiscountAmt,
          readyCashDiscountApplied: readyCashDiscountAmt,
          appliedSchemeCount: appliedSchemes.length,
          status: finalStatus,
          clientSyncId: clientSyncId || undefined,
        },
        ipAddress,
      },
    ];

    const exceededSchemes = appliedSchemes.filter((s) => s.budgetExceeded);
    if (exceededSchemes.length > 0) {
      auditEntries.push({
        action: 'SCHEME_BUDGET_EXCEEDED',
        performedBy: actorId || salesmanId,
        targetId: createdOrder._id.toString(),
        details: {
          orderId: createdOrder._id.toString(),
          retailerId,
          schemes: exceededSchemes.map((s) => ({
            schemeId: s.schemeId,
            name: s.name,
            schemeLiability: s.schemeLiability,
          })),
        },
        ipAddress,
      });
    }

    await AuditLog.create(auditEntries, withSession(session));

    return { order: createdOrder, isOverLimit, warnings };
  });
}

/**
 * Approves a Pending credit-hold order, atomically reserving stock and booking balance.
 */
async function approveCreditOrderAtomic({ orderId, actorId, actorRole, ipAddress = '' }) {
  return runInTransaction(async (session, { registerCompensation }) => {
    const order = await Order.findById(orderId).session(session || null);
    if (!order) {
      const err = new Error('Order not found');
      err.statusCode = 404;
      throw err;
    }

    if (order.status !== 'Pending') {
      const err = new Error('This order is not waiting for approval.');
      err.statusCode = 400;
      throw err;
    }

    assertValidOrderTransition(order.status, 'Processing', actorRole);

    const txDocs = [];
    for (const item of order.items) {
      const deducted = await Product.findOneAndUpdate(
        {
          _id: item.product,
          'inventory.stockCount': { $gte: item.quantity },
        },
        { $inc: { 'inventory.stockCount': -item.quantity } },
        withSession(session, { new: true })
      );
      if (!deducted) {
        const err = new Error(`Insufficient stock or product missing for item ${item.product}`);
        err.statusCode = 400;
        throw err;
      }
      registerCompensation(async () => {
        await Product.findByIdAndUpdate(item.product, {
          $inc: { 'inventory.stockCount': item.quantity },
        });
      });
      txDocs.push({
        productId: item.product,
        user: actorId,
        type: 'OUTWARD',
        quantity: -item.quantity,
        reason: 'Credit Order Approved',
        referenceId: order._id.toString(),
      });
    }

    const updatedOrder = await Order.findOneAndUpdate(
      { _id: order._id, status: 'Pending' },
      { $set: { status: 'Processing', approvedBy: actorId } },
      withSession(session, { new: true })
    );
    if (!updatedOrder) {
      const err = new Error('Order was already approved or modified concurrently.');
      err.statusCode = 409;
      throw err;
    }
    registerCompensation(async () => {
      await Order.findByIdAndUpdate(order._id, { $set: { status: 'Pending' }, $unset: { approvedBy: 1 } });
    });

    await Retailer.findByIdAndUpdate(
      order.retailer,
      { $inc: { outstandingBalance: order.netPayable } },
      withSession(session)
    );
    registerCompensation(async () => {
      await Retailer.findByIdAndUpdate(order.retailer, {
        $inc: { outstandingBalance: -order.netPayable },
      });
    });

    if (txDocs.length > 0) {
      await InventoryTransaction.insertMany(txDocs, withSession(session));
    }

    await AuditLog.create(
      [
        {
          action: 'ORDER_CREDIT_APPROVED',
          performedBy: actorId,
          targetId: order._id.toString(),
          details: { retailerId: order.retailer, netPayable: order.netPayable },
          ipAddress,
        },
      ],
      withSession(session)
    );

    return updatedOrder;
  });
}

/**
 * Transitions Order.status via the generic status endpoint.
 * Blocks Pending -> Processing and * -> Cancelled (must use dedicated endpoints).
 */
async function updateOrderStatusAtomic({
  orderId,
  nextStatus,
  actorId,
  actorRole,
  failureReason = '',
  ipAddress = '',
}) {
  return runInTransaction(async (session) => {
    const order = await Order.findById(orderId).session(session || null);
    if (!order) {
      const err = new Error('Order not found');
      err.statusCode = 404;
      throw err;
    }

    if (actorRole === 'Salesman' && String(order.salesman) !== String(actorId)) {
      const err = new Error('Not authorized to update this order');
      err.statusCode = 403;
      throw err;
    }

    const previousStatus = order.status;
    assertGenericStatusEndpointAllowed(previousStatus, nextStatus);
    assertValidOrderTransition(previousStatus, nextStatus, actorRole);

    const updateSet = { status: nextStatus };
    if (nextStatus === 'Delivery Failed') {
      updateSet.deliveryFailureReason = String(failureReason || 'Delivery failed or refused').slice(0, 500);
      updateSet.failedDeliveryAt = new Date();
    }

    const updatedOrder = await Order.findOneAndUpdate(
      { _id: order._id, status: previousStatus },
      { $set: updateSet },
      withSession(session, { new: true })
    );
    if (!updatedOrder) {
      const err = new Error('Order status was modified concurrently; please retry.');
      err.statusCode = 409;
      throw err;
    }

    await AuditLog.create(
      [
        {
          action: 'ORDER_STATUS_UPDATED',
          performedBy: actorId,
          targetId: order._id.toString(),
          details: {
            from: previousStatus,
            to: nextStatus,
            ...(nextStatus === 'Delivery Failed' ? { failureReason: updateSet.deliveryFailureReason } : {}),
          },
          ipAddress,
        },
      ],
      withSession(session)
    );

    return updatedOrder;
  });
}

/**
 * Cancels an Order atomically. Restores stock (RETURN ledger) and reverses retailer
 * balance for any status where inventory was reserved (Processing, Packed,
 * Out for Delivery, Delivery Failed).
 */
async function cancelOrderAtomic({ orderId, reason, actorId, actorRole, ipAddress = '' }) {
  return runInTransaction(async (session, { registerCompensation }) => {
    const order = await Order.findById(orderId).session(session || null);
    if (!order) {
      const err = new Error('Order not found');
      err.statusCode = 404;
      throw err;
    }

    const previousStatus = order.status;
    assertValidOrderTransition(previousStatus, 'Cancelled', actorRole);

    const shouldRestore = STOCK_RESERVED_STATUSES.includes(previousStatus);

    const updatedOrder = await Order.findOneAndUpdate(
      { _id: order._id, status: previousStatus },
      {
        $set: {
          status: 'Cancelled',
          cancelledBy: actorId,
          cancellationReason: reason || 'Cancelled by user',
        },
      },
      withSession(session, { new: true })
    );
    if (!updatedOrder) {
      const err = new Error('Order was modified concurrently; please retry.');
      err.statusCode = 409;
      throw err;
    }
    registerCompensation(async () => {
      await Order.findByIdAndUpdate(order._id, {
        $set: { status: previousStatus },
        $unset: { cancelledBy: 1, cancellationReason: 1 },
      });
    });

    if (shouldRestore) {
      const productBulkOps = order.items.map((item) => ({
        updateOne: {
          filter: { _id: item.product },
          update: { $inc: { 'inventory.stockCount': item.quantity } },
        },
      }));
      if (productBulkOps.length > 0) {
        await Product.bulkWrite(productBulkOps, withSession(session));
        registerCompensation(async () => {
          const revertOps = order.items.map((item) => ({
            updateOne: {
              filter: { _id: item.product },
              update: { $inc: { 'inventory.stockCount': -item.quantity } },
            },
          }));
          await Product.bulkWrite(revertOps);
        });
      }

      // Restore any FEFO-allocated StockBatches atomically
      const batchRestoreOps = [];
      for (const item of order.items) {
        for (const alloc of (item.batchAllocations || [])) {
          if (!alloc.batchId || !alloc.quantity) continue;
          batchRestoreOps.push({
            updateOne: {
              filter: { _id: alloc.batchId },
              update: { $inc: { qtyAvailable: alloc.quantity }, $set: { status: 'ACTIVE' } },
            },
          });
        }
      }
      if (batchRestoreOps.length > 0) {
        await StockBatch.bulkWrite(batchRestoreOps, withSession(session));
        registerCompensation(async () => {
          await StockBatch.bulkWrite(
            batchRestoreOps.map((op) => ({
              updateOne: {
                filter: op.updateOne.filter,
                update: { $inc: { qtyAvailable: -op.updateOne.update.$inc.qtyAvailable } },
              },
            }))
          );
        });
      }

      await Retailer.findByIdAndUpdate(
        order.retailer,
        { $inc: { outstandingBalance: -order.netPayable } },
        withSession(session)
      );
      registerCompensation(async () => {
        await Retailer.findByIdAndUpdate(order.retailer, {
          $inc: { outstandingBalance: order.netPayable },
        });
      });

      const returnTxDocs = [];
      for (const item of order.items) {
        if (Array.isArray(item.batchAllocations) && item.batchAllocations.length > 0) {
          for (const alloc of item.batchAllocations) {
            returnTxDocs.push({
              productId: item.product,
              user: actorId,
              type: 'RETURN',
              quantity: alloc.quantity,
              warehouseId: alloc.warehouseId || null,
              batchId: alloc.batchId || null,
              unitCost: alloc.unitCost ?? null,
              reason: `Order Cancelled (${alloc.batchNumber}): ${reason || 'Cancelled by user'}`,
              referenceId: order._id.toString(),
            });
          }
        } else {
          returnTxDocs.push({
            productId: item.product,
            user: actorId,
            type: 'RETURN',
            quantity: item.quantity,
            unitCost: item.wholesalePriceAtTime ?? null,
            reason: `Order Cancelled: ${reason || 'Cancelled by user'}`,
            referenceId: order._id.toString(),
          });
        }
      }
      if (returnTxDocs.length > 0) {
        await InventoryTransaction.insertMany(returnTxDocs, withSession(session));
      }
    }

    // Release reserved TradeScheme.budgetUsed atomically on cancellation
    const releaseSchemeOps = (order.appliedSchemes || [])
      .filter((s) => s.schemeId && Number(s.schemeLiability) > 0)
      .map((s) => ({
        updateOne: {
          filter: { _id: s.schemeId },
          update: { $inc: { budgetUsed: -round2(s.schemeLiability) } },
        },
      }));
    if (releaseSchemeOps.length > 0) {
      await TradeScheme.bulkWrite(releaseSchemeOps, withSession(session));
      registerCompensation(async () => {
        await TradeScheme.bulkWrite(
          (order.appliedSchemes || [])
            .filter((s) => s.schemeId && Number(s.schemeLiability) > 0)
            .map((s) => ({
              updateOne: {
                filter: { _id: s.schemeId },
                update: { $inc: { budgetUsed: round2(s.schemeLiability) } },
              },
            }))
        );
      });
    }

    await AuditLog.create(
      [
        {
          action: 'ORDER_CANCELLED',
          performedBy: actorId,
          targetId: order._id.toString(),
          details: {
            from: previousStatus,
            reason: updatedOrder.cancellationReason,
            restoredStockAndBalance: shouldRestore,
          },
          ipAddress,
        },
      ],
      withSession(session)
    );

    return updatedOrder;
  });
}

/**
 * Completes a Delivery atomically with replay guard (`status: { $ne: 'DELIVERED' }`),
 * Order FSM validation (`assertValidOrderTransition`), and optional COD payment recording.
 */
async function completeDeliveryAtomic({
  deliveryId,
  actorId,
  actorRole,
  paymentCollected = 0,
  paymentMode = 'Credit',
  driverNotes = '',
  proofDescription = '',
  ipAddress = '',
}) {
  // Fast pre-check before acquiring a MongoDB transaction session
  const precheck = await Delivery.findById(deliveryId);
  if (!precheck) {
    const err = new Error('Delivery not found');
    err.statusCode = 404;
    throw err;
  }
  if (actorRole === 'Salesman' && String(precheck.salesman) !== String(actorId)) {
    const err = new Error("Not authorized to complete another salesman's delivery");
    err.statusCode = 403;
    throw err;
  }
  if (precheck.status === 'DELIVERED') {
    const err = new Error('Delivery already marked as DELIVERED');
    err.statusCode = 409;
    throw err;
  }

  return runInTransaction(async (session, { registerCompensation }) => {
    const existing = await Delivery.findById(deliveryId).session(session || null);
    if (!existing) {
      const err = new Error('Delivery not found');
      err.statusCode = 404;
      throw err;
    }

    if (actorRole === 'Salesman' && String(existing.salesman) !== String(actorId)) {
      const err = new Error("Not authorized to complete another salesman's delivery");
      err.statusCode = 403;
      throw err;
    }

    if (existing.status === 'DELIVERED') {
      const err = new Error('Delivery already marked as DELIVERED');
      err.statusCode = 409;
      throw err;
    }

    // Validate associated Order FSM transition before mutating Delivery
    let order = null;
    if (existing.order) {
      order = await Order.findById(existing.order).session(session || null);
      if (order) {
        assertValidOrderTransition(order.status, 'Delivered', actorRole);
      }
    }

    const numericPayment = Number(paymentCollected || 0);
    const updatedDelivery = await Delivery.findOneAndUpdate(
      { _id: deliveryId, status: { $ne: 'DELIVERED' } },
      {
        $set: {
          status: 'DELIVERED',
          deliveredAt: new Date(),
          paymentCollected: numericPayment,
          paymentMode: paymentMode || 'Credit',
          driverNotes,
          proofDescription,
        },
      },
      withSession(session, { new: true })
    );

    if (!updatedDelivery) {
      const err = new Error('Delivery already marked as DELIVERED');
      err.statusCode = 409;
      throw err;
    }
    registerCompensation(async () => {
      await Delivery.findByIdAndUpdate(deliveryId, {
        $set: { status: existing.status },
        $unset: { deliveredAt: 1 },
      });
    });

    if (order) {
      const prevOrderStatus = order.status;
      await Order.findOneAndUpdate(
        { _id: order._id, status: prevOrderStatus },
        { $set: { status: 'Delivered' } },
        withSession(session)
      );
      registerCompensation(async () => {
        await Order.findByIdAndUpdate(order._id, { $set: { status: prevOrderStatus } });
      });
    }

    if (numericPayment > 0 && paymentMode !== 'Credit') {
      const methodMap = {
        Cash: 'CASH',
        UPI: 'UPI',
        Cheque: 'CHEQUE',
        NEFT: 'NEFT',
        'Bank Transfer': 'NEFT',
      };
      const normalizedMethod = methodMap[paymentMode] || String(paymentMode || 'CASH').toUpperCase();
      await recordPaymentInSession({
        session,
        registerCompensation,
        retailerId: updatedDelivery.retailer,
        collectedBy: actorId,
        amount: numericPayment,
        method: normalizedMethod,
        orderId: updatedDelivery.order,
        notes: `Delivery ${updatedDelivery._id}`,
        ipAddress,
      });
    }

    return updatedDelivery;
  });
}

module.exports = {
  READY_CASH_DISCOUNT,
  aggregateOrderItems,
  createOrderAtomic,
  approveCreditOrderAtomic,
  updateOrderStatusAtomic,
  cancelOrderAtomic,
  completeDeliveryAtomic,
};
