import React, { useState, useEffect, useCallback } from 'react';
import {
  Gift,
  Plus,
  Trash2,
  Edit2,
  RefreshCw,
  AlertTriangle,
  Search,
  CheckCircle2,
  XCircle,
} from 'lucide-react';
import { toast } from 'react-toastify';
import api from '../api/axios';
import AppLayout from '../components/layout/AppLayout';
import ConfirmDialog from '../components/ConfirmDialog';
import {
  PRICING_TIERS,
  SCHEME_TYPES,
  getBudgetUtilization,
} from '../utils/pricingHelper';

const EMPTY_FORM = {
  name: '',
  description: '',
  code: '',
  type: 'SLAB_DISCOUNT',
  discountType: 'PERCENT',
  slabs: [{ minQty: 10, minOrderValue: 0, discountValue: 5 }],
  buyXGetY: { triggerProduct: '', buyQty: 10, freeProduct: '', freeQty: 1, maxFreeQty: '' },
  eligibleTiers: [],
  validFrom: new Date().toISOString().slice(0, 10),
  validTo: '',
  budgetCap: '',
  isMandatory: false,
  isActive: true,
};

export default function TradeSchemeManager() {
  const [schemes, setSchemes] = useState([]);
  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [typeFilter, setTypeFilter] = useState('');
  const [search, setSearch] = useState('');

  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [confirmTarget, setConfirmTarget] = useState(null);

  const loadSchemes = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ limit: '100' });
      if (typeFilter) params.set('type', typeFilter);
      if (search.trim()) params.set('search', search.trim());
      const res = await api.get(`/schemes?${params.toString()}`);
      setSchemes(Array.isArray(res.data?.data) ? res.data.data : []);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to load trade schemes');
    } finally {
      setLoading(false);
    }
  }, [typeFilter, search]);

  useEffect(() => {
    loadSchemes();
  }, [loadSchemes]);

  useEffect(() => {
    let active = true;
    api.get('/products?limit=200')
      .then((res) => {
        if (!active) return;
        setProducts(res.data?.products || res.data?.data || (Array.isArray(res.data) ? res.data : []));
      })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  const openCreate = () => {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setShowForm(true);
  };

  const openEdit = (scheme) => {
    setEditingId(scheme._id);
    setForm({
      name: scheme.name || '',
      description: scheme.description || '',
      code: scheme.code || '',
      type: scheme.type || 'SLAB_DISCOUNT',
      discountType: scheme.discountType || 'PERCENT',
      slabs: (scheme.slabs || []).length > 0
        ? scheme.slabs.map((s) => ({
            minQty: s.minQty ?? 0,
            minOrderValue: s.minOrderValue ?? 0,
            discountValue: s.discountValue ?? 0,
          }))
        : [{ minQty: 10, minOrderValue: 0, discountValue: 5 }],
      buyXGetY: {
        triggerProduct: scheme.buyXGetY?.triggerProduct?._id || scheme.buyXGetY?.triggerProduct || '',
        buyQty: scheme.buyXGetY?.buyQty || 10,
        freeProduct: scheme.buyXGetY?.freeProduct?._id || scheme.buyXGetY?.freeProduct || '',
        freeQty: scheme.buyXGetY?.freeQty || 1,
        maxFreeQty: scheme.buyXGetY?.maxFreeQty ?? '',
      },
      eligibleTiers: Array.isArray(scheme.eligibleTiers) ? scheme.eligibleTiers : [],
      validFrom: scheme.validFrom ? new Date(scheme.validFrom).toISOString().slice(0, 10) : '',
      validTo: scheme.validTo ? new Date(scheme.validTo).toISOString().slice(0, 10) : '',
      budgetCap: scheme.budgetCap ?? '',
      isMandatory: Boolean(scheme.isMandatory),
      isActive: scheme.isActive !== false,
    });
    setShowForm(true);
  };

  const toggleTier = (tier) => {
    setForm((prev) => ({
      ...prev,
      eligibleTiers: prev.eligibleTiers.includes(tier)
        ? prev.eligibleTiers.filter((t) => t !== tier)
        : [...prev.eligibleTiers, tier],
    }));
  };

  const updateSlab = (idx, field, val) => {
    setForm((prev) => ({
      ...prev,
      slabs: prev.slabs.map((s, i) => (i === idx ? { ...s, [field]: val } : s)),
    }));
  };

  const handleSave = async (e) => {
    e.preventDefault();
    if (!form.name.trim()) {
      toast.warning('Scheme name is required');
      return;
    }
    if (form.type === 'PROMO_CODE' && !form.code.trim()) {
      toast.warning('Promo code is required for PROMO_CODE schemes');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        name: form.name.trim(),
        description: form.description.trim(),
        code: form.code.trim() ? form.code.trim().toUpperCase() : undefined,
        type: form.type,
        discountType: form.discountType,
        slabs: form.type === 'BUY_X_GET_Y'
          ? []
          : form.slabs.map((s) => ({
              minQty: Number(s.minQty) || 0,
              minOrderValue: Number(s.minOrderValue) || 0,
              discountValue: Number(s.discountValue) || 0,
            })),
        buyXGetY: form.type === 'BUY_X_GET_Y'
          ? {
              triggerProduct: form.buyXGetY.triggerProduct || null,
              buyQty: Number(form.buyXGetY.buyQty) || 1,
              freeProduct: form.buyXGetY.freeProduct || form.buyXGetY.triggerProduct || null,
              freeQty: Number(form.buyXGetY.freeQty) || 1,
              maxFreeQty: form.buyXGetY.maxFreeQty ? Number(form.buyXGetY.maxFreeQty) : null,
            }
          : null,
        eligibleTiers: form.eligibleTiers,
        validFrom: form.validFrom || undefined,
        validTo: form.validTo || null,
        budgetCap: form.budgetCap === '' ? null : Number(form.budgetCap),
        isMandatory: form.isMandatory,
        isActive: form.isActive,
      };

      if (editingId) {
        await api.put(`/schemes/${editingId}`, payload);
        toast.success('Trade scheme updated');
      } else {
        await api.post('/schemes', payload);
        toast.success('Trade scheme created');
      }
      setShowForm(false);
      await loadSchemes();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to save trade scheme');
    } finally {
      setSaving(false);
    }
  };

  const handleDeactivate = async () => {
    if (!confirmTarget) return;
    const target = confirmTarget;
    setConfirmTarget(null);
    try {
      await api.delete(`/schemes/${target._id}`);
      toast.success(`Deactivated scheme '${target.name}'`);
      await loadSchemes();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to deactivate scheme');
    }
  };

  return (
    <AppLayout title="Trade Schemes & Promotion Budgets" breadcrumb={['Trade Schemes']}>
      <div className="max-w-7xl mx-auto space-y-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
              <Gift className="text-pink-600" size={24} />
              Trade Scheme Engine &amp; Promotion Budgets
            </h1>
            <p className="text-sm text-slate-500 mt-1">
              Manage slab discounts, volume promos, Buy-X-Get-Y free SKUs, promo codes, and monitor soft-cap budget utilization.
            </p>
          </div>
          <div className="flex gap-2">
            <button
              onClick={loadSchemes}
              className="inline-flex items-center gap-1.5 px-3 py-2 bg-white border border-slate-200 rounded-lg text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
              Refresh
            </button>
            <button
              onClick={openCreate}
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-pink-600 text-white rounded-lg text-sm font-semibold hover:bg-pink-700"
            >
              <Plus size={16} />
              New Trade Scheme
            </button>
          </div>
        </div>

        {/* Form */}
        {showForm && (
          <form onSubmit={handleSave} className="bg-white rounded-xl border border-pink-200 p-6 shadow-sm space-y-5">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-slate-900">
                {editingId ? 'Edit Trade Scheme' : 'Create Trade Scheme'}
              </h2>
              <button type="button" onClick={() => setShowForm(false)} className="text-xs font-semibold text-slate-500">
                Cancel
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Scheme Name *</label>
                <input
                  type="text"
                  required
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="e.g. Diwali Bulk LED 5% Off"
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Scheme Type</label>
                <select
                  value={form.type}
                  onChange={(e) => setForm({ ...form, type: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"
                >
                  {SCHEME_TYPES.map((t) => (
                    <option key={t.value} value={t.value}>{t.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Promo Code {form.type === 'PROMO_CODE' ? '*' : '(Optional)'}
                </label>
                <input
                  type="text"
                  value={form.code}
                  onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })}
                  placeholder="DIWALI500"
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm font-mono"
                />
              </div>
            </div>

            {form.type === 'BUY_X_GET_Y' ? (
              <div className="grid grid-cols-1 md:grid-cols-5 gap-3 bg-pink-50/50 border border-pink-200 p-4 rounded-xl">
                <div className="md:col-span-2">
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Trigger SKU (Buy)</label>
                  <select
                    value={form.buyXGetY.triggerProduct}
                    onChange={(e) => setForm({ ...form, buyXGetY: { ...form.buyXGetY, triggerProduct: e.target.value } })}
                    className="w-full px-2.5 py-2 border border-slate-200 rounded-lg text-xs bg-white"
                  >
                    <option value="">-- Any SKU --</option>
                    {products.map((p) => (
                      <option key={p._id} value={p._id}>{p.sku} — {p.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Buy Qty</label>
                  <input
                    type="number"
                    min="1"
                    value={form.buyXGetY.buyQty}
                    onChange={(e) => setForm({ ...form, buyXGetY: { ...form.buyXGetY, buyQty: e.target.value } })}
                    className="w-full px-2.5 py-2 border border-slate-200 rounded-lg text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Free SKU (Get)</label>
                  <select
                    value={form.buyXGetY.freeProduct}
                    onChange={(e) => setForm({ ...form, buyXGetY: { ...form.buyXGetY, freeProduct: e.target.value } })}
                    className="w-full px-2.5 py-2 border border-slate-200 rounded-lg text-xs bg-white"
                  >
                    <option value="">Same as Trigger</option>
                    {products.map((p) => (
                      <option key={p._id} value={p._id}>{p.sku} — {p.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Free Qty</label>
                  <input
                    type="number"
                    min="1"
                    value={form.buyXGetY.freeQty}
                    onChange={(e) => setForm({ ...form, buyXGetY: { ...form.buyXGetY, freeQty: e.target.value } })}
                    className="w-full px-2.5 py-2 border border-slate-200 rounded-lg text-xs"
                  />
                </div>
              </div>
            ) : (
              <div className="space-y-3 bg-slate-50 border border-slate-200 p-4 rounded-xl">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <span className="text-xs font-bold text-slate-700 uppercase">Discount Slabs</span>
                    <select
                      value={form.discountType}
                      onChange={(e) => setForm({ ...form, discountType: e.target.value })}
                      className="px-2.5 py-1 border border-slate-200 rounded text-xs bg-white"
                    >
                      <option value="PERCENT">Percentage (%)</option>
                      <option value="FLAT">Flat Amount (₹)</option>
                    </select>
                  </div>
                  <button
                    type="button"
                    onClick={() => setForm((p) => ({ ...p, slabs: [...p.slabs, { minQty: 0, minOrderValue: 0, discountValue: 0 }] }))}
                    className="text-xs font-semibold text-pink-600 hover:underline flex items-center gap-1"
                  >
                    <Plus size={13} /> Add Slab
                  </button>
                </div>
                {form.slabs.map((slab, idx) => (
                  <div key={idx} className="grid grid-cols-1 md:grid-cols-4 gap-2 items-center">
                    <input
                      type="number"
                      min="0"
                      value={slab.minQty}
                      onChange={(e) => updateSlab(idx, 'minQty', e.target.value)}
                      placeholder="Min Qty"
                      className="px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs bg-white"
                    />
                    <input
                      type="number"
                      min="0"
                      value={slab.minOrderValue}
                      onChange={(e) => updateSlab(idx, 'minOrderValue', e.target.value)}
                      placeholder="Min Order Value (₹)"
                      className="px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs bg-white"
                    />
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={slab.discountValue}
                      onChange={(e) => updateSlab(idx, 'discountValue', e.target.value)}
                      placeholder={form.discountType === 'PERCENT' ? 'Discount %' : 'Flat ₹ Off'}
                      className="px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs bg-white"
                    />
                    <div className="text-right">
                      {form.slabs.length > 1 && (
                        <button
                          type="button"
                          onClick={() => setForm((p) => ({ ...p, slabs: p.slabs.filter((_, i) => i !== idx) }))}
                          className="p-1 text-rose-600 hover:bg-rose-50 rounded"
                        >
                          <Trash2 size={14} />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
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
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Budget Soft-Cap (₹)</label>
                <input
                  type="number"
                  min="0"
                  value={form.budgetCap}
                  onChange={(e) => setForm({ ...form, budgetCap: e.target.value })}
                  placeholder="Unlimited if empty"
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
                />
              </div>
              <div className="flex items-center gap-2 pt-5">
                <input
                  id="mandatory-scheme"
                  type="checkbox"
                  checked={form.isMandatory}
                  onChange={(e) => setForm({ ...form, isMandatory: e.target.checked })}
                  className="rounded border-slate-300"
                />
                <label htmlFor="mandatory-scheme" className="text-xs font-semibold text-slate-700">
                  Mandatory (Always Stack)
                </label>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-2">
                Eligible Customer Tiers (leave all unchecked for All Tiers)
              </label>
              <div className="flex flex-wrap gap-2">
                {PRICING_TIERS.map((tier) => {
                  const selected = form.eligibleTiers.includes(tier);
                  return (
                    <button
                      type="button"
                      key={tier}
                      onClick={() => toggleTier(tier)}
                      className={`px-3 py-1 rounded-full text-xs font-semibold border transition ${
                        selected
                          ? 'bg-pink-600 text-white border-pink-600'
                          : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {tier}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex justify-end gap-2">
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
                className="px-5 py-2 bg-pink-600 text-white rounded-lg text-sm font-semibold hover:bg-pink-700 disabled:opacity-50"
              >
                {saving ? 'Saving...' : editingId ? 'Update Scheme' : 'Create Scheme'}
              </button>
            </div>
          </form>
        )}

        {/* Table */}
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="p-4 border-b border-slate-100 flex flex-wrap gap-3 items-center justify-between">
            <div className="flex items-center gap-2">
              <select
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value)}
                className="px-3 py-1.5 border border-slate-200 rounded-lg text-xs bg-white"
              >
                <option value="">All Scheme Types</option>
                {SCHEME_TYPES.map((t) => (
                  <option key={t.value} value={t.value}>{t.label}</option>
                ))}
              </select>
              <div className="relative">
                <Search size={14} className="absolute left-2.5 top-2 text-slate-400" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search scheme or code..."
                  className="pl-8 pr-3 py-1.5 border border-slate-200 rounded-lg text-xs"
                />
              </div>
            </div>
            <span className="text-xs text-slate-500">{schemes.length} scheme(s)</span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs text-slate-500 uppercase">
                <tr>
                  <th className="px-4 py-3">Scheme</th>
                  <th className="px-4 py-3">Type / Rule</th>
                  <th className="px-4 py-3">Tiers</th>
                  <th className="px-4 py-3">Budget Spend</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {schemes.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-slate-400">
                      No trade schemes configured yet.
                    </td>
                  </tr>
                ) : (
                  schemes.map((s) => {
                    const budget = getBudgetUtilization(s);
                    return (
                      <tr key={s._id} className="hover:bg-slate-50">
                        <td className="px-4 py-3">
                          <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                            {s.name}
                            {s.isMandatory && (
                              <span className="px-1.5 py-0.5 text-[10px] font-bold rounded bg-blue-50 text-blue-700">
                                MANDATORY
                              </span>
                            )}
                          </div>
                          {s.code && <div className="text-xs font-mono text-pink-600">{s.code}</div>}
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-700">
                          <div className="font-semibold">{s.type}</div>
                          {s.type === 'BUY_X_GET_Y' && s.buyXGetY ? (
                            <div className="text-slate-500">
                              Buy {s.buyXGetY.buyQty} &rarr; Get {s.buyXGetY.freeQty} Free
                            </div>
                          ) : (
                            <div className="text-slate-500">
                              {(s.slabs || []).length} slab(s) · {s.discountType}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-600">
                          {(s.eligibleTiers || []).length > 0 ? s.eligibleTiers.join(', ') : 'All Tiers'}
                        </td>
                        <td className="px-4 py-3 text-xs">
                          <div className="flex items-center gap-1.5 font-semibold">
                            <span>₹{budget.used.toLocaleString('en-IN')}</span>
                            {budget.hasCap && (
                              <span className="text-slate-400">/ ₹{budget.cap.toLocaleString('en-IN')}</span>
                            )}
                            {budget.exceeded && (
                              <AlertTriangle size={14} className="text-rose-600" title="Soft-cap exceeded" />
                            )}
                          </div>
                          {budget.hasCap && (
                            <div className="w-28 h-1.5 bg-slate-100 rounded-full overflow-hidden mt-1">
                              <div
                                className={`h-full ${budget.exceeded ? 'bg-rose-600' : 'bg-emerald-500'}`}
                                style={{ width: `${Math.min(100, budget.pct)}%` }}
                              />
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          {s.isActive ? (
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
                            onClick={() => openEdit(s)}
                            className="p-1.5 text-indigo-600 hover:bg-indigo-50 rounded-lg"
                            title="Edit scheme"
                          >
                            <Edit2 size={15} />
                          </button>
                          {s.isActive && (
                            <button
                              onClick={() => setConfirmTarget(s)}
                              className="p-1.5 text-rose-600 hover:bg-rose-50 rounded-lg"
                              title="Deactivate scheme"
                            >
                              <Trash2 size={15} />
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <ConfirmDialog
        isOpen={Boolean(confirmTarget)}
        title="Deactivate Trade Scheme?"
        message={confirmTarget ? `Soft-deactivate "${confirmTarget.name}"? Existing orders retain their appliedSchemes audit records, and future carts will no longer match this scheme.` : ''}
        confirmLabel="Deactivate"
        variant="danger"
        onConfirm={handleDeactivate}
        onCancel={() => setConfirmTarget(null)}
      />
    </AppLayout>
  );
}
