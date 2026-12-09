const Supplier = require('../models/Supplier');
const { getPaginationParams } = require('../utils/sanitizeQuery');

function parseCreditPeriodDays(creditPeriodDays, paymentTerms) {
  if (Number.isFinite(Number(creditPeriodDays)) && Number(creditPeriodDays) >= 0) {
    return Math.floor(Number(creditPeriodDays));
  }
  if (typeof paymentTerms === 'number' && Number.isFinite(paymentTerms) && paymentTerms >= 0) {
    return Math.floor(paymentTerms);
  }
  if (typeof paymentTerms === 'string') {
    const match = paymentTerms.match(/(\d+)/);
    if (match) return Number(match[1]);
  }
  return 30;
}

exports.createSupplier = async (req, res) => {
  try {
    const {
      name,
      contactPerson,
      email,
      phone,
      address,
      gstNumber,
      creditPeriodDays,
      paymentTerms,
    } = req.body || {};
    const supplier = await Supplier.create({
      name,
      contactPerson,
      email,
      phone,
      address,
      gstNumber,
      creditPeriodDays: parseCreditPeriodDays(creditPeriodDays, paymentTerms),
    });
    res.status(201).json({ success: true, supplier });
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
};

exports.getSuppliers = async (req, res) => {
  try {
    const { limit, skip } = getPaginationParams(req, 100, 200);
    const suppliers = await Supplier.find()
      .sort({ name: 1 })
      .skip(skip)
      .limit(limit)
      .lean();
    res.json(suppliers);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.getSupplierById = async (req, res) => {
  try {
    const supplier = await Supplier.findById(req.params.id).lean();
    if (!supplier) return res.status(404).json({ message: 'Supplier not found' });
    res.json(supplier);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};