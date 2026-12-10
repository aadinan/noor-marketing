const {
  getSafeStringParam,
  getSafeNumberParam,
} = require('../utils/sanitizeQuery');
const {
  generateGstr1Report,
  formatGstr1Csv,
  generateGstr3bReport,
  formatGstr3bCsv,
  generateEwayBillExport,
} = require('../services/gstExportService');

function isTruthyParam(val) {
  return ['true', '1', 'yes'].includes(String(val || '').trim().toLowerCase());
}

// @desc    Export GSTR-1 (B2B, B2CS, CDNR, HSN) in JSON or CSV
// @route   GET /api/gst/gstr1?month=YYYY-MM&format=json|csv
// @access  Private (Admin, Boss, Manager)
exports.getGstr1Export = async (req, res) => {
  try {
    const month = getSafeStringParam(req, 'month');
    const from = getSafeStringParam(req, 'from');
    const to = getSafeStringParam(req, 'to');
    const format = (getSafeStringParam(req, 'format') || 'json').toLowerCase();
    const download = isTruthyParam(getSafeStringParam(req, 'download'));

    const { range, payload } = await generateGstr1Report({ month, from, to });

    if (format === 'csv') {
      const csv = formatGstr1Csv(payload);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="GSTR1_${range.label}.csv"`);
      return res.send(csv);
    }

    if (download) {
      res.setHeader('Content-Disposition', `attachment; filename="GSTR1_${range.label}.json"`);
    }
    return res.json({
      success: true,
      period: range,
      data: payload,
    });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// @desc    Export GSTR-3B Monthly Summary (Outward, ITC, Net Tax Payable) in JSON or CSV
// @route   GET /api/gst/gstr3b?month=YYYY-MM&format=json|csv
// @access  Private (Admin, Boss, Manager)
exports.getGstr3bExport = async (req, res) => {
  try {
    const month = getSafeStringParam(req, 'month');
    const from = getSafeStringParam(req, 'from');
    const to = getSafeStringParam(req, 'to');
    const format = (getSafeStringParam(req, 'format') || 'json').toLowerCase();
    const download = isTruthyParam(getSafeStringParam(req, 'download'));

    const { range, payload } = await generateGstr3bReport({ month, from, to });

    if (format === 'csv') {
      const csv = formatGstr3bCsv(payload);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="GSTR3B_${range.label}.csv"`);
      return res.send(csv);
    }

    if (download) {
      res.setHeader('Content-Disposition', `attachment; filename="GSTR3B_${range.label}.json"`);
    }
    return res.json({
      success: true,
      period: range,
      data: payload,
    });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// @desc    Export NIC-compliant E-Way Bill JSON (defaults to >= ₹50,000, optional includeBelowThreshold & transport metadata)
// @route   GET /api/gst/eway-bill?orderId=&month=&from=&to=&includeBelowThreshold=false&transporterName=&transporterId=&vehicleNumber=&distanceKm=
// @access  Private (Admin, Boss, Manager)
exports.getEwayBillExport = async (req, res) => {
  try {
    const orderId = getSafeStringParam(req, 'orderId');
    const month = getSafeStringParam(req, 'month');
    const from = getSafeStringParam(req, 'from');
    const to = getSafeStringParam(req, 'to');
    const includeBelowThreshold = isTruthyParam(getSafeStringParam(req, 'includeBelowThreshold'));
    const download = isTruthyParam(getSafeStringParam(req, 'download'));

    const transporterName = getSafeStringParam(req, 'transporterName');
    const transporterId = getSafeStringParam(req, 'transporterId');
    const vehicleNumber = getSafeStringParam(req, 'vehicleNumber');
    const distanceKm = getSafeNumberParam(req, 'distanceKm', null, { min: 0, max: 10000 });

    const { range, payload } = await generateEwayBillExport({
      orderId: orderId || null,
      month,
      from,
      to,
      includeBelowThreshold,
      transportOverrides: {
        transporterName,
        transporterId,
        vehicleNumber,
        distanceKm: distanceKm !== null ? distanceKm : undefined,
      },
    });

    if (download) {
      const suffix = orderId ? orderId.slice(-6) : (range?.label || 'export');
      res.setHeader('Content-Disposition', `attachment; filename="EWayBill_${suffix}.json"`);
    }

    return res.json({
      success: true,
      period: range,
      data: payload,
    });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};
