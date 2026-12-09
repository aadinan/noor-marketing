const crypto = require('crypto');
const Warehouse = require('../models/Warehouse');
const StockBatch = require('../models/StockBatch');
const StockTransfer = require('../models/StockTransfer');
const ReturnRequest = require('../models/ReturnRequest');
const Product = require('../models/Product');
const Order = require('../models/Order');
const Retailer = require('../models/Retailer');
const InventoryTransaction = require('../models/InventoryTransaction');
const AuditLog = require('../models/AuditLog');
const { runInTransaction, withSession } = require('../utils/transaction');

const VALID_TRACKING_MODES = ['NONE', 'BATCH', 'SERIAL'];
const VALID_VALUATION_METHODS = ['FIFO', 'WEIGHTED_AVG'];
const VALID_RETURN_REASONS = ['EXPIRED', 'DAMAGED', 'UNSOLD', 'DEFECTIVE'];
const VALID_DISPOSITIONS = ['RESTOCK', 'QUARANTINE', 'SCRAP'];
const MS_PER_DAY = 24 * 60 * 60 * 1000;

function round2(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

function generateDocumentNumber(prefix) {
  const year = new Date().getFullYear();
  const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `${prefix}-${year}-${suffix}`;
}

/**
 * Pure, deterministic FEFO (First-Expired, First-Out) batch allocator.
 * Filters ACTIVE batches with qtyAvailable > 0 where:
 *   expiryDate === null OR expiryDate > (now + minShelfLifeDays)
 * Sorts ascending by expiryDate (non-expiring batches last), tie-breaking by createdAt ascending (FIFO).
 */
function allocateBatchFEFO({ batches = [], requiredQty, minShelfLifeDays = 0, now = new Date() }) {
  const targetQty = Math.floor(Number(requiredQty) || 0);
  if (targetQty <= 0) {
    return {
      allocations: [],
      allocatedQty: 0,
      shortfallQty: 0,
      fulfilled: true,
    };
  }

  const currentMs = (now instanceof Date ? now : new Date(now)).getTime();
  const cutoffMs = currentMs + Math.max(0, Number(minShelfLifeDays) || 0) * MS_PER_DAY;

  const eligible = (batches || [])
    .filter((b) => {
      if (!b || b.status !== 'ACTIVE') return false;
      const avail = Number(b.qtyAvailable || 0);
      if (avail <= 0) return false;
      if (b.expiryDate) {
        const expMs = new Date(b.expiryDate).getTime();
        if (!Number.isFinite(expMs) || expMs <= cutoffMs) return false;
      }
      return true;
    })
    .sort((a, b) => {
      const aExp = a.expiryDate ? new Date(a.expiryDate).getTime() : Number.POSITIVE_INFINITY;
      const bExp = b.expiryDate ? new Date(b.expiryDate).getTime() : Number.POSITIVE_INFINITY;
      if (aExp !== bExp) return aExp - bExp;
      const aCreated = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      const bCreated = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      return aCreated - bCreated;
    });

  let remaining = targetQty;
  const allocations = [];

  for (const batch of eligible) {
    if (remaining <= 0) break;
    const avail = Number(batch.qtyAvailable || 0);
    const take = Math.min(avail, remaining);
    if (take <= 0) continue;

    allocations.push({
      batchId: batch._id,
      batchNumber: batch.batchNumber,
      warehouseId: batch.warehouse?._id || batch.warehouse || null,
      expiryDate: batch.expiryDate || null,
      unitCost: round2(batch.unitCost || 0),
      quantity: take,
    });
    remaining -= take;
  }

  const allocatedQty = targetQty - remaining;
  return {
    allocations,
    allocatedQty,
    shortfallQty: remaining,
    fulfilled: remaining === 0,
  };
}

/**
 * Pure, deterministic Inventory COGS calculator supporting FIFO and WEIGHTED_AVG.
 * layers: [{ batchId?, qtyAvailable, unitCost, createdAt? }]
 */
function calculateInventoryCOGS({ method = 'FIFO', layers = [], qtyOut }) {
  const targetQty = Number(qtyOut) || 0;
  if (targetQty <= 0) {
    return {
      method: VALID_VALUATION_METHODS.includes(method) ? method : 'FIFO',
      qtyOut: 0,
      totalCogs: 0,
      unitCost: 0,
      consumedLayers: [],
    };
  }

  const normalizedMethod = VALID_VALUATION_METHODS.includes(method) ? method : 'FIFO';
  const validLayers = (layers || []).filter((l) => Number(l?.qtyAvailable || 0) > 0);

  if (validLayers.length === 0) {
    return {
      method: normalizedMethod,
      qtyOut: targetQty,
      totalCogs: 0,
      unitCost: 0,
      consumedLayers: [],
    };
  }

  if (normalizedMethod === 'WEIGHTED_AVG') {
    let totalUnits = 0;
    let totalValue = 0;
    for (const l of validLayers) {
      const q = Number(l.qtyAvailable || 0);
      const c = Number(l.unitCost || 0);
      totalUnits += q;
      totalValue += q * c;
    }
    const avgUnitCost = totalUnits > 0 ? round2(totalValue / totalUnits) : 0;
    const totalCogs = round2(avgUnitCost * targetQty);
    return {
      method: 'WEIGHTED_AVG',
      qtyOut: targetQty,
      totalCogs,
      unitCost: avgUnitCost,
      consumedLayers: [
        {
          quantity: targetQty,
          unitCost: avgUnitCost,
          costTotal: totalCogs,
        },
      ],
    };
  }

  // FIFO: sort oldest layer first (createdAt ascending)
  const ordered = [...validLayers].sort((a, b) => {
    const aTime = a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const bTime = b.createdAt ? new Date(b.createdAt).getTime() : 0;
    return aTime - bTime;
  });

  let remaining = targetQty;
  let totalCogs = 0;
  const consumedLayers = [];

  for (const layer of ordered) {
    if (remaining <= 0) break;
    const avail = Number(layer.qtyAvailable || 0);
    const take = Math.min(avail, remaining);
    const uCost = round2(layer.unitCost || 0);
    const costTotal = round2(take * uCost);
    totalCogs = round2(totalCogs + costTotal);
    consumedLayers.push({
      batchId: layer.batchId || layer._id || null,
      quantity: take,
      unitCost: uCost,
      costTotal,
    });
    remaining -= take;
  }

  // If layers ran slightly short of targetQty (e.g., untracked residual), value remainder at last known layer cost
  if (remaining > 0 && ordered.length > 0) {
    const fallbackCost = round2(ordered[ordered.length - 1].unitCost || 0);
    const extraTotal = round2(remaining * fallbackCost);
    totalCogs = round2(totalCogs + extraTotal);
    consumedLayers.push({
      batchId: null,
      quantity: remaining,
      unitCost: fallbackCost,
      costTotal: extraTotal,
    });
  }

  const effectiveUnitCost = targetQty > 0 ? round2(totalCogs / targetQty) : 0;
  return {
    method: 'FIFO',
    qtyOut: targetQty,
    totalCogs,
    unitCost: effectiveUnitCost,
    consumedLayers,
  };
}

/**
 * Lazily ensures a default active 'MAIN' warehouse exists.
 */
async function ensureDefaultWarehouse(session = null, actorId = null) {
  let mainWh = await Warehouse.findOne({ isDefault: true, isActive: true }).session(session || null);
  if (mainWh) return mainWh;

  mainWh = await Warehouse.findOne({ code: 'MAIN' }).session(session || null);
  if (mainWh) {
    if (!mainWh.isActive || !mainWh.isDefault) {
      mainWh.isActive = true;
      mainWh.isDefault = true;
      await mainWh.save(withSession(session));
    }
    return mainWh;
  }

  const [created] = await Warehouse.create(
    [
      {
        code: 'MAIN',
        name: 'Main Central Warehouse',
        address: { city: 'Head Office' },
        isDefault: true,
        isActive: true,
        createdBy: actorId || null,
      },
    ],
    withSession(session)
  );
  return created;
}

/**
 * Atomically inwards stock into a StockBatch, increments Product.inventory.stockCount,
 * and posts an INWARD InventoryTransaction with warehouseId, batchId, and unitCost.
 */
async function inwardBatchAtomic({
  productId,
  warehouseId = null,
  batchNumber,
  serialNumbers = [],
  mfgDate = null,
  expiryDate = null,
  unitCost,
  quantity,
  sourceRef = '',
  notes = '',
  actorId,
  ipAddress = '',
}) {
  const qty = Math.floor(Number(quantity));
  if (!Number.isFinite(qty) || qty <= 0) {
    const err = new Error('Inward quantity must be a positive integer');
    err.statusCode = 400;
    throw err;
  }
  const cleanBatchNumber = String(batchNumber || '').trim().toUpperCase();
  if (!cleanBatchNumber) {
    const err = new Error('batchNumber is required');
    err.statusCode = 400;
    throw err;
  }

  return runInTransaction(async (session, { registerCompensation }) => {
    const product = await Product.findById(productId).session(session || null);
    if (!product) {
      const err = new Error('Product not found');
      err.statusCode = 404;
      throw err;
    }

    const warehouse = warehouseId
      ? await Warehouse.findOne({ _id: warehouseId, isActive: true }).session(session || null)
      : await ensureDefaultWarehouse(session, actorId);
    if (!warehouse) {
      const err = new Error('Active warehouse not found');
      err.statusCode = 404;
      throw err;
    }

    const parsedSerials = Array.isArray(serialNumbers)
      ? serialNumbers.map((s) => String(s || '').trim()).filter(Boolean)
      : [];
    if (product.trackingMode === 'SERIAL' && parsedSerials.length !== qty) {
      const err = new Error(
        `Serial-tracked product '${product.name}' requires exactly ${qty} serial numbers (received ${parsedSerials.length})`
      );
      err.statusCode = 400;
      throw err;
    }

    const numericCost = unitCost !== undefined && unitCost !== null && unitCost !== ''
      ? round2(unitCost)
      : round2(product.basePrice || 0);

    let batch = await StockBatch.findOne({
      product: product._id,
      warehouse: warehouse._id,
      batchNumber: cleanBatchNumber,
    }).session(session || null);

    const parsedExpiry = expiryDate ? new Date(expiryDate) : null;
    const isAlreadyExpired = parsedExpiry && parsedExpiry.getTime() <= Date.now();
    const initialStatus = isAlreadyExpired ? 'EXPIRED' : 'ACTIVE';

    if (batch) {
      const prevAvail = batch.qtyAvailable;
      const prevStatus = batch.status;
      batch = await StockBatch.findByIdAndUpdate(
        batch._id,
        {
          $inc: { qtyAvailable: qty, qtyInitial: qty },
          $set: {
            unitCost: numericCost,
            ...(parsedExpiry ? { expiryDate: parsedExpiry } : {}),
            ...(mfgDate ? { mfgDate: new Date(mfgDate) } : {}),
            ...(batch.status === 'DEPLETED' && !isAlreadyExpired ? { status: 'ACTIVE' } : {}),
          },
          ...(parsedSerials.length > 0 ? { $addToSet: { serialNumbers: { $each: parsedSerials } } } : {}),
        },
        withSession(session, { new: true })
      );
      registerCompensation(async () => {
        await StockBatch.findByIdAndUpdate(batch._id, {
          $set: { qtyAvailable: prevAvail, status: prevStatus },
          $inc: { qtyInitial: -qty },
        });
      });
    } else {
      const [created] = await StockBatch.create(
        [
          {
            product: product._id,
            warehouse: warehouse._id,
            batchNumber: cleanBatchNumber,
            serialNumbers: parsedSerials,
            mfgDate: mfgDate ? new Date(mfgDate) : null,
            expiryDate: parsedExpiry,
            unitCost: numericCost,
            qtyInitial: qty,
            qtyAvailable: qty,
            qtyReserved: 0,
            status: initialStatus,
            sourceRef: String(sourceRef || '').trim(),
            notes: String(notes || '').trim(),
            createdBy: actorId,
          },
        ],
        withSession(session)
      );
      batch = created;
      registerCompensation(async () => {
        await StockBatch.deleteOne({ _id: batch._id });
      });
    }

    // Increment sellable Product.inventory.stockCount only if batch is ACTIVE
    if (batch.status === 'ACTIVE') {
      await Product.findByIdAndUpdate(
        product._id,
        { $inc: { 'inventory.stockCount': qty } },
        withSession(session)
      );
      registerCompensation(async () => {
        await Product.findByIdAndUpdate(product._id, {
          $inc: { 'inventory.stockCount': -qty },
        });
      });
    }

    await InventoryTransaction.insertMany(
      [
        {
          productId: product._id,
          user: actorId,
          type: 'INWARD',
          quantity: qty,
          warehouseId: warehouse._id,
          batchId: batch._id,
          unitCost: numericCost,
          toLocation: `${warehouse.code} (${cleanBatchNumber})`,
          reason: sourceRef ? `Batch Inward (${sourceRef})` : 'Batch Inward',
          referenceId: cleanBatchNumber,
        },
      ],
      withSession(session)
    );

    await AuditLog.create(
      [
        {
          action: 'STOCK_BATCH_INWARD',
          actor: actorId,
          targetModel: 'StockBatch',
          targetId: batch._id,
          details: {
            productId: product._id,
            sku: product.sku,
            warehouseCode: warehouse.code,
            batchNumber: cleanBatchNumber,
            quantity: qty,
            unitCost: numericCost,
            status: batch.status,
          },
          ipAddress,
        },
      ],
      withSession(session)
    );

    return batch;
  });
}

/**
 * Atomically transitions a StockBatch status (e.g. ACTIVE <-> QUARANTINED, ACTIVE -> EXPIRED)
 * while keeping Product.inventory.stockCount strictly aligned with sellable stock.
 */
async function updateBatchStatusAtomic({ batchId, nextStatus, reason = '', actorId, ipAddress = '' }) {
  const allowed = ['ACTIVE', 'QUARANTINED', 'EXPIRED'];
  if (!allowed.includes(nextStatus)) {
    const err = new Error(`Invalid target batch status '${nextStatus}'`);
    err.statusCode = 400;
    throw err;
  }

  return runInTransaction(async (session, { registerCompensation }) => {
    const batch = await StockBatch.findById(batchId).session(session || null);
    if (!batch) {
      const err = new Error('Stock batch not found');
      err.statusCode = 404;
      throw err;
    }

    if (batch.status === nextStatus) return batch;
    if (batch.status === 'DEPLETED' || batch.qtyAvailable <= 0) {
      const err = new Error('Cannot change status of a depleted batch');
      err.statusCode = 409;
      throw err;
    }

    const prevStatus = batch.status;
    const qty = Number(batch.qtyAvailable || 0);

    const updated = await StockBatch.findOneAndUpdate(
      { _id: batch._id, status: prevStatus },
      { $set: { status: nextStatus, notes: reason || batch.notes } },
      withSession(session, { new: true })
    );
    if (!updated) {
      const err = new Error('Batch was modified concurrently; please retry');
      err.statusCode = 409;
      throw err;
    }
    registerCompensation(async () => {
      await StockBatch.findByIdAndUpdate(batch._id, { $set: { status: prevStatus } });
    });

    // Moving from ACTIVE to QUARANTINED/EXPIRED removes sellable stock
    if (prevStatus === 'ACTIVE' && nextStatus !== 'ACTIVE' && qty > 0) {
      const prodUpdated = await Product.findOneAndUpdate(
        { _id: batch.product, 'inventory.stockCount': { $gte: qty } },
        { $inc: { 'inventory.stockCount': -qty } },
        withSession(session, { new: true })
      );
      if (prodUpdated) {
        registerCompensation(async () => {
          await Product.findByIdAndUpdate(batch.product, { $inc: { 'inventory.stockCount': qty } });
        });
      }

      await InventoryTransaction.insertMany(
        [
          {
            productId: batch.product,
            user: actorId,
            type: 'ADJUSTMENT',
            quantity: -qty,
            warehouseId: batch.warehouse,
            batchId: batch._id,
            unitCost: round2(batch.unitCost || 0),
            reason: `Batch ${nextStatus}: ${reason || batch.batchNumber}`,
            referenceId: batch.batchNumber,
          },
        ],
        withSession(session)
      );
    }

    // Restoring QUARANTINED -> ACTIVE adds back to sellable stock
    if (prevStatus === 'QUARANTINED' && nextStatus === 'ACTIVE' && qty > 0) {
      await Product.findByIdAndUpdate(
        batch.product,
        { $inc: { 'inventory.stockCount': qty } },
        withSession(session)
      );
      registerCompensation(async () => {
        await Product.findByIdAndUpdate(batch.product, { $inc: { 'inventory.stockCount': -qty } });
      });

      await InventoryTransaction.insertMany(
        [
          {
            productId: batch.product,
            user: actorId,
            type: 'ADJUSTMENT',
            quantity: qty,
            warehouseId: batch.warehouse,
            batchId: batch._id,
            unitCost: round2(batch.unitCost || 0),
            reason: `Batch Reactivated: ${reason || batch.batchNumber}`,
            referenceId: batch.batchNumber,
          },
        ],
        withSession(session)
      );
    }

    await AuditLog.create(
      [
        {
          action: 'STOCK_BATCH_STATUS_CHANGE',
          actor: actorId,
          targetModel: 'StockBatch',
          targetId: batch._id,
          details: { fromStatus: prevStatus, toStatus: nextStatus, qty, reason },
          ipAddress,
        },
      ],
      withSession(session)
    );

    return updated;
  });
}

/**
 * Creates a DRAFT inter-warehouse StockTransfer.
 * Guardrail 2: Rejects self-transfers (fromWarehouse === toWarehouse) with HTTP 400.
 */
async function createTransferAtomic({
  fromWarehouseId,
  toWarehouseId,
  items = [],
  notes = '',
  actorId,
}) {
  if (!fromWarehouseId || !toWarehouseId) {
    const err = new Error('fromWarehouse and toWarehouse are required');
    err.statusCode = 400;
    throw err;
  }
  // Guardrail 2: reject same-warehouse transfer
  if (String(fromWarehouseId) === String(toWarehouseId)) {
    const err = new Error('Source and destination warehouses must be different');
    err.statusCode = 400;
    throw err;
  }
  if (!Array.isArray(items) || items.length === 0) {
    const err = new Error('At least one transfer item is required');
    err.statusCode = 400;
    throw err;
  }

  const [fromWh, toWh] = await Promise.all([
    Warehouse.findOne({ _id: fromWarehouseId, isActive: true }).lean(),
    Warehouse.findOne({ _id: toWarehouseId, isActive: true }).lean(),
  ]);
  if (!fromWh || !toWh) {
    const err = new Error('Both source and destination warehouses must exist and be active');
    err.statusCode = 404;
    throw err;
  }

  const productIds = [...new Set(items.map((i) => String(i.product || '')).filter(Boolean))];
  const products = await Product.find({ _id: { $in: productIds } }).lean();
  const productMap = new Map(products.map((p) => [String(p._id), p]));

  const cleanItems = [];
  for (const item of items) {
    const prod = productMap.get(String(item.product));
    if (!prod) {
      const err = new Error(`Product ${item.product} not found`);
      err.statusCode = 404;
      throw err;
    }
    const qty = Math.floor(Number(item.quantity));
    if (!Number.isFinite(qty) || qty < 1) {
      const err = new Error(`Invalid transfer quantity for ${prod.name}`);
      err.statusCode = 400;
      throw err;
    }
    cleanItems.push({
      product: prod._id,
      batchId: item.batchId || null,
      batchNumber: String(item.batchNumber || '').trim().toUpperCase(),
      unitCost: round2(item.unitCost ?? prod.basePrice ?? 0),
      quantity: qty,
    });
  }

  const transfer = await StockTransfer.create({
    transferNumber: generateDocumentNumber('TRF'),
    fromWarehouse: fromWh._id,
    toWarehouse: toWh._id,
    items: cleanItems,
    status: 'DRAFT',
    createdBy: actorId,
    notes: String(notes || '').trim(),
  });

  return transfer;
}

/**
 * Dispatches a DRAFT transfer -> IN_TRANSIT.
 * Atomically decrements source StockBatch (if batchId set or batch-tracked) AND
 * sellable Product.inventory.stockCount so IN_TRANSIT stock cannot be oversold.
 */
async function dispatchTransferAtomic({ transferId, actorId, ipAddress = '' }) {
  return runInTransaction(async (session, { registerCompensation }) => {
    const transfer = await StockTransfer.findById(transferId).session(session || null);
    if (!transfer) {
      const err = new Error('Stock transfer not found');
      err.statusCode = 404;
      throw err;
    }

    const updated = await StockTransfer.findOneAndUpdate(
      { _id: transfer._id, status: 'DRAFT' },
      {
        $set: {
          status: 'IN_TRANSIT',
          dispatchedBy: actorId,
          dispatchedAt: new Date(),
        },
      },
      withSession(session, { new: true })
    );
    if (!updated) {
      const err = new Error(`Transfer is in '${transfer.status}' state and cannot be dispatched`);
      err.statusCode = 409;
      throw err;
    }
    registerCompensation(async () => {
      await StockTransfer.findByIdAndUpdate(transfer._id, {
        $set: { status: 'DRAFT', dispatchedBy: null, dispatchedAt: null },
      });
    });

    const [fromWh, toWh] = await Promise.all([
      Warehouse.findById(transfer.fromWarehouse).session(session || null).lean(),
      Warehouse.findById(transfer.toWarehouse).session(session || null).lean(),
    ]);
    const ledgerDocs = [];

    for (const item of updated.items) {
      let resolvedUnitCost = round2(item.unitCost || 0);
      let resolvedBatchId = item.batchId || null;

      if (resolvedBatchId) {
        const decBatch = await StockBatch.findOneAndUpdate(
          {
            _id: resolvedBatchId,
            warehouse: transfer.fromWarehouse,
            status: 'ACTIVE',
            qtyAvailable: { $gte: item.quantity },
          },
          { $inc: { qtyAvailable: -item.quantity } },
          withSession(session, { new: true })
        );
        if (!decBatch) {
          const err = new Error('Insufficient active batch quantity in source warehouse for transfer');
          err.statusCode = 409;
          throw err;
        }
        resolvedUnitCost = round2(decBatch.unitCost || resolvedUnitCost);
        item.batchNumber = decBatch.batchNumber;
        item.unitCost = resolvedUnitCost;

        if (decBatch.qtyAvailable === 0) {
          await StockBatch.findByIdAndUpdate(decBatch._id, { $set: { status: 'DEPLETED' } }, withSession(session));
        }
        registerCompensation(async () => {
          await StockBatch.findByIdAndUpdate(decBatch._id, {
            $inc: { qtyAvailable: item.quantity },
            $set: { status: 'ACTIVE' },
          });
        });
      }

      // Decrement sellable global stockCount while IN_TRANSIT
      const decProd = await Product.findOneAndUpdate(
        { _id: item.product, 'inventory.stockCount': { $gte: item.quantity } },
        { $inc: { 'inventory.stockCount': -item.quantity } },
        withSession(session, { new: true })
      );
      if (!decProd) {
        const err = new Error('Insufficient sellable stock for transfer dispatch');
        err.statusCode = 409;
        throw err;
      }
      registerCompensation(async () => {
        await Product.findByIdAndUpdate(item.product, {
          $inc: { 'inventory.stockCount': item.quantity },
        });
      });

      ledgerDocs.push({
        productId: item.product,
        user: actorId,
        type: 'TRANSFER',
        quantity: -item.quantity,
        warehouseId: transfer.fromWarehouse,
        batchId: resolvedBatchId,
        unitCost: resolvedUnitCost,
        fromLocation: fromWh?.code || String(transfer.fromWarehouse),
        toLocation: `${toWh?.code || String(transfer.toWarehouse)} (IN_TRANSIT)`,
        reason: `Transfer Dispatched (${transfer.transferNumber})`,
        referenceId: transfer.transferNumber,
      });
    }

    await StockTransfer.findByIdAndUpdate(
      transfer._id,
      { $set: { items: updated.items } },
      withSession(session)
    );

    if (ledgerDocs.length > 0) {
      await InventoryTransaction.insertMany(ledgerDocs, withSession(session));
    }

    await AuditLog.create(
      [
        {
          action: 'STOCK_TRANSFER_DISPATCHED',
          actor: actorId,
          targetModel: 'StockTransfer',
          targetId: transfer._id,
          details: {
            transferNumber: transfer.transferNumber,
            fromWarehouse: fromWh?.code,
            toWarehouse: toWh?.code,
            itemCount: updated.items.length,
          },
          ipAddress,
        },
      ],
      withSession(session)
    );

    return updated;
  });
}

/**
 * Receives an IN_TRANSIT transfer -> RECEIVED.
 * Atomically credits destination StockBatch (when batch-backed) and re-increments
 * sellable Product.inventory.stockCount with TRANSFER ledger entries.
 */
async function receiveTransferAtomic({ transferId, actorId, ipAddress = '' }) {
  return runInTransaction(async (session, { registerCompensation }) => {
    const transfer = await StockTransfer.findById(transferId).session(session || null);
    if (!transfer) {
      const err = new Error('Stock transfer not found');
      err.statusCode = 404;
      throw err;
    }

    const updated = await StockTransfer.findOneAndUpdate(
      { _id: transfer._id, status: 'IN_TRANSIT' },
      {
        $set: {
          status: 'RECEIVED',
          receivedBy: actorId,
          receivedAt: new Date(),
        },
      },
      withSession(session, { new: true })
    );
    if (!updated) {
      const err = new Error(`Transfer is in '${transfer.status}' state and cannot be received`);
      err.statusCode = 409;
      throw err;
    }
    registerCompensation(async () => {
      await StockTransfer.findByIdAndUpdate(transfer._id, {
        $set: { status: 'IN_TRANSIT', receivedBy: null, receivedAt: null },
      });
    });

    const [fromWh, toWh] = await Promise.all([
      Warehouse.findById(transfer.fromWarehouse).session(session || null).lean(),
      Warehouse.findById(transfer.toWarehouse).session(session || null).lean(),
    ]);
    const ledgerDocs = [];

    for (const item of updated.items) {
      let destBatchId = null;

      if (item.batchId || item.batchNumber) {
        const srcBatch = item.batchId
          ? await StockBatch.findById(item.batchId).session(session || null).lean()
          : null;
        const bNum = item.batchNumber || srcBatch?.batchNumber || `TRF-${transfer.transferNumber}`;
        const existingDest = await StockBatch.findOne({
          product: item.product,
          warehouse: transfer.toWarehouse,
          batchNumber: bNum,
        }).session(session || null);

        if (existingDest) {
          const prevStatus = existingDest.status;
          await StockBatch.findByIdAndUpdate(
            existingDest._id,
            {
              $inc: { qtyAvailable: item.quantity, qtyInitial: item.quantity },
              ...(prevStatus === 'DEPLETED' ? { $set: { status: 'ACTIVE' } } : {}),
            },
            withSession(session)
          );
          destBatchId = existingDest._id;
          registerCompensation(async () => {
            await StockBatch.findByIdAndUpdate(existingDest._id, {
              $inc: { qtyAvailable: -item.quantity, qtyInitial: -item.quantity },
              $set: { status: prevStatus },
            });
          });
        } else {
          const [createdDest] = await StockBatch.create(
            [
              {
                product: item.product,
                warehouse: transfer.toWarehouse,
                batchNumber: bNum,
                mfgDate: srcBatch?.mfgDate || null,
                expiryDate: srcBatch?.expiryDate || null,
                unitCost: round2(item.unitCost || srcBatch?.unitCost || 0),
                qtyInitial: item.quantity,
                qtyAvailable: item.quantity,
                qtyReserved: 0,
                status: 'ACTIVE',
                sourceRef: transfer.transferNumber,
                createdBy: actorId,
              },
            ],
            withSession(session)
          );
          destBatchId = createdDest._id;
          registerCompensation(async () => {
            await StockBatch.deleteOne({ _id: createdDest._id });
          });
        }
      }

      // Restore sellable global stockCount now that goods arrived at destination warehouse
      await Product.findByIdAndUpdate(
        item.product,
        { $inc: { 'inventory.stockCount': item.quantity } },
        withSession(session)
      );
      registerCompensation(async () => {
        await Product.findByIdAndUpdate(item.product, {
          $inc: { 'inventory.stockCount': -item.quantity },
        });
      });

      ledgerDocs.push({
        productId: item.product,
        user: actorId,
        type: 'TRANSFER',
        quantity: item.quantity,
        warehouseId: transfer.toWarehouse,
        batchId: destBatchId,
        unitCost: round2(item.unitCost || 0),
        fromLocation: fromWh?.code || String(transfer.fromWarehouse),
        toLocation: toWh?.code || String(transfer.toWarehouse),
        reason: `Transfer Received (${transfer.transferNumber})`,
        referenceId: transfer.transferNumber,
      });
    }

    if (ledgerDocs.length > 0) {
      await InventoryTransaction.insertMany(ledgerDocs, withSession(session));
    }

    await AuditLog.create(
      [
        {
          action: 'STOCK_TRANSFER_RECEIVED',
          actor: actorId,
          targetModel: 'StockTransfer',
          targetId: transfer._id,
          details: {
            transferNumber: transfer.transferNumber,
            toWarehouse: toWh?.code,
            itemCount: updated.items.length,
          },
          ipAddress,
        },
      ],
      withSession(session)
    );

    return updated;
  });
}

/**
 * Cancels a DRAFT or IN_TRANSIT transfer.
 * If IN_TRANSIT, atomically restores source StockBatch and sellable Product.inventory.stockCount.
 */
async function cancelTransferAtomic({ transferId, actorId, ipAddress = '' }) {
  return runInTransaction(async (session, { registerCompensation }) => {
    const transfer = await StockTransfer.findById(transferId).session(session || null);
    if (!transfer) {
      const err = new Error('Stock transfer not found');
      err.statusCode = 404;
      throw err;
    }

    const prevStatus = transfer.status;
    if (!['DRAFT', 'IN_TRANSIT'].includes(prevStatus)) {
      const err = new Error(`Transfer in '${prevStatus}' state cannot be cancelled`);
      err.statusCode = 409;
      throw err;
    }

    const updated = await StockTransfer.findOneAndUpdate(
      { _id: transfer._id, status: prevStatus },
      {
        $set: {
          status: 'CANCELLED',
          cancelledBy: actorId,
          cancelledAt: new Date(),
        },
      },
      withSession(session, { new: true })
    );
    if (!updated) {
      const err = new Error('Transfer was modified concurrently; please retry');
      err.statusCode = 409;
      throw err;
    }
    registerCompensation(async () => {
      await StockTransfer.findByIdAndUpdate(transfer._id, {
        $set: { status: prevStatus, cancelledBy: null, cancelledAt: null },
      });
    });

    if (prevStatus === 'IN_TRANSIT') {
      const ledgerDocs = [];
      for (const item of updated.items) {
        if (item.batchId) {
          await StockBatch.findByIdAndUpdate(
            item.batchId,
            { $inc: { qtyAvailable: item.quantity }, $set: { status: 'ACTIVE' } },
            withSession(session)
          );
          registerCompensation(async () => {
            await StockBatch.findByIdAndUpdate(item.batchId, {
              $inc: { qtyAvailable: -item.quantity },
            });
          });
        }

        await Product.findByIdAndUpdate(
          item.product,
          { $inc: { 'inventory.stockCount': item.quantity } },
          withSession(session)
        );
        registerCompensation(async () => {
          await Product.findByIdAndUpdate(item.product, {
            $inc: { 'inventory.stockCount': -item.quantity },
          });
        });

        ledgerDocs.push({
          productId: item.product,
          user: actorId,
          type: 'TRANSFER',
          quantity: item.quantity,
          warehouseId: transfer.fromWarehouse,
          batchId: item.batchId || null,
          unitCost: round2(item.unitCost || 0),
          reason: `Transfer Cancelled Restock (${transfer.transferNumber})`,
          referenceId: transfer.transferNumber,
        });
      }

      if (ledgerDocs.length > 0) {
        await InventoryTransaction.insertMany(ledgerDocs, withSession(session));
      }
    }

    await AuditLog.create(
      [
        {
          action: 'STOCK_TRANSFER_CANCELLED',
          actor: actorId,
          targetModel: 'StockTransfer',
          targetId: transfer._id,
          details: { transferNumber: transfer.transferNumber, previousStatus: prevStatus },
          ipAddress,
        },
      ],
      withSession(session)
    );

    return updated;
  });
}

/**
 * Creates a ReturnRequest (RMA) in REQUESTED state.
 * Guardrail 1 (part 1): Validates returned quantities do not exceed original Order line
 * quantities minus any prior non-REJECTED RMAs on that order.
 * Enforces Salesman IDOR ownership check (assignedSalesman === actorId).
 */
async function createReturnRequestAtomic({
  orderId,
  retailerId,
  warehouseId = null,
  items = [],
  notes = '',
  actorId,
  actorRole,
}) {
  if (!orderId) {
    const err = new Error('orderId is required to raise an RMA return');
    err.statusCode = 400;
    throw err;
  }
  if (!Array.isArray(items) || items.length === 0) {
    const err = new Error('At least one return item is required');
    err.statusCode = 400;
    throw err;
  }

  const order = await Order.findById(orderId).lean();
  if (!order) {
    const err = new Error('Referenced order not found');
    err.statusCode = 404;
    throw err;
  }
  if (order.status === 'Cancelled') {
    const err = new Error('Cannot raise an RMA against a cancelled order');
    err.statusCode = 400;
    throw err;
  }

  const effectiveRetailerId = retailerId || order.retailer;
  if (String(effectiveRetailerId) !== String(order.retailer)) {
    const err = new Error('Retailer does not match the referenced order');
    err.statusCode = 400;
    throw err;
  }

  const retailer = await Retailer.findById(effectiveRetailerId).lean();
  if (!retailer) {
    const err = new Error('Retailer not found');
    err.statusCode = 404;
    throw err;
  }

  // Strict Salesman IDOR ownership guard
  if (actorRole === 'Salesman') {
    const assigned = retailer.assignedSalesman ? String(retailer.assignedSalesman._id || retailer.assignedSalesman) : '';
    if (!assigned || assigned !== String(actorId)) {
      const err = new Error('Not authorized to raise an RMA for this retailer');
      err.statusCode = 403;
      throw err;
    }
  }

  // Build ordered quantity + unitPrice map per product from Order
  const orderedByProd = new Map();
  for (const line of (order.items || [])) {
    const pid = String(line.product?._id || line.product);
    const prev = orderedByProd.get(pid) || { qty: 0, unitPrice: 0, unitCost: 0 };
    const allocUnitCost = line.batchAllocations?.[0]?.unitCost || 0;
    orderedByProd.set(pid, {
      qty: prev.qty + Number(line.quantity || 0),
      unitPrice: Number(line.wholesalePriceAtTime ?? prev.unitPrice),
      unitCost: Number(allocUnitCost || prev.unitCost),
    });
  }

  // Sum all prior non-REJECTED RMAs on this Order (Guardrail 1)
  const priorRmas = await ReturnRequest.find({
    order: order._id,
    status: { $ne: 'REJECTED' },
  }).lean();

  const alreadyReturnedByProd = new Map();
  for (const rma of priorRmas) {
    for (const line of (rma.items || [])) {
      const pid = String(line.product?._id || line.product);
      alreadyReturnedByProd.set(pid, (alreadyReturnedByProd.get(pid) || 0) + Number(line.quantity || 0));
    }
  }

  // Aggregate requested items by product to prevent split-line bypass
  const requestedTotals = new Map();
  const cleanItems = [];

  for (const raw of items) {
    const pid = String(raw.product || '');
    const orderedInfo = orderedByProd.get(pid);
    if (!orderedInfo) {
      const err = new Error(`Product ${pid} was not part of order ${order._id}`);
      err.statusCode = 400;
      throw err;
    }
    const qty = Math.floor(Number(raw.quantity));
    if (!Number.isFinite(qty) || qty < 1) {
      const err = new Error('Return item quantity must be at least 1');
      err.statusCode = 400;
      throw err;
    }
    const reason = VALID_RETURN_REASONS.includes(raw.reason) ? raw.reason : 'DEFECTIVE';
    const nextRequestedTotal = (requestedTotals.get(pid) || 0) + qty;
    const priorQty = alreadyReturnedByProd.get(pid) || 0;
    const maxReturnable = Math.max(0, orderedInfo.qty - priorQty);

    if (nextRequestedTotal > maxReturnable) {
      const err = new Error(
        `Return quantity (${nextRequestedTotal}) exceeds remaining returnable quantity (${maxReturnable}) for product ${pid} on this order`
      );
      err.statusCode = 400;
      throw err;
    }
    requestedTotals.set(pid, nextRequestedTotal);

    const unitPrice = raw.unitPrice !== undefined && raw.unitPrice !== null && raw.unitPrice !== ''
      ? Math.min(round2(raw.unitPrice), round2(orderedInfo.unitPrice))
      : round2(orderedInfo.unitPrice);

    cleanItems.push({
      product: raw.product,
      batchId: raw.batchId || null,
      batchNumber: String(raw.batchNumber || '').trim().toUpperCase(),
      quantity: qty,
      unitPrice: Math.max(0, unitPrice),
      unitCost: round2(orderedInfo.unitCost || unitPrice),
      reason,
      disposition: 'QUARANTINE',
    });
  }

  const creditNoteAmount = round2(
    cleanItems.reduce((sum, it) => sum + round2(it.quantity * it.unitPrice), 0)
  );

  const rma = await ReturnRequest.create({
    rmaNumber: generateDocumentNumber('RMA'),
    order: order._id,
    retailer: retailer._id,
    salesman: actorId,
    warehouse: warehouseId || null,
    items: cleanItems,
    creditNoteAmount,
    status: 'REQUESTED',
    notes: String(notes || '').trim(),
  });

  return rma;
}

/**
 * Warehouse inspection step: transitions REQUESTED -> INSPECTED and assigns
 * per-item disposition (RESTOCK | QUARANTINE | SCRAP).
 */
async function inspectReturnAtomic({
  returnId,
  items = [],
  warehouseId = null,
  inspectionNotes = '',
  actorId,
  ipAddress = '',
}) {
  return runInTransaction(async (session) => {
    const rma = await ReturnRequest.findById(returnId).session(session || null);
    if (!rma) {
      const err = new Error('Return request not found');
      err.statusCode = 404;
      throw err;
    }
    if (rma.status !== 'REQUESTED') {
      const err = new Error(`Return request in '${rma.status}' state cannot be inspected`);
      err.statusCode = 409;
      throw err;
    }

    const warehouse = warehouseId
      ? await Warehouse.findOne({ _id: warehouseId, isActive: true }).session(session || null)
      : (rma.warehouse ? await Warehouse.findById(rma.warehouse).session(session || null) : await ensureDefaultWarehouse(session, actorId));

    const dispositionMap = new Map();
    for (const upd of (items || [])) {
      const key = String(upd.product || upd._id || '');
      if (!key) continue;
      dispositionMap.set(key, upd);
    }

    const updatedItems = rma.items.map((line) => {
      const match = dispositionMap.get(String(line.product)) || dispositionMap.get(String(line._id));
      const nextDisp = match && VALID_DISPOSITIONS.includes(match.disposition)
        ? match.disposition
        : line.disposition || 'QUARANTINE';
      return {
        ...(line.toObject ? line.toObject() : line),
        disposition: nextDisp,
        batchId: match?.batchId !== undefined ? (match.batchId || null) : line.batchId,
        batchNumber: match?.batchNumber !== undefined
          ? String(match.batchNumber || '').trim().toUpperCase()
          : line.batchNumber,
      };
    });

    const creditNoteAmount = round2(
      updatedItems.reduce((sum, it) => sum + round2(it.quantity * it.unitPrice), 0)
    );

    const updated = await ReturnRequest.findOneAndUpdate(
      { _id: rma._id, status: 'REQUESTED' },
      {
        $set: {
          status: 'INSPECTED',
          warehouse: warehouse ? warehouse._id : rma.warehouse,
          items: updatedItems,
          creditNoteAmount,
          inspectedBy: actorId,
          inspectedAt: new Date(),
          inspectionNotes: String(inspectionNotes || '').trim(),
        },
      },
      withSession(session, { new: true })
    );
    if (!updated) {
      const err = new Error('Return request was modified concurrently; please retry');
      err.statusCode = 409;
      throw err;
    }

    await AuditLog.create(
      [
        {
          action: 'RMA_INSPECTED',
          actor: actorId,
          targetModel: 'ReturnRequest',
          targetId: rma._id,
          details: {
            rmaNumber: rma.rmaNumber,
            warehouseId: warehouse?._id || null,
            dispositions: updatedItems.map((i) => ({ product: i.product, qty: i.quantity, disposition: i.disposition })),
          },
          ipAddress,
        },
      ],
      withSession(session)
    );

    return updated;
  });
}

/**
 * Manager/Boss/Admin RMA approval & Credit Note issuance.
 * Guardrail 1 (part 2): Atomic conditional status: 'INSPECTED' -> 'SETTLED' transition
 * guarantees concurrent or retried approvals can NEVER double-issue a Credit Note
 * or double-deduct Retailer.outstandingBalance.
 */
async function approveReturnAndIssueCreditNoteAtomic({
  returnId,
  approvalNotes = '',
  actorId,
  ipAddress = '',
}) {
  return runInTransaction(async (session, { registerCompensation }) => {
    const rma = await ReturnRequest.findById(returnId).session(session || null);
    if (!rma) {
      const err = new Error('Return request not found');
      err.statusCode = 404;
      throw err;
    }

    const creditNoteNumber = generateDocumentNumber('CN');
    const creditNoteAmount = round2(
      rma.creditNoteAmount ||
        (rma.items || []).reduce((sum, it) => sum + round2(it.quantity * it.unitPrice), 0)
    );

    // Guardrail 1 (part 2): Atomic conditional transition INSPECTED -> SETTLED
    const settledRma = await ReturnRequest.findOneAndUpdate(
      { _id: rma._id, status: 'INSPECTED' },
      {
        $set: {
          status: 'SETTLED',
          creditNoteNumber,
          creditNoteAmount,
          approvedBy: actorId,
          approvedAt: new Date(),
          approvalNotes: String(approvalNotes || '').trim(),
        },
      },
      withSession(session, { new: true })
    );
    if (!settledRma) {
      const err = new Error(
        `Return request is in '${rma.status}' state and cannot be approved (must be INSPECTED)`
      );
      err.statusCode = 409;
      throw err;
    }
    registerCompensation(async () => {
      await ReturnRequest.findByIdAndUpdate(rma._id, {
        $set: { status: 'INSPECTED', approvedBy: null, approvedAt: null },
        $unset: { creditNoteNumber: 1 },
      });
    });

    const warehouse = settledRma.warehouse
      ? await Warehouse.findById(settledRma.warehouse).session(session || null).lean()
      : await ensureDefaultWarehouse(session, actorId);

    const ledgerDocs = [];
    const productIds = [...new Set(settledRma.items.map((i) => String(i.product)))];
    const [products, activeBatches] = await Promise.all([
      Product.find({ _id: { $in: productIds } }).session(session || null).lean(),
      StockBatch.find({ product: { $in: productIds }, status: 'ACTIVE', qtyAvailable: { $gt: 0 } })
        .session(session || null)
        .lean(),
    ]);
    const productMap = new Map(products.map((p) => [String(p._id), p]));

    for (const item of settledRma.items) {
      const prod = productMap.get(String(item.product));
      const prodBatches = activeBatches.filter((b) => String(b.product) === String(item.product));
      const cogsRes = calculateInventoryCOGS({
        method: prod?.valuationMethod || 'FIFO',
        layers: prodBatches,
        qtyOut: item.quantity,
      });
      const effectiveUnitCost = round2(item.unitCost || cogsRes.unitCost || prod?.basePrice || 0);

      if (item.disposition === 'RESTOCK') {
        // Increment sellable Product.inventory.stockCount
        await Product.findByIdAndUpdate(
          item.product,
          { $inc: { 'inventory.stockCount': item.quantity } },
          withSession(session)
        );
        registerCompensation(async () => {
          await Product.findByIdAndUpdate(item.product, {
            $inc: { 'inventory.stockCount': -item.quantity },
          });
        });

        let restockedBatchId = item.batchId || null;
        if (restockedBatchId) {
          await StockBatch.findByIdAndUpdate(
            restockedBatchId,
            { $inc: { qtyAvailable: item.quantity }, $set: { status: 'ACTIVE' } },
            withSession(session)
          );
          registerCompensation(async () => {
            await StockBatch.findByIdAndUpdate(restockedBatchId, {
              $inc: { qtyAvailable: -item.quantity },
            });
          });
        } else if (prod?.trackingMode && prod.trackingMode !== 'NONE' && warehouse) {
          const bNum = item.batchNumber || `RMA-${settledRma.rmaNumber}`;
          const [createdBatch] = await StockBatch.create(
            [
              {
                product: item.product,
                warehouse: warehouse._id,
                batchNumber: bNum,
                unitCost: effectiveUnitCost,
                qtyInitial: item.quantity,
                qtyAvailable: item.quantity,
                status: 'ACTIVE',
                sourceRef: settledRma.rmaNumber,
                createdBy: actorId,
              },
            ],
            withSession(session)
          );
          restockedBatchId = createdBatch._id;
          registerCompensation(async () => {
            await StockBatch.deleteOne({ _id: createdBatch._id });
          });
        }

        ledgerDocs.push({
          productId: item.product,
          user: actorId,
          type: 'RETURN',
          quantity: item.quantity,
          warehouseId: warehouse?._id || null,
          batchId: restockedBatchId,
          unitCost: effectiveUnitCost,
          toLocation: warehouse?.code || 'MAIN',
          reason: `RMA Restock (${settledRma.rmaNumber} / ${creditNoteNumber})`,
          referenceId: creditNoteNumber,
        });
      } else if (item.disposition === 'QUARANTINE') {
        // Quarantine batch only — never increments sellable Product.inventory.stockCount
        let qBatchId = null;
        if (warehouse) {
          const qNum = `${item.batchNumber || 'QRN'}-${settledRma.rmaNumber}`;
          const [qBatch] = await StockBatch.create(
            [
              {
                product: item.product,
                warehouse: warehouse._id,
                batchNumber: qNum,
                unitCost: effectiveUnitCost,
                qtyInitial: item.quantity,
                qtyAvailable: item.quantity,
                status: 'QUARANTINED',
                sourceRef: settledRma.rmaNumber,
                notes: `RMA Quarantine (${item.reason})`,
                createdBy: actorId,
              },
            ],
            withSession(session)
          );
          qBatchId = qBatch._id;
          registerCompensation(async () => {
            await StockBatch.deleteOne({ _id: qBatch._id });
          });
        }

        ledgerDocs.push({
          productId: item.product,
          user: actorId,
          type: 'RETURN',
          quantity: 0,
          warehouseId: warehouse?._id || null,
          batchId: qBatchId,
          unitCost: effectiveUnitCost,
          reason: `RMA Quarantine (Non-Sellable qty ${item.quantity}, ${item.reason})`,
          referenceId: creditNoteNumber,
        });
      } else {
        // SCRAP write-off — logs COGS write-off ADJUSTMENT without adding to sellable stock
        ledgerDocs.push({
          productId: item.product,
          user: actorId,
          type: 'ADJUSTMENT',
          quantity: 0,
          warehouseId: warehouse?._id || null,
          batchId: item.batchId || null,
          unitCost: effectiveUnitCost,
          reason: `RMA Scrap Write-Off (qty ${item.quantity}, COGS ₹${round2(effectiveUnitCost * item.quantity)}, ${item.reason})`,
          referenceId: creditNoteNumber,
        });
      }
    }

    if (ledgerDocs.length > 0) {
      await InventoryTransaction.insertMany(ledgerDocs, withSession(session));
    }

    // Atomically post Credit Note deduction to Retailer.outstandingBalance
    if (creditNoteAmount > 0) {
      await Retailer.findByIdAndUpdate(
        settledRma.retailer,
        { $inc: { outstandingBalance: -creditNoteAmount } },
        withSession(session)
      );
      registerCompensation(async () => {
        await Retailer.findByIdAndUpdate(settledRma.retailer, {
          $inc: { outstandingBalance: creditNoteAmount },
        });
      });
    }

    await AuditLog.create(
      [
        {
          action: 'RMA_CREDIT_NOTE_ISSUED',
          actor: actorId,
          targetModel: 'ReturnRequest',
          targetId: settledRma._id,
          details: {
            rmaNumber: settledRma.rmaNumber,
            creditNoteNumber,
            creditNoteAmount,
            retailerId: settledRma.retailer,
            orderId: settledRma.order,
          },
          ipAddress,
        },
      ],
      withSession(session)
    );

    return settledRma;
  });
}

async function rejectReturnAtomic({ returnId, rejectionReason = '', actorId, ipAddress = '' }) {
  return runInTransaction(async (session) => {
    const rma = await ReturnRequest.findById(returnId).session(session || null);
    if (!rma) {
      const err = new Error('Return request not found');
      err.statusCode = 404;
      throw err;
    }

    const updated = await ReturnRequest.findOneAndUpdate(
      { _id: rma._id, status: { $in: ['REQUESTED', 'INSPECTED'] } },
      {
        $set: {
          status: 'REJECTED',
          approvedBy: actorId,
          approvedAt: new Date(),
          rejectionReason: String(rejectionReason || 'Rejected by manager').trim(),
        },
      },
      withSession(session, { new: true })
    );
    if (!updated) {
      const err = new Error(`Return request in '${rma.status}' state cannot be rejected`);
      err.statusCode = 409;
      throw err;
    }

    await AuditLog.create(
      [
        {
          action: 'RMA_REJECTED',
          actor: actorId,
          targetModel: 'ReturnRequest',
          targetId: rma._id,
          details: { rmaNumber: rma.rmaNumber, rejectionReason: updated.rejectionReason },
          ipAddress,
        },
      ],
      withSession(session)
    );

    return updated;
  });
}

module.exports = {
  VALID_TRACKING_MODES,
  VALID_VALUATION_METHODS,
  VALID_RETURN_REASONS,
  VALID_DISPOSITIONS,
  round2,
  allocateBatchFEFO,
  calculateInventoryCOGS,
  ensureDefaultWarehouse,
  inwardBatchAtomic,
  updateBatchStatusAtomic,
  createTransferAtomic,
  dispatchTransferAtomic,
  receiveTransferAtomic,
  cancelTransferAtomic,
  createReturnRequestAtomic,
  inspectReturnAtomic,
  approveReturnAndIssueCreditNoteAtomic,
  rejectReturnAtomic,
};
