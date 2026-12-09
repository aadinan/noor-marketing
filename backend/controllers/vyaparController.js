const crypto = require('crypto');
const VyaparMapping = require('../models/VyaparMapping');
const VyaparSyncLog = require('../models/VyaparSyncLog');
const VyaparConnectorKey = require('../models/VyaparConnectorKey');
const Product = require('../models/Product');
const Retailer = require('../models/Retailer');
const Supplier = require('../models/Supplier');
const Order = require('../models/Order');
const AuditLog = require('../models/AuditLog');
const {
  getSafeStringParam,
  getPaginationParams,
  escapeRegex,
} = require('../utils/sanitizeQuery');
const { normalizeKey } = require('../services/vyapar/xmlParser');
const { buildXlsxBuffer, buildCsvString } = require('../services/vyapar/spreadsheetParser');
const {
  ingestVyaparBatch,
  replayQuarantinedLog,
  resolveConflictLog,
} = require('../services/vyapar/vyaparIngestionService');
const { hashConnectorKey } = require('../middleware/vyaparAuthMiddleware');

// POST /api/connectors/vyapar/sync
exports.syncVyaparData = async (req, res, next) => {
  try {
    const body = req.body || {};
    // When using a connector key, distributorId is strictly locked to the key's distributorId
    const distributorId = req.connector
      ? req.connector.distributorId
      : normalizeKey(body.distributorId || 'DEFAULT');

    const format = body.format ? String(body.format).trim().toLowerCase() : '';
    const fileName = body.fileName ? String(body.fileName).trim() : '';
    const rawText = typeof body.rawText === 'string' ? body.rawText : '';
    const fileContentBase64 = typeof body.fileContentBase64 === 'string' ? body.fileContentBase64 : '';
    const vouchers = Array.isArray(body.vouchers) ? body.vouchers : undefined;

    if (!rawText && !fileContentBase64 && !vouchers) {
      return res.status(400).json({
        success: false,
        message: 'Provide rawText, fileContentBase64, or vouchers array in request body.',
      });
    }

    const summary = await ingestVyaparBatch({
      distributorId,
      format,
      fileName,
      rawText,
      fileContentBase64,
      vouchers,
      actorUserId: req.user?._id || req.connector?.createdBy,
      connectorKeyId: req.connector?._id || null,
      ipAddress: req.ip || '',
    });

    return res.status(200).json({
      success: true,
      data: summary,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    return next(err);
  }
};

// POST /api/connectors/vyapar/heartbeat
exports.recordHeartbeat = async (req, res, next) => {
  try {
    const body = req.body || {};
    const meta = {
      hostname: String(body.hostname || '').slice(0, 120),
      version: String(body.version || '1.0.0').slice(0, 40),
      outboxCount: Number(body.outboxCount) || 0,
      queueSize: Number(body.queueSize) || 0,
    };

    if (req.connector?._id) {
      await VyaparConnectorKey.updateOne(
        { _id: req.connector._id },
        {
          $set: {
            lastHeartbeatAt: new Date(),
            lastAgentMeta: meta,
          },
        }
      );
    }

    return res.json({
      success: true,
      serverTime: new Date().toISOString(),
      distributorId: req.connector?.distributorId || 'DEFAULT',
    });
  } catch (err) {
    return next(err);
  }
};

// GET /api/connectors/vyapar/inbox-template?template=products|pending-orders|price-list&format=xlsx|csv
exports.downloadInboxTemplate = async (req, res, next) => {
  try {
    const template = getSafeStringParam(req, 'template') || 'products';
    const format = (getSafeStringParam(req, 'format') || 'xlsx').toLowerCase();

    if (!['xlsx', 'csv'].includes(format)) {
      return res.status(400).json({ success: false, message: "Format must be 'xlsx' or 'csv'" });
    }

    let sheetName = 'Vyapar_Import';
    let headers = [];
    let rows = [];

    if (template === 'products' || template === 'price-list') {
      const products = await Product.find({ isActive: true })
        .select('sku productCode name brand category hsnCode barcode basePrice mrp inventory.stockCount')
        .sort({ name: 1 })
        .limit(500)
        .lean();

      sheetName = template === 'price-list' ? 'ERP_Price_List' : 'ERP_Items_Master';
      headers = [
        'Item Name',
        'Item Code',
        'HSN Code',
        'Barcode',
        'Category',
        'Brand',
        'Sale Price',
        'MRP',
        'Opening Stock',
      ];
      rows = products.map((p) => [
        p.name,
        p.sku,
        p.hsnCode || '',
        p.barcode || '',
        p.category || '',
        p.brand || '',
        Number(p.basePrice || 0),
        Number(p.mrp || 0),
        Number(p.inventory?.stockCount || 0),
      ]);
    } else if (template === 'pending-orders') {
      const orders = await Order.find({ status: { $in: ['Processing', 'Packed'] } })
        .populate('retailer', 'shopName gstNumber phoneNumber')
        .populate('items.product', 'sku name hsnCode')
        .sort({ createdAt: -1 })
        .limit(200)
        .lean();

      sheetName = 'ERP_Pending_Orders';
      headers = [
        'ERP Order ID',
        'Date',
        'Party Name',
        'Party GSTIN',
        'Item Name',
        'Item Code',
        'HSN Code',
        'Quantity',
        'Rate',
        'Line Total',
        'Round Off',
        'Order Net Payable',
        'Payment Terms',
      ];
      for (const ord of orders) {
        const dateStr = ord.createdAt ? new Date(ord.createdAt).toISOString().slice(0, 10) : '';
        for (const item of (ord.items || [])) {
          rows.push([
            String(ord._id),
            dateStr,
            ord.retailer?.shopName || '',
            ord.retailer?.gstNumber || '',
            item.product?.name || '',
            item.product?.sku || '',
            item.product?.hsnCode || '',
            Number(item.quantity || 0),
            Number(item.wholesalePriceAtTime || 0),
            Number(item.subTotal || 0),
            Number(ord.roundOffAmount || 0),
            Number(ord.netPayable || 0),
            ord.paymentTerms || 'Credit',
          ]);
        }
      }
    } else {
      return res.status(400).json({
        success: false,
        message: "Template must be 'products', 'price-list', or 'pending-orders'",
      });
    }

    const fileBase = `vyapar_inbox_${template}_${new Date().toISOString().slice(0, 10)}`;
    if (format === 'csv') {
      const csv = buildCsvString(headers, rows);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${fileBase}.csv"`);
      return res.send(csv);
    }

    const xlsxBuf = buildXlsxBuffer(sheetName, headers, rows);
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader('Content-Disposition', `attachment; filename="${fileBase}.xlsx"`);
    return res.send(xlsxBuf);
  } catch (err) {
    return next(err);
  }
};

// GET /api/connectors/vyapar/logs
exports.listSyncLogs = async (req, res, next) => {
  try {
    const { page, limit, skip } = getPaginationParams(req, 50, 200);
    const status = getSafeStringParam(req, 'status');
    const voucherType = getSafeStringParam(req, 'voucherType');
    const distributorId = getSafeStringParam(req, 'distributorId');
    const batchId = getSafeStringParam(req, 'batchId');
    const search = getSafeStringParam(req, 'search');

    const filter = {};
    if (status) filter.status = status;
    if (voucherType) filter.voucherType = voucherType;
    if (distributorId) filter.distributorId = normalizeKey(distributorId);
    if (batchId) filter.batchId = batchId;
    if (search) {
      const rx = new RegExp(escapeRegex(search), 'i');
      filter.$or = [{ invoiceNo: rx }, { sourceFileName: rx }, { batchId: rx }];
    }

    const [items, total, statusCounts] = await Promise.all([
      VyaparSyncLog.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      VyaparSyncLog.countDocuments(filter),
      VyaparSyncLog.aggregate([
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]),
    ]);

    const counts = {};
    for (const row of statusCounts) {
      counts[row._id] = row.count;
    }

    return res.json({
      success: true,
      data: items,
      counts,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
    });
  } catch (err) {
    return next(err);
  }
};

// POST /api/connectors/vyapar/logs/:id/replay
exports.replayLog = async (req, res, next) => {
  try {
    const result = await replayQuarantinedLog(req.params.id, req.user._id, req.ip || '');
    return res.json({ success: true, data: result });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    return next(err);
  }
};

// POST /api/connectors/vyapar/logs/:id/resolve-conflict
exports.resolveConflict = async (req, res, next) => {
  try {
    const action = req.body?.action;
    const result = await resolveConflictLog(req.params.id, action, req.user._id, req.ip || '');
    return res.json({ success: true, data: result });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({
        success: false,
        message: err.message,
        missingMappings: err.missingMappings,
      });
    }
    return next(err);
  }
};

// GET /api/connectors/vyapar/mappings
exports.listMappings = async (req, res, next) => {
  try {
    const { page, limit, skip } = getPaginationParams(req, 50, 200);
    const entityType = getSafeStringParam(req, 'entityType');
    const distributorId = getSafeStringParam(req, 'distributorId');
    const search = getSafeStringParam(req, 'search');

    const filter = {};
    if (entityType) filter.entityType = entityType.toUpperCase();
    if (distributorId) filter.distributorId = normalizeKey(distributorId);
    if (search) {
      const rx = new RegExp(escapeRegex(search), 'i');
      filter.$or = [
        { vyaparKey: rx },
        { vyaparName: rx },
        { vyaparHsn: rx },
        { vyaparGstin: rx },
      ];
    }

    const [items, total] = await Promise.all([
      VyaparMapping.find(filter)
        .populate('targetId')
        .sort({ updatedAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      VyaparMapping.countDocuments(filter),
    ]);

    return res.json({
      success: true,
      data: items,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
    });
  } catch (err) {
    return next(err);
  }
};

// POST /api/connectors/vyapar/mappings
exports.upsertMapping = async (req, res, next) => {
  try {
    const body = req.body || {};
    const distributorId = normalizeKey(body.distributorId || 'DEFAULT');
    const entityType = String(body.entityType || '').trim().toUpperCase();
    const vyaparKey = normalizeKey(body.vyaparKey);
    const vyaparName = String(body.vyaparName || vyaparKey).trim();
    const targetId = String(body.targetId || '').trim();

    if (!['SKU', 'PARTY', 'SUPPLIER'].includes(entityType) || !vyaparKey || !targetId) {
      return res.status(400).json({
        success: false,
        message: 'entityType (SKU|PARTY|SUPPLIER), vyaparKey, and targetId are required.',
      });
    }

    const targetModelMap = { SKU: 'Product', PARTY: 'Retailer', SUPPLIER: 'Supplier' };
    const targetModel = targetModelMap[entityType];

    // Verify target exists
    const Model = targetModel === 'Product' ? Product : targetModel === 'Retailer' ? Retailer : Supplier;
    const targetDoc = await Model.findById(targetId).select('_id').lean();
    if (!targetDoc) {
      return res.status(404).json({ success: false, message: `${targetModel} not found` });
    }

    const mapping = await VyaparMapping.findOneAndUpdate(
      { distributorId, entityType, vyaparKey },
      {
        $set: {
          vyaparName,
          vyaparHsn: body.vyaparHsn ? normalizeKey(body.vyaparHsn) : '',
          vyaparBarcode: body.vyaparBarcode ? String(body.vyaparBarcode).trim() : '',
          vyaparGstin: body.vyaparGstin ? normalizeKey(body.vyaparGstin) : '',
          targetModel,
          targetId,
          matchMethod: 'MANUAL',
          createdBy: req.user._id,
        },
      },
      { upsert: true, new: true }
    );

    return res.status(200).json({ success: true, data: mapping });
  } catch (err) {
    return next(err);
  }
};

// DELETE /api/connectors/vyapar/mappings/:id
exports.deleteMapping = async (req, res, next) => {
  try {
    const deleted = await VyaparMapping.findByIdAndDelete(req.params.id);
    if (!deleted) {
      return res.status(404).json({ success: false, message: 'Mapping not found' });
    }
    return res.json({ success: true, message: 'Mapping deleted' });
  } catch (err) {
    return next(err);
  }
};

// GET /api/connectors/vyapar/mappings/suggestions?entityType=SKU|PARTY|SUPPLIER&q=...&hsn=...&barcode=...&gstin=...
exports.getMappingSuggestions = async (req, res, next) => {
  try {
    const entityType = (getSafeStringParam(req, 'entityType') || 'SKU').toUpperCase();
    const q = getSafeStringParam(req, 'q');
    const hsn = normalizeKey(getSafeStringParam(req, 'hsn'));
    const barcode = getSafeStringParam(req, 'barcode');
    const gstin = normalizeKey(getSafeStringParam(req, 'gstin'));

    if (entityType === 'SKU') {
      const orClauses = [];
      if (barcode) orClauses.push({ barcode });
      if (hsn) orClauses.push({ hsnCode: hsn });
      if (q) {
        const rx = new RegExp(escapeRegex(q), 'i');
        orClauses.push({ name: rx }, { sku: rx }, { productCode: rx });
      }
      const query = orClauses.length > 0 ? { $or: orClauses } : { isActive: true };
      const candidates = await Product.find(query)
        .select('sku productCode name brand category hsnCode barcode basePrice inventory.stockCount')
        .limit(20)
        .lean();

      const scored = candidates.map((p) => {
        let score = 10;
        const reasons = [];
        if (barcode && p.barcode === barcode) { score += 100; reasons.push('Exact Barcode'); }
        if (hsn && p.hsnCode === hsn) { score += 50; reasons.push('HSN Match'); }
        if (q && normalizeKey(p.sku) === normalizeKey(q)) { score += 80; reasons.push('Exact SKU'); }
        return { ...p, matchScore: score, matchReasons: reasons };
      }).sort((a, b) => b.matchScore - a.matchScore);

      return res.json({ success: true, data: scored });
    }

    if (entityType === 'PARTY') {
      const orClauses = [];
      if (gstin) orClauses.push({ gstNumber: gstin });
      if (q) {
        const rx = new RegExp(escapeRegex(q), 'i');
        orClauses.push({ shopName: rx }, { ownerName: rx }, { phoneNumber: rx });
      }
      const query = orClauses.length > 0 ? { $or: orClauses } : { isActive: true };
      const candidates = await Retailer.find(query)
        .select('shopName ownerName gstNumber phoneNumber address.city outstandingBalance')
        .limit(20)
        .lean();

      const scored = candidates.map((r) => {
        let score = 10;
        const reasons = [];
        if (gstin && normalizeKey(r.gstNumber) === gstin) { score += 100; reasons.push('Exact GSTIN'); }
        return { ...r, matchScore: score, matchReasons: reasons };
      }).sort((a, b) => b.matchScore - a.matchScore);

      return res.json({ success: true, data: scored });
    }

    if (entityType === 'SUPPLIER') {
      const orClauses = [];
      if (gstin) orClauses.push({ gstNumber: gstin });
      if (q) {
        const rx = new RegExp(escapeRegex(q), 'i');
        orClauses.push({ name: rx }, { contactPerson: rx });
      }
      const query = orClauses.length > 0 ? { $or: orClauses } : {};
      const candidates = await Supplier.find(query)
        .select('name contactPerson gstNumber phone')
        .limit(20)
        .lean();
      return res.json({ success: true, data: candidates });
    }

    return res.status(400).json({ success: false, message: 'Invalid entityType' });
  } catch (err) {
    return next(err);
  }
};

// GET /api/connectors/vyapar/keys (Admin / Boss only)
exports.listConnectorKeys = async (req, res, next) => {
  try {
    const keys = await VyaparConnectorKey.find({})
      .select('-keyHash')
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();
    return res.json({ success: true, data: keys });
  } catch (err) {
    return next(err);
  }
};

// POST /api/connectors/vyapar/keys (Admin / Boss only)
exports.createConnectorKey = async (req, res, next) => {
  try {
    const body = req.body || {};
    const label = String(body.label || '').trim();
    const distributorId = normalizeKey(body.distributorId || 'DEFAULT');

    if (!label) {
      return res.status(400).json({ success: false, message: 'Connector key label is required' });
    }

    const rawSecret = `vyk_live_${crypto.randomBytes(24).toString('hex')}`;
    const keyPrefix = rawSecret.slice(0, 15);
    const keyHash = hashConnectorKey(rawSecret);

    const record = await VyaparConnectorKey.create({
      distributorId,
      label,
      keyPrefix,
      keyHash,
      isActive: true,
      createdBy: req.user._id,
    });

    await AuditLog.create({
      action: 'VYAPAR_CONNECTOR_KEY_CREATED',
      performedBy: req.user._id,
      targetId: String(record._id),
      details: { distributorId, label, keyPrefix },
      ipAddress: req.ip || '',
    });

    return res.status(201).json({
      success: true,
      data: {
        _id: record._id,
        distributorId: record.distributorId,
        label: record.label,
        keyPrefix: record.keyPrefix,
        isActive: record.isActive,
        createdAt: record.createdAt,
        // Shown ONCE — never stored in plaintext
        connectorKey: rawSecret,
      },
    });
  } catch (err) {
    return next(err);
  }
};

// DELETE /api/connectors/vyapar/keys/:id (Admin / Boss only - revokes key)
exports.revokeConnectorKey = async (req, res, next) => {
  try {
    const record = await VyaparConnectorKey.findByIdAndUpdate(
      req.params.id,
      {
        $set: {
          isActive: false,
          revokedAt: new Date(),
          revokedBy: req.user._id,
        },
      },
      { new: true }
    ).select('-keyHash');

    if (!record) {
      return res.status(404).json({ success: false, message: 'Connector key not found' });
    }

    await AuditLog.create({
      action: 'VYAPAR_CONNECTOR_KEY_REVOKED',
      performedBy: req.user._id,
      targetId: String(record._id),
      details: { distributorId: record.distributorId, label: record.label },
      ipAddress: req.ip || '',
    });

    return res.json({ success: true, data: record });
  } catch (err) {
    return next(err);
  }
};
