const crypto = require('crypto');
const mongoose = require('mongoose');
const Order = require('../../models/Order');
const PurchaseOrder = require('../../models/PurchaseOrder');
const Collection = require('../../models/Collection');
const Product = require('../../models/Product');
const Retailer = require('../../models/Retailer');
const Supplier = require('../../models/Supplier');
const InventoryTransaction = require('../../models/InventoryTransaction');
const AuditLog = require('../../models/AuditLog');
const User = require('../../models/User');
const VyaparMapping = require('../../models/VyaparMapping');
const VyaparSyncLog = require('../../models/VyaparSyncLog');
const { runInTransaction, withSession } = require('../../utils/transaction');
const {
  parseVyaparXml,
  normalizeKey,
  round2,
  deriveFinancialYear,
} = require('./xmlParser');
const {
  parseCsv,
  readXlsxBuffer,
  parseVyaparTabularRows,
} = require('./spreadsheetParser');

const VOUCHER_PRIORITY = {
  STOCK_ADJUSTMENT: 1,
  PURCHASE: 2,
  SALES: 3,
  SALES_RETURN: 4,
  RECEIPT: 5,
  PAYMENT: 6,
};

function stableStringify(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

function computeSyncKey(distributorId, voucherType, invoiceNo, financialYear) {
  const canonical = `${normalizeKey(distributorId || 'DEFAULT')}|${normalizeKey(voucherType)}|${normalizeKey(invoiceNo)}|${normalizeKey(financialYear)}`;
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

function computePayloadHash(voucher) {
  const canonical = {
    voucherType: voucher.voucherType,
    invoiceNo: normalizeKey(voucher.invoiceNo),
    financialYear: normalizeKey(voucher.financialYear),
    partyKey: voucher.party ? normalizeKey(voucher.party.vyaparKey || voucher.party.vyaparName) : '',
    grossAmount: round2(voucher.grossAmount),
    taxAmount: round2(voucher.taxAmount),
    discountAmount: round2(voucher.discountAmount),
    roundOffAmount: round2(voucher.roundOffAmount),
    netPayable: round2(voucher.netPayable),
    paidAmount: round2(voucher.paidAmount),
    paymentMode: voucher.paymentMode || 'Cash',
    items: (voucher.items || [])
      .map((it) => ({
        vyaparKey: normalizeKey(it.vyaparKey || it.sku || it.itemName),
        quantity: Number(it.quantity) || 0,
        rate: round2(it.rate),
        amount: round2(it.amount),
      }))
      .sort((a, b) => a.vyaparKey.localeCompare(b.vyaparKey)),
  };
  return crypto.createHash('sha256').update(stableStringify(canonical)).digest('hex');
}

function buildConflictDiff(oldVoucher, newVoucher) {
  const oldItems = new Map();
  for (const it of (oldVoucher?.items || [])) {
    const k = normalizeKey(it.vyaparKey || it.sku || it.itemName);
    oldItems.set(k, (oldItems.get(k) || 0) + (Number(it.quantity) || 0));
  }
  const newItems = new Map();
  for (const it of (newVoucher?.items || [])) {
    const k = normalizeKey(it.vyaparKey || it.sku || it.itemName);
    newItems.set(k, (newItems.get(k) || 0) + (Number(it.quantity) || 0));
  }
  const allKeys = new Set([...oldItems.keys(), ...newItems.keys()]);
  const itemDeltas = [];
  for (const key of allKeys) {
    const prevQty = oldItems.get(key) || 0;
    const nextQty = newItems.get(key) || 0;
    if (prevQty !== nextQty) {
      itemDeltas.push({ vyaparKey: key, oldQty: prevQty, newQty: nextQty, deltaQty: nextQty - prevQty });
    }
  }
  return {
    netPayable: {
      old: round2(oldVoucher?.netPayable),
      new: round2(newVoucher?.netPayable),
      delta: round2((newVoucher?.netPayable || 0) - (oldVoucher?.netPayable || 0)),
    },
    roundOffAmount: {
      old: round2(oldVoucher?.roundOffAmount),
      new: round2(newVoucher?.roundOffAmount),
      delta: round2((newVoucher?.roundOffAmount || 0) - (oldVoucher?.roundOffAmount || 0)),
    },
    paidAmount: {
      old: round2(oldVoucher?.paidAmount),
      new: round2(newVoucher?.paidAmount),
      delta: round2((newVoucher?.paidAmount || 0) - (oldVoucher?.paidAmount || 0)),
    },
    itemDeltas,
  };
}

function parseSyncPayload({ format, fileName = '', rawText = '', fileContentBase64 = '', vouchers: directVouchers }) {
  const fmt = String(format || '').toLowerCase() || detectFormatFromFileName(fileName);

  if (fmt === 'json' || Array.isArray(directVouchers)) {
    const parsed = Array.isArray(directVouchers)
      ? { masters: { skus: [], parties: [], suppliers: [] }, vouchers: directVouchers }
      : JSON.parse(rawText || Buffer.from(fileContentBase64, 'base64').toString('utf8'));
    const normalizedVouchers = (parsed.vouchers || []).map((v) => ({
      ...v,
      voucherType: normalizeKey(v.voucherType || 'SALES'),
      invoiceNo: String(v.invoiceNo || '').trim(),
      financialYear: v.financialYear || deriveFinancialYear(v.voucherDate || new Date()),
      grossAmount: round2(v.grossAmount),
      taxAmount: round2(v.taxAmount),
      discountAmount: round2(v.discountAmount),
      roundOffAmount: round2(v.roundOffAmount),
      netPayable: round2(v.netPayable),
      paidAmount: round2(v.paidAmount),
      items: Array.isArray(v.items) ? v.items : [],
    }));
    return {
      format: 'json',
      masters: parsed.masters || { skus: [], parties: [], suppliers: [] },
      vouchers: normalizedVouchers,
    };
  }

  if (fmt === 'xml') {
    const xmlStr = rawText || Buffer.from(fileContentBase64, 'base64').toString('utf8');
    return { format: 'xml', ...parseVyaparXml(xmlStr) };
  }

  if (fmt === 'csv') {
    const csvStr = rawText || Buffer.from(fileContentBase64, 'base64').toString('utf8');
    const rows = parseCsv(csvStr);
    return { format: 'csv', ...parseVyaparTabularRows(rows, fileName) };
  }

  if (fmt === 'xlsx') {
    const buf = fileContentBase64
      ? Buffer.from(fileContentBase64, 'base64')
      : Buffer.from(rawText, 'binary');
    const rows = readXlsxBuffer(buf);
    return { format: 'xlsx', ...parseVyaparTabularRows(rows, fileName) };
  }

  const err = new Error(`Unsupported Vyapar sync format '${fmt}'. Use xml, csv, xlsx, or json.`);
  err.statusCode = 400;
  throw err;
}

function detectFormatFromFileName(fileName) {
  const lower = String(fileName || '').toLowerCase();
  if (lower.endsWith('.xml')) return 'xml';
  if (lower.endsWith('.csv')) return 'csv';
  if (lower.endsWith('.xlsx')) return 'xlsx';
  if (lower.endsWith('.json')) return 'json';
  return 'xml';
}

async function resolveActorUserId(explicitActorId) {
  if (explicitActorId && mongoose.Types.ObjectId.isValid(explicitActorId)) {
    return explicitActorId;
  }
  const fallback = await User.findOne({ role: { $in: ['Admin', 'Boss', 'Manager'] }, isActive: { $ne: false } })
    .select('_id')
    .lean();
  if (fallback?._id) return fallback._id;
  return new mongoose.Types.ObjectId();
}

/**
 * Bulk-loads existing mappings and auto-matches exact SKU, Barcode, GSTIN, or Supplier name
 * in O(1) batched queries (zero N+1 loops).
 */
async function buildBatchResolutionContext(distributorId, vouchers, actorUserId) {
  const distKey = normalizeKey(distributorId || 'DEFAULT');
  const skuKeys = new Set();
  const skuCodes = new Set();
  const barcodes = new Set();
  const partyKeys = new Set();
  const partyGstins = new Set();
  const supplierKeys = new Set();
  const supplierGstins = new Set();

  for (const v of vouchers) {
    for (const item of (v.items || [])) {
      const k = normalizeKey(item.vyaparKey || item.sku || item.itemName);
      if (k) skuKeys.add(k);
      if (item.sku) skuCodes.add(normalizeKey(item.sku));
      if (item.barcode) barcodes.add(String(item.barcode).trim());
    }
    if (v.party) {
      const pKey = normalizeKey(v.party.vyaparKey || v.party.gstin || v.party.vyaparName);
      if (v.voucherType === 'PURCHASE' || v.voucherType === 'PAYMENT') {
        if (pKey) supplierKeys.add(pKey);
        if (v.party.gstin) supplierGstins.add(normalizeKey(v.party.gstin));
      } else {
        if (pKey) partyKeys.add(pKey);
        if (v.party.gstin) partyGstins.add(normalizeKey(v.party.gstin));
      }
    }
  }

  const allMappingKeys = [...new Set([...skuKeys, ...partyKeys, ...supplierKeys])];
  const existingMappings = allMappingKeys.length > 0
    ? await VyaparMapping.find({
        distributorId: distKey,
        vyaparKey: { $in: allMappingKeys },
      }).lean()
    : [];

  const skuMap = new Map();
  const partyMap = new Map();
  const supplierMap = new Map();

  for (const m of existingMappings) {
    if (m.entityType === 'SKU') skuMap.set(m.vyaparKey, String(m.targetId));
    else if (m.entityType === 'PARTY') partyMap.set(m.vyaparKey, String(m.targetId));
    else if (m.entityType === 'SUPPLIER') supplierMap.set(m.vyaparKey, String(m.targetId));
  }

  // Auto-match unmapped SKUs by exact SKU, productCode, or barcode
  const productOrClauses = [];
  const candidateSkus = [...new Set([...skuKeys, ...skuCodes])];
  if (candidateSkus.length > 0) {
    productOrClauses.push({ sku: { $in: candidateSkus } });
    productOrClauses.push({ productCode: { $in: candidateSkus } });
  }
  if (barcodes.size > 0) {
    productOrClauses.push({ barcode: { $in: [...barcodes] } });
  }
  const mappedProductIds = [...new Set([...skuMap.values()])];
  if (mappedProductIds.length > 0) {
    productOrClauses.push({ _id: { $in: mappedProductIds } });
  }

  const products = productOrClauses.length > 0
    ? await Product.find({ $or: productOrClauses }).lean()
    : [];

  const productById = new Map();
  const productBySku = new Map();
  const productByBarcode = new Map();
  for (const p of products) {
    productById.set(String(p._id), p);
    if (p.sku) productBySku.set(normalizeKey(p.sku), p);
    if (p.productCode) productBySku.set(normalizeKey(p.productCode), p);
    if (p.barcode) productByBarcode.set(String(p.barcode).trim(), p);
  }

  // Auto-match unmapped Retailers by exact GSTIN
  const retailerOrClauses = [];
  if (partyGstins.size > 0) {
    retailerOrClauses.push({ gstNumber: { $in: [...partyGstins] } });
  }
  const mappedRetailerIds = [...new Set([...partyMap.values()])];
  if (mappedRetailerIds.length > 0) {
    retailerOrClauses.push({ _id: { $in: mappedRetailerIds } });
  }
  const retailers = retailerOrClauses.length > 0
    ? await Retailer.find({ $or: retailerOrClauses }).lean()
    : [];

  const retailerById = new Map();
  const retailerByGstin = new Map();
  for (const r of retailers) {
    retailerById.set(String(r._id), r);
    if (r.gstNumber) retailerByGstin.set(normalizeKey(r.gstNumber), r);
  }

  // Auto-match unmapped Suppliers by GSTIN or exact name
  const supplierOrClauses = [];
  if (supplierGstins.size > 0) {
    supplierOrClauses.push({ gstNumber: { $in: [...supplierGstins] } });
  }
  const mappedSupplierIds = [...new Set([...supplierMap.values()])];
  if (mappedSupplierIds.length > 0) {
    supplierOrClauses.push({ _id: { $in: mappedSupplierIds } });
  }
  const suppliers = supplierOrClauses.length > 0
    ? await Supplier.find({ $or: supplierOrClauses }).lean()
    : await Supplier.find({}).limit(200).lean();

  const supplierById = new Map();
  const supplierByGstin = new Map();
  const supplierByName = new Map();
  for (const s of suppliers) {
    supplierById.set(String(s._id), s);
    if (s.gstNumber) supplierByGstin.set(normalizeKey(s.gstNumber), s);
    if (s.name) supplierByName.set(normalizeKey(s.name), s);
  }

  const autoMappingsToPersist = [];

  function resolveSku(item) {
    const key = normalizeKey(item.vyaparKey || item.sku || item.itemName);
    const existingId = skuMap.get(key);
    if (existingId && productById.has(existingId)) {
      return productById.get(existingId);
    }

    let matched = null;
    let matchMethod = null;
    if (item.sku && productBySku.has(normalizeKey(item.sku))) {
      matched = productBySku.get(normalizeKey(item.sku));
      matchMethod = 'AUTO_SKU';
    } else if (productBySku.has(key)) {
      matched = productBySku.get(key);
      matchMethod = 'AUTO_SKU';
    } else if (item.barcode && productByBarcode.has(String(item.barcode).trim())) {
      matched = productByBarcode.get(String(item.barcode).trim());
      matchMethod = 'AUTO_BARCODE';
    }

    if (matched) {
      skuMap.set(key, String(matched._id));
      autoMappingsToPersist.push({
        updateOne: {
          filter: { distributorId: distKey, entityType: 'SKU', vyaparKey: key },
          update: {
            $setOnInsert: {
              distributorId: distKey,
              entityType: 'SKU',
              vyaparKey: key,
              vyaparName: item.itemName || key,
              vyaparHsn: item.hsnCode || '',
              vyaparBarcode: item.barcode || '',
              targetModel: 'Product',
              targetId: matched._id,
              matchMethod,
              createdBy: actorUserId,
            },
          },
          upsert: true,
        },
      });
    }
    return matched;
  }

  function resolveRetailer(party) {
    if (!party) return null;
    const key = normalizeKey(party.vyaparKey || party.gstin || party.vyaparName);
    const existingId = partyMap.get(key);
    if (existingId && retailerById.has(existingId)) {
      return retailerById.get(existingId);
    }

    const gstin = normalizeKey(party.gstin);
    const matched = gstin && retailerByGstin.has(gstin) ? retailerByGstin.get(gstin) : null;
    if (matched) {
      partyMap.set(key, String(matched._id));
      autoMappingsToPersist.push({
        updateOne: {
          filter: { distributorId: distKey, entityType: 'PARTY', vyaparKey: key },
          update: {
            $setOnInsert: {
              distributorId: distKey,
              entityType: 'PARTY',
              vyaparKey: key,
              vyaparName: party.vyaparName || key,
              vyaparGstin: gstin,
              targetModel: 'Retailer',
              targetId: matched._id,
              matchMethod: 'AUTO_GSTIN',
              createdBy: actorUserId,
            },
          },
          upsert: true,
        },
      });
    }
    return matched;
  }

  function resolveSupplier(party) {
    if (!party) return null;
    const key = normalizeKey(party.vyaparKey || party.gstin || party.vyaparName);
    const existingId = supplierMap.get(key);
    if (existingId && supplierById.has(existingId)) {
      return supplierById.get(existingId);
    }

    const gstin = normalizeKey(party.gstin);
    const matched =
      (gstin && supplierByGstin.has(gstin) ? supplierByGstin.get(gstin) : null) ||
      supplierByName.get(normalizeKey(party.vyaparName));

    if (matched) {
      supplierMap.set(key, String(matched._id));
      autoMappingsToPersist.push({
        updateOne: {
          filter: { distributorId: distKey, entityType: 'SUPPLIER', vyaparKey: key },
          update: {
            $setOnInsert: {
              distributorId: distKey,
              entityType: 'SUPPLIER',
              vyaparKey: key,
              vyaparName: party.vyaparName || key,
              vyaparGstin: gstin,
              targetModel: 'Supplier',
              targetId: matched._id,
              matchMethod: gstin && supplierByGstin.has(gstin) ? 'AUTO_GSTIN' : 'MANUAL',
              createdBy: actorUserId,
            },
          },
          upsert: true,
        },
      });
    }
    return matched;
  }

  async function flushAutoMappings() {
    if (autoMappingsToPersist.length > 0) {
      await VyaparMapping.bulkWrite(autoMappingsToPersist, { ordered: false });
      autoMappingsToPersist.length = 0;
    }
  }

  return {
    resolveSku,
    resolveRetailer,
    resolveSupplier,
    flushAutoMappings,
  };
}

/**
 * Commits a single fully mapped voucher inside an atomic transaction.
 * Uses InventoryTransaction.type enum values: INWARD, OUTWARD, RETURN, ADJUSTMENT.
 */
async function commitMappedVoucher({
  voucher,
  syncKey,
  resolvedItems,
  retailer,
  supplier,
  actorUserId,
  ipAddress = '',
}) {
  return runInTransaction(async (session, { registerCompensation }) => {
    const voucherRef = `VYAPAR:${voucher.voucherType}:${voucher.invoiceNo}`;
    const erpRefs = {};

    if (voucher.voucherType === 'PURCHASE') {
      const poItems = resolvedItems.map((ri) => ({
        product: ri.product._id,
        orderedQty: ri.quantity,
        receivedQty: ri.quantity,
        unitCost: ri.rate,
        totalCost: ri.amount,
      }));
      const poNumber = `VY-PO-${voucher.invoiceNo}-${syncKey.slice(0, 6).toUpperCase()}`;

      const [po] = await PurchaseOrder.create(
        [
          {
            poNumber,
            supplier: supplier._id,
            createdBy: actorUserId,
            items: poItems,
            totalAmount: round2(voucher.netPayable),
            roundOffAmount: round2(voucher.roundOffAmount),
            status: 'COMPLETED',
            receivedDate: new Date(voucher.voucherDate || Date.now()),
            source: 'VYAPAR',
            externalVoucherRef: voucherRef,
            clientSyncId: syncKey,
          },
        ],
        withSession(session)
      );
      erpRefs.purchaseOrderId = po._id;
      registerCompensation(async () => {
        await PurchaseOrder.deleteOne({ _id: po._id });
      });

      // Bulk-increment Product stock
      const stockOps = resolvedItems.map((ri) => ({
        updateOne: {
          filter: { _id: ri.product._id },
          update: { $inc: { 'inventory.stockCount': ri.quantity } },
        },
      }));
      if (stockOps.length > 0) {
        await Product.bulkWrite(stockOps, withSession(session));
        registerCompensation(async () => {
          await Product.bulkWrite(
            resolvedItems.map((ri) => ({
              updateOne: {
                filter: { _id: ri.product._id },
                update: { $inc: { 'inventory.stockCount': -ri.quantity } },
              },
            }))
          );
        });

        const txDocs = resolvedItems.map((ri) => ({
          productId: ri.product._id,
          user: actorUserId,
          type: 'INWARD',
          quantity: ri.quantity,
          reason: `Vyapar Purchase ${voucher.invoiceNo}`,
          referenceId: po._id.toString(),
        }));
        await InventoryTransaction.insertMany(txDocs, withSession(session));
      }

      await Supplier.findByIdAndUpdate(
        supplier._id,
        { $inc: { totalPurchasedValue: round2(voucher.netPayable) } },
        withSession(session)
      );
      registerCompensation(async () => {
        await Supplier.findByIdAndUpdate(supplier._id, {
          $inc: { totalPurchasedValue: -round2(voucher.netPayable) },
        });
      });

      return { ok: true, erpRefs };
    }

    if (voucher.voucherType === 'STOCK_ADJUSTMENT') {
      const productIds = resolvedItems.map((ri) => ri.product._id);
      const currentDocs = await Product.find({ _id: { $in: productIds } })
        .select('_id inventory.stockCount')
        .session(session || null);
      const currentMap = new Map(currentDocs.map((d) => [String(d._id), Number(d.inventory?.stockCount || 0)]));

      const stockOps = [];
      const txDocs = [];
      const appliedDeltas = [];

      for (const ri of resolvedItems) {
        const cur = currentMap.get(String(ri.product._id)) || 0;
        const delta = ri.isAbsoluteTarget
          ? Math.max(0, Number(ri.targetStockCount)) - cur
          : Math.max(-cur, Number(ri.signedQuantity || 0));
        if (delta === 0) continue;

        stockOps.push({
          updateOne: {
            filter: { _id: ri.product._id },
            update: { $inc: { 'inventory.stockCount': delta } },
          },
        });
        appliedDeltas.push({ productId: ri.product._id, delta });
        txDocs.push({
          productId: ri.product._id,
          user: actorUserId,
          type: 'ADJUSTMENT',
          quantity: delta,
          reason: `Vyapar Stock Sync ${voucher.invoiceNo}`,
          referenceId: voucherRef,
        });
      }

      if (stockOps.length > 0) {
        await Product.bulkWrite(stockOps, withSession(session));
        registerCompensation(async () => {
          await Product.bulkWrite(
            appliedDeltas.map((d) => ({
              updateOne: {
                filter: { _id: d.productId },
                update: { $inc: { 'inventory.stockCount': -d.delta } },
              },
            }))
          );
        });
        await InventoryTransaction.insertMany(txDocs, withSession(session));
      }

      return { ok: true, erpRefs };
    }

    if (voucher.voucherType === 'SALES') {
      // Aggregate quantities by productId to prevent split-line oversell
      const qtyByProduct = new Map();
      for (const ri of resolvedItems) {
        const idStr = String(ri.product._id);
        const existing = qtyByProduct.get(idStr);
        if (existing) {
          existing.quantity += ri.quantity;
        } else {
          qtyByProduct.set(idStr, { product: ri.product, quantity: ri.quantity });
        }
      }

      // Atomic conditional $gte stock deduction
      const shortfalls = [];
      const deducted = [];
      for (const entry of qtyByProduct.values()) {
        const updated = await Product.findOneAndUpdate(
          {
            _id: entry.product._id,
            'inventory.stockCount': { $gte: entry.quantity },
          },
          { $inc: { 'inventory.stockCount': -entry.quantity } },
          withSession(session, { new: true })
        );
        if (!updated) {
          const fresh = await Product.findById(entry.product._id)
            .select('sku name inventory.stockCount')
            .session(session || null);
          shortfalls.push({
            productId: entry.product._id,
            sku: fresh?.sku || entry.product.sku,
            name: fresh?.name || entry.product.name,
            requiredQty: entry.quantity,
            availableQty: Number(fresh?.inventory?.stockCount || 0),
          });
        } else {
          deducted.push(entry);
          registerCompensation(async () => {
            await Product.findByIdAndUpdate(entry.product._id, {
              $inc: { 'inventory.stockCount': entry.quantity },
            });
          });
        }
      }

      if (shortfalls.length > 0) {
        const stockErr = new Error('Insufficient ERP stock for Vyapar counter sale');
        stockErr.code = 'VYAPAR_STOCK_SHORTFALL';
        stockErr.stockShortfalls = shortfalls;
        throw stockErr;
      }

      const orderItems = resolvedItems.map((ri) => ({
        product: ri.product._id,
        quantity: ri.quantity,
        wholesalePriceAtTime: ri.rate,
        subTotal: ri.amount,
        locationSnap: ri.product.inventory?.physicalPath || 'Vyapar Counter',
      }));

      const netPayable = round2(voucher.netPayable);
      const paidAmount = round2(Math.min(Math.max(0, voucher.paidAmount || 0), netPayable));
      const unpaidDelta = round2(netPayable - paidAmount);

      const [order] = await Order.create(
        [
          {
            salesman: retailer.assignedSalesman || actorUserId,
            retailer: retailer._id,
            items: orderItems,
            paymentTerms: unpaidDelta === 0 ? 'Ready Cash' : 'Credit',
            totalOrderValue: round2(voucher.grossAmount || netPayable),
            discountApplied: round2(voucher.discountAmount || 0),
            roundOffAmount: round2(voucher.roundOffAmount || 0),
            netPayable,
            status: 'Delivered',
            source: 'VYAPAR',
            externalVoucherRef: voucherRef,
            clientSyncId: syncKey,
          },
        ],
        withSession(session)
      );
      erpRefs.orderId = order._id;
      registerCompensation(async () => {
        await Order.deleteOne({ _id: order._id });
      });

      const txDocs = Array.from(qtyByProduct.values()).map((entry) => ({
        productId: entry.product._id,
        user: actorUserId,
        type: 'OUTWARD',
        quantity: -entry.quantity,
        reason: `Vyapar Counter Sale ${voucher.invoiceNo}`,
        referenceId: order._id.toString(),
      }));
      await InventoryTransaction.insertMany(txDocs, withSession(session));

      if (paidAmount > 0) {
        const [col] = await Collection.create(
          [
            {
              salesman: retailer.assignedSalesman || actorUserId,
              clientType: 'Shop',
              retailer: retailer._id,
              amountCollected: paidAmount,
              paymentMode: voucher.paymentMode || 'Cash',
              referenceNumber: voucher.invoiceNo,
              note: `Auto-posted counter payment for Vyapar Invoice ${voucher.invoiceNo}`,
              source: 'VYAPAR',
              externalVoucherRef: voucherRef,
              clientSyncId: `${syncKey}:PAY`,
            },
          ],
          withSession(session)
        );
        erpRefs.collectionId = col._id;
        registerCompensation(async () => {
          await Collection.deleteOne({ _id: col._id });
        });
      }

      const retailerUpdate = {
        $set: { lastOrderDate: new Date(voucher.voucherDate || Date.now()) },
      };
      if (unpaidDelta !== 0) {
        retailerUpdate.$inc = { outstandingBalance: unpaidDelta };
      }
      await Retailer.findByIdAndUpdate(retailer._id, retailerUpdate, withSession(session));
      if (unpaidDelta !== 0) {
        registerCompensation(async () => {
          await Retailer.findByIdAndUpdate(retailer._id, {
            $inc: { outstandingBalance: -unpaidDelta },
          });
        });
      }

      return { ok: true, erpRefs };
    }

    if (voucher.voucherType === 'SALES_RETURN') {
      const stockOps = resolvedItems.map((ri) => ({
        updateOne: {
          filter: { _id: ri.product._id },
          update: { $inc: { 'inventory.stockCount': ri.quantity } },
        },
      }));
      if (stockOps.length > 0) {
        await Product.bulkWrite(stockOps, withSession(session));
        registerCompensation(async () => {
          await Product.bulkWrite(
            resolvedItems.map((ri) => ({
              updateOne: {
                filter: { _id: ri.product._id },
                update: { $inc: { 'inventory.stockCount': -ri.quantity } },
              },
            }))
          );
        });

        const txDocs = resolvedItems.map((ri) => ({
          productId: ri.product._id,
          user: actorUserId,
          type: 'RETURN',
          quantity: ri.quantity,
          reason: `Vyapar Sales Return ${voucher.invoiceNo}`,
          referenceId: voucherRef,
        }));
        await InventoryTransaction.insertMany(txDocs, withSession(session));
      }

      const creditAmount = round2(voucher.netPayable);
      if (retailer && creditAmount > 0) {
        await Retailer.findByIdAndUpdate(
          retailer._id,
          { $inc: { outstandingBalance: -creditAmount } },
          withSession(session)
        );
        registerCompensation(async () => {
          await Retailer.findByIdAndUpdate(retailer._id, {
            $inc: { outstandingBalance: creditAmount },
          });
        });
      }

      return { ok: true, erpRefs };
    }

    if (voucher.voucherType === 'RECEIPT') {
      const amount = round2(voucher.paidAmount || voucher.netPayable);
      const [col] = await Collection.create(
        [
          {
            salesman: retailer.assignedSalesman || actorUserId,
            clientType: 'Shop',
            retailer: retailer._id,
            amountCollected: amount,
            paymentMode: voucher.paymentMode || 'Cash',
            referenceNumber: voucher.invoiceNo,
            note: voucher.narration || `Vyapar Receipt ${voucher.invoiceNo}`,
            source: 'VYAPAR',
            externalVoucherRef: voucherRef,
            clientSyncId: syncKey,
          },
        ],
        withSession(session)
      );
      erpRefs.collectionId = col._id;
      registerCompensation(async () => {
        await Collection.deleteOne({ _id: col._id });
      });

      await Retailer.findByIdAndUpdate(
        retailer._id,
        {
          $inc: { outstandingBalance: -amount },
          $set: { 'metrics.lastPaymentDate': new Date(voucher.voucherDate || Date.now()) },
        },
        withSession(session)
      );
      registerCompensation(async () => {
        await Retailer.findByIdAndUpdate(retailer._id, {
          $inc: { outstandingBalance: amount },
        });
      });

      return { ok: true, erpRefs };
    }

    // PAYMENT (Supplier payment) — audit tracked cleanly
    await AuditLog.create(
      [
        {
          action: 'VYAPAR_SUPPLIER_PAYMENT_SYNCED',
          performedBy: actorUserId,
          targetId: supplier ? String(supplier._id) : voucher.invoiceNo,
          details: {
            invoiceNo: voucher.invoiceNo,
            amount: round2(voucher.netPayable),
            paymentMode: voucher.paymentMode,
          },
          ipAddress,
        },
      ],
      withSession(session)
    );
    return { ok: true, erpRefs };
  });
}

function validateVoucherMappings(voucher, ctx) {
  const missingMappings = [];
  const resolvedItems = [];
  let retailer = null;
  let supplier = null;

  const needsRetailer = ['SALES', 'SALES_RETURN', 'RECEIPT'].includes(voucher.voucherType);
  const needsSupplier = ['PURCHASE', 'PAYMENT'].includes(voucher.voucherType);
  const needsItems = ['SALES', 'PURCHASE', 'SALES_RETURN', 'STOCK_ADJUSTMENT'].includes(voucher.voucherType);

  if (needsRetailer) {
    if (!voucher.party || !voucher.party.vyaparName) {
      missingMappings.push({
        entityType: 'PARTY',
        vyaparKey: 'UNKNOWN_PARTY',
        vyaparName: 'Missing Party Name',
        gstin: '',
      });
    } else {
      retailer = ctx.resolveRetailer(voucher.party);
      if (!retailer) {
        missingMappings.push({
          entityType: 'PARTY',
          vyaparKey: normalizeKey(voucher.party.vyaparKey || voucher.party.gstin || voucher.party.vyaparName),
          vyaparName: voucher.party.vyaparName,
          gstin: voucher.party.gstin || '',
        });
      }
    }
  }

  if (needsSupplier) {
    if (!voucher.party || !voucher.party.vyaparName) {
      missingMappings.push({
        entityType: 'SUPPLIER',
        vyaparKey: 'UNKNOWN_SUPPLIER',
        vyaparName: 'Missing Supplier Name',
        gstin: '',
      });
    } else {
      supplier = ctx.resolveSupplier(voucher.party);
      if (!supplier) {
        missingMappings.push({
          entityType: 'SUPPLIER',
          vyaparKey: normalizeKey(voucher.party.vyaparKey || voucher.party.gstin || voucher.party.vyaparName),
          vyaparName: voucher.party.vyaparName,
          gstin: voucher.party.gstin || '',
        });
      }
    }
  }

  if (needsItems) {
    for (const item of (voucher.items || [])) {
      const product = ctx.resolveSku(item);
      if (!product) {
        missingMappings.push({
          entityType: 'SKU',
          vyaparKey: normalizeKey(item.vyaparKey || item.sku || item.itemName),
          vyaparName: item.itemName || item.sku || 'Unknown Item',
          hsnCode: item.hsnCode || '',
          barcode: item.barcode || '',
        });
      } else {
        resolvedItems.push({
          ...item,
          product,
        });
      }
    }
  }

  // Deduplicate missingMappings
  const seen = new Set();
  const uniqueMissing = [];
  for (const m of missingMappings) {
    const k = `${m.entityType}|${m.vyaparKey}`;
    if (!seen.has(k)) {
      seen.add(k);
      uniqueMissing.push(m);
    }
  }

  return { missingMappings: uniqueMissing, resolvedItems, retailer, supplier };
}

/**
 * Main batch ingestion entry point for POST /api/connectors/vyapar/sync.
 */
async function ingestVyaparBatch({
  distributorId = 'DEFAULT',
  format,
  fileName = '',
  rawText = '',
  fileContentBase64 = '',
  vouchers: directVouchers,
  actorUserId,
  connectorKeyId = null,
  ipAddress = '',
}) {
  const distKey = normalizeKey(distributorId || 'DEFAULT');
  const batchId = `VYB-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const resolvedActor = await resolveActorUserId(actorUserId);

  const parsed = parseSyncPayload({
    format,
    fileName,
    rawText,
    fileContentBase64,
    vouchers: directVouchers,
  });

  // Sort vouchers in dependency order so PURCHASE/STOCK_ADJUSTMENT execute before SALES
  const sortedVouchers = [...(parsed.vouchers || [])].sort(
    (a, b) => (VOUCHER_PRIORITY[a.voucherType] || 99) - (VOUCHER_PRIORITY[b.voucherType] || 99)
  );

  // Batch lookup existing sync logs by syncKey (zero N+1)
  const syncKeys = sortedVouchers.map((v) =>
    computeSyncKey(distKey, v.voucherType, v.invoiceNo, v.financialYear)
  );
  const existingLogs = syncKeys.length > 0
    ? await VyaparSyncLog.find({ syncKey: { $in: syncKeys } })
    : [];
  const existingLogMap = new Map(existingLogs.map((l) => [l.syncKey, l]));

  const ctx = await buildBatchResolutionContext(distKey, sortedVouchers, resolvedActor);

  const summary = {
    batchId,
    distributorId: distKey,
    format: parsed.format,
    fileName,
    totalVouchers: sortedVouchers.length,
    mastersDetected: {
      skus: parsed.masters?.skus?.length || 0,
      parties: parsed.masters?.parties?.length || 0,
      suppliers: parsed.masters?.suppliers?.length || 0,
    },
    committed: 0,
    duplicateSkipped: 0,
    quarantinedMapping: 0,
    quarantinedStock: 0,
    conflicts: 0,
    failed: 0,
    results: [],
  };

  for (const voucher of sortedVouchers) {
    const syncKey = computeSyncKey(distKey, voucher.voucherType, voucher.invoiceNo, voucher.financialYear);
    const payloadHash = computePayloadHash(voucher);
    const existing = existingLogMap.get(syncKey);

    if (existing) {
      if (existing.status === 'COMMITTED') {
        if (existing.payloadHash === payloadHash) {
          summary.duplicateSkipped += 1;
          summary.results.push({
            invoiceNo: voucher.invoiceNo,
            voucherType: voucher.voucherType,
            syncKey,
            status: 'DUPLICATE_SKIPPED',
            logId: existing._id,
          });
          continue;
        }
        // Same syncKey but modified payload -> CONFLICT_MODIFIED (never silent overwrite)
        existing.status = 'CONFLICT_MODIFIED';
        existing.pendingPayload = voucher;
        existing.pendingPayloadHash = payloadHash;
        existing.conflictDiff = buildConflictDiff(existing.normalizedVoucher, voucher);
        await existing.save();

        summary.conflicts += 1;
        summary.results.push({
          invoiceNo: voucher.invoiceNo,
          voucherType: voucher.voucherType,
          syncKey,
          status: 'CONFLICT_MODIFIED',
          logId: existing._id,
          conflictDiff: existing.conflictDiff,
        });
        continue;
      }

      if (existing.status === 'CONFLICT_MODIFIED') {
        existing.pendingPayload = voucher;
        existing.pendingPayloadHash = payloadHash;
        existing.conflictDiff = buildConflictDiff(existing.normalizedVoucher, voucher);
        await existing.save();
        summary.conflicts += 1;
        summary.results.push({
          invoiceNo: voucher.invoiceNo,
          voucherType: voucher.voucherType,
          syncKey,
          status: 'CONFLICT_MODIFIED',
          logId: existing._id,
        });
        continue;
      }
      // Otherwise (previously QUARANTINED_* or FAILED), fall through and retry!
    }

    const { missingMappings, resolvedItems, retailer, supplier } = validateVoucherMappings(voucher, ctx);

    if (missingMappings.length > 0) {
      const logDoc = await upsertSyncLog(existing, {
        distributorId: distKey,
        batchId,
        sourceFileName: fileName,
        sourceFormat: parsed.format,
        voucherType: voucher.voucherType,
        invoiceNo: voucher.invoiceNo,
        financialYear: voucher.financialYear,
        voucherDate: voucher.voucherDate ? new Date(voucher.voucherDate) : new Date(),
        syncKey,
        payloadHash,
        status: 'QUARANTINED_MAPPING',
        roundOffAmount: round2(voucher.roundOffAmount),
        totalAmount: round2(voucher.netPayable),
        normalizedVoucher: voucher,
        missingMappings,
        stockShortfalls: [],
        errorMessage: `Unmapped Vyapar entities (${missingMappings.length})`,
        syncedBy: resolvedActor,
        connectorKeyId,
      });
      summary.quarantinedMapping += 1;
      summary.results.push({
        invoiceNo: voucher.invoiceNo,
        voucherType: voucher.voucherType,
        syncKey,
        status: 'QUARANTINED_MAPPING',
        logId: logDoc._id,
        missingMappings,
      });
      continue;
    }

    try {
      const commitRes = await commitMappedVoucher({
        voucher,
        syncKey,
        resolvedItems,
        retailer,
        supplier,
        actorUserId: resolvedActor,
        ipAddress,
      });

      const logDoc = await upsertSyncLog(existing, {
        distributorId: distKey,
        batchId,
        sourceFileName: fileName,
        sourceFormat: parsed.format,
        voucherType: voucher.voucherType,
        invoiceNo: voucher.invoiceNo,
        financialYear: voucher.financialYear,
        voucherDate: voucher.voucherDate ? new Date(voucher.voucherDate) : new Date(),
        syncKey,
        payloadHash,
        status: 'COMMITTED',
        roundOffAmount: round2(voucher.roundOffAmount),
        totalAmount: round2(voucher.netPayable),
        normalizedVoucher: voucher,
        missingMappings: [],
        stockShortfalls: [],
        erpRefs: commitRes.erpRefs,
        errorMessage: '',
        syncedBy: resolvedActor,
        connectorKeyId,
        replayedAt: existing ? new Date() : undefined,
      });

      summary.committed += 1;
      summary.results.push({
        invoiceNo: voucher.invoiceNo,
        voucherType: voucher.voucherType,
        syncKey,
        status: 'COMMITTED',
        logId: logDoc._id,
        erpRefs: commitRes.erpRefs,
      });
    } catch (err) {
      if (err.code === 'VYAPAR_STOCK_SHORTFALL') {
        const logDoc = await upsertSyncLog(existing, {
          distributorId: distKey,
          batchId,
          sourceFileName: fileName,
          sourceFormat: parsed.format,
          voucherType: voucher.voucherType,
          invoiceNo: voucher.invoiceNo,
          financialYear: voucher.financialYear,
          voucherDate: voucher.voucherDate ? new Date(voucher.voucherDate) : new Date(),
          syncKey,
          payloadHash,
          status: 'QUARANTINED_STOCK',
          roundOffAmount: round2(voucher.roundOffAmount),
          totalAmount: round2(voucher.netPayable),
          normalizedVoucher: voucher,
          missingMappings: [],
          stockShortfalls: err.stockShortfalls || [],
          errorMessage: err.message,
          syncedBy: resolvedActor,
          connectorKeyId,
        });
        summary.quarantinedStock += 1;
        summary.results.push({
          invoiceNo: voucher.invoiceNo,
          voucherType: voucher.voucherType,
          syncKey,
          status: 'QUARANTINED_STOCK',
          logId: logDoc._id,
          stockShortfalls: err.stockShortfalls || [],
        });
      } else {
        const logDoc = await upsertSyncLog(existing, {
          distributorId: distKey,
          batchId,
          sourceFileName: fileName,
          sourceFormat: parsed.format,
          voucherType: voucher.voucherType,
          invoiceNo: voucher.invoiceNo,
          financialYear: voucher.financialYear,
          voucherDate: voucher.voucherDate ? new Date(voucher.voucherDate) : new Date(),
          syncKey,
          payloadHash,
          status: 'FAILED',
          roundOffAmount: round2(voucher.roundOffAmount),
          totalAmount: round2(voucher.netPayable),
          normalizedVoucher: voucher,
          errorMessage: err.message,
          syncedBy: resolvedActor,
          connectorKeyId,
        });
        summary.failed += 1;
        summary.results.push({
          invoiceNo: voucher.invoiceNo,
          voucherType: voucher.voucherType,
          syncKey,
          status: 'FAILED',
          logId: logDoc._id,
          error: err.message,
        });
      }
    }
  }

  await ctx.flushAutoMappings();

  // Record master-only auto-matches if master.xml was uploaded with 0 vouchers
  if (sortedVouchers.length === 0 && parsed.masters) {
    const masterSkus = parsed.masters.skus || [];
    const masterParties = parsed.masters.parties || [];
    const masterSuppliers = parsed.masters.suppliers || [];
    if (masterSkus.length + masterParties.length + masterSuppliers.length > 0) {
      const synthetic = [
        {
          voucherType: 'SALES',
          invoiceNo: 'MASTER-PREVIEW',
          financialYear: deriveFinancialYear(new Date()),
          items: masterSkus.map((s) => ({
            vyaparKey: s.vyaparKey,
            itemName: s.vyaparName,
            sku: s.sku,
            hsnCode: s.hsnCode,
            barcode: s.barcode,
            quantity: 1,
            rate: 0,
            amount: 0,
          })),
          party: null,
        },
        ...masterParties.map((p) => ({
          voucherType: 'RECEIPT',
          invoiceNo: `MASTER-PARTY-${p.vyaparKey}`,
          financialYear: deriveFinancialYear(new Date()),
          items: [],
          party: p,
        })),
        ...masterSuppliers.map((s) => ({
          voucherType: 'PURCHASE',
          invoiceNo: `MASTER-SUP-${s.vyaparKey}`,
          financialYear: deriveFinancialYear(new Date()),
          items: [],
          party: s,
        })),
      ];
      const masterCtx = await buildBatchResolutionContext(distKey, synthetic, resolvedActor);
      const unmappedMasters = [];
      for (const s of masterSkus) {
        if (!masterCtx.resolveSku({ ...s, itemName: s.vyaparName })) {
          unmappedMasters.push({ entityType: 'SKU', vyaparKey: s.vyaparKey, vyaparName: s.vyaparName, hsnCode: s.hsnCode, barcode: s.barcode });
        }
      }
      for (const p of masterParties) {
        if (!masterCtx.resolveRetailer(p)) {
          unmappedMasters.push({ entityType: 'PARTY', vyaparKey: p.vyaparKey, vyaparName: p.vyaparName, gstin: p.gstin });
        }
      }
      for (const sup of masterSuppliers) {
        if (!masterCtx.resolveSupplier(sup)) {
          unmappedMasters.push({ entityType: 'SUPPLIER', vyaparKey: sup.vyaparKey, vyaparName: sup.vyaparName, gstin: sup.gstin });
        }
      }
      await masterCtx.flushAutoMappings();
      summary.unmappedMasters = unmappedMasters;
    }
  }

  return summary;
}

async function upsertSyncLog(existingDoc, fields) {
  if (existingDoc) {
    Object.assign(existingDoc, fields);
    return existingDoc.save();
  }
  return VyaparSyncLog.create(fields);
}

/**
 * Replays a single QUARANTINED_MAPPING or QUARANTINED_STOCK log after mappings/stock are resolved.
 */
async function replayQuarantinedLog(logId, actorUserId, ipAddress = '') {
  const log = await VyaparSyncLog.findById(logId);
  if (!log) {
    const err = new Error('Vyapar sync log not found');
    err.statusCode = 404;
    throw err;
  }
  if (!['QUARANTINED_MAPPING', 'QUARANTINED_STOCK', 'FAILED'].includes(log.status)) {
    const err = new Error(`Only quarantined or failed sync logs can be replayed (current status: ${log.status})`);
    err.statusCode = 400;
    throw err;
  }

  const voucher = log.normalizedVoucher;
  const resolvedActor = await resolveActorUserId(actorUserId);
  const ctx = await buildBatchResolutionContext(log.distributorId, [voucher], resolvedActor);
  const { missingMappings, resolvedItems, retailer, supplier } = validateVoucherMappings(voucher, ctx);
  await ctx.flushAutoMappings();

  if (missingMappings.length > 0) {
    log.status = 'QUARANTINED_MAPPING';
    log.missingMappings = missingMappings;
    log.errorMessage = `Still missing ${missingMappings.length} mapping(s)`;
    await log.save();
    return { status: log.status, log };
  }

  try {
    const commitRes = await commitMappedVoucher({
      voucher,
      syncKey: log.syncKey,
      resolvedItems,
      retailer,
      supplier,
      actorUserId: resolvedActor,
      ipAddress,
    });
    log.status = 'COMMITTED';
    log.missingMappings = [];
    log.stockShortfalls = [];
    log.erpRefs = commitRes.erpRefs;
    log.errorMessage = '';
    log.replayedAt = new Date();
    log.resolvedBy = resolvedActor;
    await log.save();
    return { status: 'COMMITTED', log };
  } catch (err) {
    if (err.code === 'VYAPAR_STOCK_SHORTFALL') {
      log.status = 'QUARANTINED_STOCK';
      log.stockShortfalls = err.stockShortfalls || [];
      log.errorMessage = err.message;
      await log.save();
      return { status: 'QUARANTINED_STOCK', log };
    }
    throw err;
  }
}

/**
 * Resolves a CONFLICT_MODIFIED sync log via explicit Admin/Manager action ('APPLY_DELTA' or 'DISMISS').
 */
async function resolveConflictLog(logId, action, actorUserId, ipAddress = '') {
  const log = await VyaparSyncLog.findById(logId);
  if (!log) {
    const err = new Error('Vyapar sync log not found');
    err.statusCode = 404;
    throw err;
  }
  if (log.status !== 'CONFLICT_MODIFIED' || !log.pendingPayload) {
    const err = new Error('Sync log is not in CONFLICT_MODIFIED state');
    err.statusCode = 400;
    throw err;
  }

  const resolvedActor = await resolveActorUserId(actorUserId);
  const normalizedAction = String(action || '').toUpperCase();

  if (normalizedAction === 'DISMISS') {
    log.status = 'COMMITTED';
    log.pendingPayload = undefined;
    log.pendingPayloadHash = '';
    log.conflictDiff = undefined;
    log.resolvedAt = new Date();
    log.resolvedBy = resolvedActor;
    await log.save();
    await AuditLog.create({
      action: 'VYAPAR_CONFLICT_DISMISSED',
      performedBy: resolvedActor,
      targetId: String(log._id),
      details: { syncKey: log.syncKey, invoiceNo: log.invoiceNo },
      ipAddress,
    });
    return { status: 'DISMISSED', log };
  }

  if (normalizedAction !== 'APPLY_DELTA') {
    const err = new Error("Conflict action must be 'APPLY_DELTA' or 'DISMISS'");
    err.statusCode = 400;
    throw err;
  }

  const oldVoucher = log.normalizedVoucher;
  const newVoucher = log.pendingPayload;
  const ctx = await buildBatchResolutionContext(log.distributorId, [oldVoucher, newVoucher], resolvedActor);
  const oldResolved = validateVoucherMappings(oldVoucher, ctx);
  const newResolved = validateVoucherMappings(newVoucher, ctx);
  await ctx.flushAutoMappings();

  if (newResolved.missingMappings.length > 0) {
    const err = new Error('Cannot apply delta: modified invoice contains unmapped SKUs or Parties');
    err.statusCode = 400;
    err.missingMappings = newResolved.missingMappings;
    throw err;
  }

  await runInTransaction(async (session, { registerCompensation }) => {
    // 1. Compute SKU quantity delta
    const oldQtyByProd = new Map();
    for (const ri of oldResolved.resolvedItems) {
      const id = String(ri.product._id);
      oldQtyByProd.set(id, (oldQtyByProd.get(id) || 0) + ri.quantity);
    }
    const newQtyByProd = new Map();
    for (const ri of newResolved.resolvedItems) {
      const id = String(ri.product._id);
      newQtyByProd.set(id, (newQtyByProd.get(id) || 0) + ri.quantity);
    }

    const allProdIds = new Set([...oldQtyByProd.keys(), ...newQtyByProd.keys()]);
    const txDocs = [];

    for (const prodId of allProdIds) {
      const qtyDelta = (newQtyByProd.get(prodId) || 0) - (oldQtyByProd.get(prodId) || 0);
      if (qtyDelta === 0) continue;

      // For SALES: +qtyDelta means MORE sold -> stock changes by -qtyDelta
      // For PURCHASE / SALES_RETURN: +qtyDelta means MORE inwarded -> stock changes by +qtyDelta
      const stockDelta = log.voucherType === 'SALES' ? -qtyDelta : qtyDelta;
      const filter = stockDelta < 0
        ? { _id: prodId, 'inventory.stockCount': { $gte: Math.abs(stockDelta) } }
        : { _id: prodId };

      const updated = await Product.findOneAndUpdate(
        filter,
        { $inc: { 'inventory.stockCount': stockDelta } },
        withSession(session, { new: true })
      );
      if (!updated) {
        const err = new Error(`Insufficient stock to apply conflict delta for product ${prodId}`);
        err.statusCode = 400;
        throw err;
      }
      registerCompensation(async () => {
        await Product.findByIdAndUpdate(prodId, { $inc: { 'inventory.stockCount': -stockDelta } });
      });

      txDocs.push({
        productId: prodId,
        user: resolvedActor,
        type: 'ADJUSTMENT',
        quantity: stockDelta,
        reason: `Vyapar Conflict Delta ${log.invoiceNo}`,
        referenceId: log.syncKey,
      });
    }

    if (txDocs.length > 0) {
      await InventoryTransaction.insertMany(txDocs, withSession(session));
    }

    // 2. Update Order / PurchaseOrder / Collection & Retailer balance delta
    const oldUnpaid = round2((oldVoucher.netPayable || 0) - (oldVoucher.paidAmount || 0));
    const newUnpaid = round2((newVoucher.netPayable || 0) - (newVoucher.paidAmount || 0));
    const unpaidDelta = round2(newUnpaid - oldUnpaid);

    if (log.voucherType === 'SALES' && log.erpRefs?.orderId) {
      await Order.findByIdAndUpdate(
        log.erpRefs.orderId,
        {
          $set: {
            items: newResolved.resolvedItems.map((ri) => ({
              product: ri.product._id,
              quantity: ri.quantity,
              wholesalePriceAtTime: ri.rate,
              subTotal: ri.amount,
              locationSnap: ri.product.inventory?.physicalPath || 'Vyapar Counter',
            })),
            totalOrderValue: round2(newVoucher.grossAmount || newVoucher.netPayable),
            discountApplied: round2(newVoucher.discountAmount || 0),
            roundOffAmount: round2(newVoucher.roundOffAmount || 0),
            netPayable: round2(newVoucher.netPayable),
            paymentTerms: newUnpaid === 0 ? 'Ready Cash' : 'Credit',
          },
        },
        withSession(session)
      );
      if (newResolved.retailer && unpaidDelta !== 0) {
        await Retailer.findByIdAndUpdate(
          newResolved.retailer._id,
          { $inc: { outstandingBalance: unpaidDelta } },
          withSession(session)
        );
        registerCompensation(async () => {
          await Retailer.findByIdAndUpdate(newResolved.retailer._id, {
            $inc: { outstandingBalance: -unpaidDelta },
          });
        });
      }
      if (log.erpRefs.collectionId && round2(newVoucher.paidAmount) !== round2(oldVoucher.paidAmount)) {
        await Collection.findByIdAndUpdate(
          log.erpRefs.collectionId,
          { $set: { amountCollected: round2(newVoucher.paidAmount) } },
          withSession(session)
        );
      }
    } else if (log.voucherType === 'PURCHASE' && log.erpRefs?.purchaseOrderId) {
      await PurchaseOrder.findByIdAndUpdate(
        log.erpRefs.purchaseOrderId,
        {
          $set: {
            items: newResolved.resolvedItems.map((ri) => ({
              product: ri.product._id,
              orderedQty: ri.quantity,
              receivedQty: ri.quantity,
              unitCost: ri.rate,
              totalCost: ri.amount,
            })),
            totalAmount: round2(newVoucher.netPayable),
            roundOffAmount: round2(newVoucher.roundOffAmount || 0),
          },
        },
        withSession(session)
      );
    } else if (log.voucherType === 'RECEIPT' && log.erpRefs?.collectionId) {
      const amtDelta = round2((newVoucher.paidAmount || newVoucher.netPayable) - (oldVoucher.paidAmount || oldVoucher.netPayable));
      await Collection.findByIdAndUpdate(
        log.erpRefs.collectionId,
        { $set: { amountCollected: round2(newVoucher.paidAmount || newVoucher.netPayable) } },
        withSession(session)
      );
      if (newResolved.retailer && amtDelta !== 0) {
        await Retailer.findByIdAndUpdate(
          newResolved.retailer._id,
          { $inc: { outstandingBalance: -amtDelta } },
          withSession(session)
        );
      }
    }

    await AuditLog.create(
      [
        {
          action: 'VYAPAR_CONFLICT_DELTA_APPLIED',
          performedBy: resolvedActor,
          targetId: String(log._id),
          details: {
            syncKey: log.syncKey,
            invoiceNo: log.invoiceNo,
            diff: log.conflictDiff,
          },
          ipAddress,
        },
      ],
      withSession(session)
    );
  });

  log.normalizedVoucher = newVoucher;
  log.payloadHash = log.pendingPayloadHash;
  log.roundOffAmount = round2(newVoucher.roundOffAmount);
  log.totalAmount = round2(newVoucher.netPayable);
  log.status = 'COMMITTED';
  log.pendingPayload = undefined;
  log.pendingPayloadHash = '';
  log.conflictDiff = undefined;
  log.resolvedAt = new Date();
  log.resolvedBy = resolvedActor;
  await log.save();

  return { status: 'APPLIED', log };
}

module.exports = {
  computeSyncKey,
  computePayloadHash,
  buildConflictDiff,
  parseSyncPayload,
  ingestVyaparBatch,
  replayQuarantinedLog,
  resolveConflictLog,
};
