const Supplier = require('../models/Supplier');

exports.createSupplier = async (req, res) => {
  try {
    const { name, contactPerson, email, phone, address, gstNumber, paymentTerms } = req.body || {};
    const supplier = await Supplier.create({
      name,
      contactPerson,
      email,
      phone,
      address,
      gstNumber,
      paymentTerms,
    });
    res.status(201).json({ success: true, supplier });
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
};

exports.getSuppliers = async (req, res) => {
  try {
    const suppliers = await Supplier.find().sort({ name: 1 }).lean();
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