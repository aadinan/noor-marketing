import React, { useState, useEffect, useCallback } from 'react';
import {
  Tags,
  Plus,
  Trash2,
  Edit2,
  CheckCircle2,
  XCircle,
  Search,
  RefreshCw,
} from 'lucide-react';
import { toast } from 'react-toastify';
import api from '../api/axios';
import AppLayout from '../components/layout/AppLayout';
import ConfirmDialog from '../components/ConfirmDialog';
import { RATE_SHEET_TIERS, getTierBadgeClass } from '../utils/pricingHelper';

const EMPTY_FORM = {
  name: '',
  code: '',
  tier: 'Wholesaler',
  retailerId: '',
  validFrom: new Date().toISOString().slice(0, 10),
  validTo: '',
  isActive: true,
  items: [{ product: '', customPrice: '', minQty: 1 }],
};

export default function RateSheetManager() {
  const [sheets, setSheets] = useState([]);
  const [products, setProducts] = useState([]);
  const [retailers, setRetailers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [tierFilter, setTierFilter] = useState('');
  const [search, setSearch] = useState('');

  const [editingId, setEditingId] = useState(null);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [confirmTarget, setConfirmTarget] = useState(null);

  const loadSheets = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ limit: '100' });
      if (tierFilter) params.set('tier', tierFilter);
      if (search.trim()) params.set('search', search.trim());
      const res = await api.get(`/rate-sheets?${params.toString()}`);
      setSheets(Array.isArray(res.data?.data) ? res.data.data : []);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to load rate sheets');
    } finally {
      setLoading(false);
    }
  }, [tierFilter, search]);

  useEffect(() => {
    loadSheets();
  }, [loadSheets]);

  useEffect(() => {
    let active = true;
    Promise.all([api.get('/products?limit=200'), api.get('/retailers?limit=200')])
      .then(([pRes, rRes]) => {
        if (!active) return;
        setProducts(pRes.data?.products || pRes.data?.data || (Array.isArray(pRes.data) ? pRes.data : []));
        setRetailers(rRes.data?.data || (Array.isArray(rRes.data) ? rRes.data : []));
      })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  const openCreate = () => {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setShowForm(true);
  };

  const openEdit = (sheet) => {
    setEditingId(sheet._id);
    setForm({
      name: sheet.name || '',
      code: sheet.code || '',
      tier: sheet.tier || 'Retailer',
      retailerId: sheet.retailerId?._id || sheet.retailerId || '',
      validFrom: sheet.validFrom ? new Date(sheet.validFrom).toISOString().slice(0, 10) : '',
      validTo: sheet.validTo ? new Date(sheet.validTo).toISOString().slice(0, 10) : '',
      isActive: sheet.isActive !== false,
      items: (sheet.items || []).length > 0
        ? sheet.items.map((it) => ({
            product: it.product?._id || it.product || '',
            customPrice: it.customPrice ?? '',
            minQty: it.minQty || 1,
          }))
        : [{ product: '', customPrice: '', minQty: 1 }],
    });
    setShowForm(true);
  };

  const addItemRow = () => {
    setForm((prev) => ({
      ...prev,
      items: [...prev.items, { product: '', customPrice: '', minQty: 1 }],
    }));
  };

  const updateItemRow = (index, field, value) => {
    setForm((prev) => ({
      ...prev,
      items: prev.items.map((row, idx) => (idx === index ? { ...row, [field]: value } : row)),
    }));
  };

  const removeItemRow = (index) => {
    setForm((prev) => ({
      ...prev,
      items: prev.items.filter((_, idx) => idx !== index),
    }));
  };

  const handleSave = async (e) => {
    e.preventDefault();
    if (!form.name.trim()) {
      toast.warning('Rate sheet name is required');
      return;
    }
    const cleanItems = form.items
      .filter((it) => it.product && it.customPrice !== '' && Number(it.customPrice) >= 0)
      .map((it) => ({
        product: it.product,
        customPrice: Number(it.customPrice),
        minQty: Math.max(1, Number(it.minQty || 1)),
      }));

    if (cleanItems.length === 0) {
      toast.warning('Add at least one SKU price entry');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        name: form.name.trim(),
        code: form.code.trim() || undefined,
        tier: form.tier,
        retailerId: form.tier === 'Custom' && form.retailerId ? form.retailerId : null,
        validFrom: form.validFrom || undefined,
        validTo: form.validTo || null,
        isActive: form.isActive,
        items: cleanItems,
      };
      if (editingId) {
        await api.put(`/rate-sheets/${editingId}`, payload);
        toast.success('Rate sheet updated');
      } else {
        await api.post('/rate-sheets', payload);
        toast.success('Rate sheet created');
      }
      setShowForm(false);
      await loadSheets();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to save rate sheet');
    } finally {
      setSaving(false);
    }
  };

  const handleDeactivate = async () => {
    if (!confirmTarget) return;
    const target = confirmTarget;
    setConfirmTarget(null);
    try {
      await api.delete(`/rate-sheets/${target._id}`);
      toast.success(`Deactivated rate sheet '${target.name}'`);
      await loadSheets();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to deactivate rate sheet');
    }
  };

  return (
    <AppLayout title="Multi-Tier Rate Sheets" breadcrumb={['Rate Sheets']}>
      <div className="max-w-7xl mx-auto space-y-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
              <Tags className="text-indigo-600" size={24} />
              Dynamic Rate Sheets &amp; Tier Pricing
            </h1>
            <p className="text-sm text-slate-500 mt-1">
              Configure tier-based (Super Stockist, Distributor, Wholesaler, Retailer) and customer-specific special price lists with quantity slabs.
            </p>
          </div>
          <div className="flex gap-2">
            <button
              onClick={loadSheets}
              className="inline-flex items-center gap-1.5 px-3 py-2 bg-white border border-slate-200 rounded-lg text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
              Refresh
            </button>
            <button
              onClick={openCreate}
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-indigo-600 text-white rounded-lg text-sm font-semibold hover:bg-indigo-700"
            >
              <Plus size={16} />
              New Rate Sheet
            </button>
          </div>
        </div>

        {/* Editor Form */}
        {showForm && (
          <form onSubmit={handleSave} className="bg-white rounded-xl border border-indigo-200 p-6 shadow-sm space-y-5">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-slate-900">
                {editingId ? 'Edit Rate Sheet' : 'Create New Rate Sheet'}
              </h2>
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="text-xs font-semibold text-slate-500 hover:text-slate-800"
              >
                Cancel
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Sheet Name *</label>
                <input
                  type="text"
                  required
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="e.g. Q2 Wholesaler Wipro Rates"
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Code (Optional)</label>
                <input
                  type="text"
                  value={form.code}
                  onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })}
                  placeholder="RS-WHOLESALE-Q2"
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Target Tier</label>
                <select
                  value={form.tier}
                  onChange={(e) => setForm({ ...form, tier: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"
                >
                  {RATE_SHEET_TIERS.map((t) => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {form.tier === 'Custom' && (
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Specific Retailer</label>
                  <select
                    value={form.retailerId}
                    onChange={(e) => setForm({ ...form, retailerId: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"
                  >
                    <option value="">-- Select Shop --</option>
                    {retailers.map((r) => (
                      <option key={r._id} value={r._id}>
                        {r.shopName} ({r.pricingTier || 'Retailer'})
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Valid From</label>
                <input
                  type="date"
                  value={form.validFrom}
                  onChange={(e) => setForm({ ...form, validFrom: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Valid To (Optional)</label>
                <input
                  type="date"
                  value={form.validTo}
                  onChange={(e) => setForm({ ...form, validTo: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
                />
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold text-slate-700 uppercase">SKU Price Slabs</label>
                <button
                  type="button"
                  onClick={addItemRow}
                  className="text-xs font-semibold text-indigo-600 hover:underline flex items-center gap-1"
                >
                  <Plus size={13} /> Add SKU Slab
                </button>
              </div>
              {form.items.map((row, idx) => (
                <div key={idx} className="grid grid-cols-1 md:grid-cols-12 gap-2 items-center bg-slate-50 p-2.5 rounded-lg border border-slate-200">
                  <div className="md:col-span-6">
                    <select
                      value={row.product}
                      onChange={(e) => updateItemRow(idx, 'product', e.target.value)}
                      className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs bg-white"
                    >
                      <option value="">-- Select Product --</option>
                      {products.map((p) => (
                        <option key={p._id} value={p._id}>
                          {p.sku} — {p.name} (Base ₹{p.basePrice})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="md:col-span-3">
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={row.customPrice}
                      onChange={(e) => updateItemRow(idx, 'customPrice', e.target.value)}
                      placeholder="Custom ₹ Price"
                      className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <input
                      type="number"
                      min="1"
                      value={row.minQty}
                      onChange={(e) => updateItemRow(idx, 'minQty', e.target.value)}
                      placeholder="Min Qty"
                      className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs"
                    />
                  </div>
                  <div className="md:col-span-1 text-right">
                    {form.items.length > 1 && (
                      <button
                        type="button"
                        onClick={() => removeItemRow(idx)}
                        className="p-1 text-rose-600 hover:bg-rose-50 rounded"
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="px-4 py-2 border border-slate-200 rounded-lg text-sm font-medium text-slate-600"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2 bg-indigo-600 text-white rounded-lg text-sm font-semibold hover:bg-indigo-700 disabled:opacity-50"
              >
                {saving ? 'Saving...' : editingId ? 'Update Rate Sheet' : 'Create Rate Sheet'}
              </button>
            </div>
          </form>
        )}

        {/* Filters & Table */}
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="p-4 border-b border-slate-100 flex flex-wrap gap-3 items-center justify-between">
            <div className="flex items-center gap-2">
              <select
                value={tierFilter}
                onChange={(e) => setTierFilter(e.target.value)}
                className="px-3 py-1.5 border border-slate-200 rounded-lg text-xs bg-white"
              >
                <option value="">All Tiers</option>
                {RATE_SHEET_TIERS.map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
              <div className="relative">
                <Search size={14} className="absolute left-2.5 top-2 text-slate-400" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search rate sheet..."
                  className="pl-8 pr-3 py-1.5 border border-slate-200 rounded-lg text-xs"
                />
              </div>
            </div>
            <span className="text-xs text-slate-500">{sheets.length} rate sheet(s)</span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs text-slate-500 uppercase">
                <tr>
                  <th className="px-4 py-3">Name / Code</th>
                  <th className="px-4 py-3">Tier / Customer</th>
                  <th className="px-4 py-3">Validity</th>
                  <th className="px-4 py-3">SKU Slabs</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {sheets.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-slate-400">
                      No rate sheets configured yet. Orders fall back to Product basePrice until a tier or custom sheet is added.
                    </td>
                  </tr>
                ) : (
                  sheets.map((sheet) => (
                    <tr key={sheet._id} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-900">{sheet.name}</div>
                        {sheet.code && <div className="text-xs font-mono text-slate-400">{sheet.code}</div>}
                      </td>
                      <td className="px-4 py-3">
                        <span className={`px-2 py-0.5 text-xs font-semibold rounded-full border ${getTierBadgeClass(sheet.tier)}`}>
                          {sheet.tier}
                        </span>
                        {sheet.retailerId?.shopName && (
                          <div className="text-xs text-slate-500 mt-1">{sheet.retailerId.shopName}</div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600">
                        {sheet.validFrom ? new Date(sheet.validFrom).toLocaleDateString() : 'Now'} &rarr;{' '}
                        {sheet.validTo ? new Date(sheet.validTo).toLocaleDateString() : 'Open'}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-700">
                        {(sheet.items || []).length} SKU rule(s)
                      </td>
                      <td className="px-4 py-3">
                        {sheet.isActive ? (
                          <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                            <CheckCircle2 size={14} /> Active
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-400">
                            <XCircle size={14} /> Inactive
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right space-x-1">
                        <button
                          onClick={() => openEdit(sheet)}
                          className="p-1.5 text-indigo-600 hover:bg-indigo-50 rounded-lg"
                          title="Edit rate sheet"
                        >
                          <Edit2 size={15} />
                        </button>
                        {sheet.isActive && (
                          <button
                            onClick={() => setConfirmTarget(sheet)}
                            className="p-1.5 text-rose-600 hover:bg-rose-50 rounded-lg"
                            title="Deactivate rate sheet"
                          >
                            <Trash2 size={15} />
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <ConfirmDialog
        isOpen={Boolean(confirmTarget)}
        title="Deactivate Rate Sheet?"
        message={confirmTarget ? `Soft-deactivate "${confirmTarget.name}"? Existing orders keep their locked prices, and future orders will stop using this sheet.` : ''}
        confirmLabel="Deactivate"
        variant="danger"
        onConfirm={handleDeactivate}
        onCancel={() => setConfirmTarget(null)}
      />
    </AppLayout>
  );
}
