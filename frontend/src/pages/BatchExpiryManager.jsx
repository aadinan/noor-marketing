import React, { useState, useEffect, useCallback } from 'react';
import api from '../api/axios';
import { toast } from 'react-toastify';
import {
  Boxes, Plus, AlertTriangle, RefreshCw, ShieldAlert, CheckCircle2,
  Building2, Play, Trash2, Search
} from 'lucide-react';
import ConfirmDialog from '../components/ConfirmDialog';
import { getExpiryUrgency } from '../utils/wmsHelper';

const BatchExpiryManager = () => {
  const user = JSON.parse(localStorage.getItem('user') || '{}');
  const canManageWarehouses = ['Admin', 'Boss', 'Manager'].includes(user.role);

  const [tab, setTab] = useState('batches'); // 'batches' | 'near-expiry' | 'fefo' | 'warehouses'
  const [batches, setBatches] = useState([]);
  const [nearExpiry, setNearExpiry] = useState([]);
  const [warehouses, setWarehouses] = useState([]);
  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(true);

  const [expiryWindow, setExpiryWindow] = useState(90);
  const [statusFilter, setStatusFilter] = useState('');
  const [warehouseFilter, setWarehouseFilter] = useState('');
  const [search, setSearch] = useState('');

  // Inward Batch Form
  const [showInward, setShowInward] = useState(false);
  const [inwardForm, setInwardForm] = useState({
    productId: '',
    warehouseId: '',
    batchNumber: '',
    serialsCsv: '',
    mfgDate: '',
    expiryDate: '',
    unitCost: '',
    quantity: 10,
    sourceRef: '',
  });
  const [savingBatch, setSavingBatch] = useState(false);

  // Warehouse Creation Form
  const [showWhForm, setShowWhForm] = useState(false);
  const [whForm, setWhForm] = useState({ code: '', name: '', city: '', state: '', isDefault: false });
  const [savingWh, setSavingWh] = useState(false);

  // FEFO Preview State
  const [fefoForm, setFefoForm] = useState({ productId: '', warehouseId: '', quantity: 5 });
  const [fefoResult, setFefoResult] = useState(null);
  const [fefoLoading, setFefoLoading] = useState(false);

  // Confirm Dialog state
  const [confirmState, setConfirmState] = useState(null);

  const fetchAll = useCallback(async () => {
    setLoading(true);
    try {
      const q = new URLSearchParams({ limit: '100' });
      if (statusFilter) q.set('status', statusFilter);
      if (warehouseFilter) q.set('warehouse', warehouseFilter);
      if (search.trim()) q.set('search', search.trim());

      const [bRes, nRes, wRes, pRes] = await Promise.all([
        api.get(`/batches?${q.toString()}`),
        api.get(`/batches/near-expiry?days=${expiryWindow}&limit=100${warehouseFilter ? `&warehouse=${warehouseFilter}` : ''}`),
        api.get('/warehouses?limit=100'),
        api.get('/products?limit=200'),
      ]);

      setBatches(bRes.data?.data || []);
      setNearExpiry(nRes.data?.data || []);
      const whList = wRes.data?.data || [];
      setWarehouses(whList);
      setProducts(pRes.data?.products || pRes.data?.data || []);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to load WMS batch data');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, warehouseFilter, search, expiryWindow]);

  useEffect(() => {
    fetchAll();
  }, [fetchAll]);

  const handleInwardSubmit = async (e) => {
    e.preventDefault();
    setSavingBatch(true);
    try {
      const serialNumbers = inwardForm.serialsCsv
        ? inwardForm.serialsCsv.split(',').map((s) => s.trim()).filter(Boolean)
        : [];
      await api.post('/batches', {
        productId: inwardForm.productId,
        warehouseId: inwardForm.warehouseId || undefined,
        batchNumber: inwardForm.batchNumber,
        serialNumbers,
        mfgDate: inwardForm.mfgDate || null,
        expiryDate: inwardForm.expiryDate || null,
        unitCost: inwardForm.unitCost !== '' ? Number(inwardForm.unitCost) : undefined,
        quantity: Number(inwardForm.quantity),
        sourceRef: inwardForm.sourceRef,
      });
      toast.success(`Batch ${inwardForm.batchNumber.toUpperCase()} inwarded!`);
      setShowInward(false);
      setInwardForm({
        productId: '',
        warehouseId: '',
        batchNumber: '',
        serialsCsv: '',
        mfgDate: '',
        expiryDate: '',
        unitCost: '',
        quantity: 10,
        sourceRef: '',
      });
      fetchAll();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Batch inward failed');
    } finally {
      setSavingBatch(false);
    }
  };

  const handleCreateWarehouse = async (e) => {
    e.preventDefault();
    setSavingWh(true);
    try {
      await api.post('/warehouses', {
        code: whForm.code,
        name: whForm.name,
        address: { city: whForm.city, state: whForm.state },
        isDefault: whForm.isDefault,
      });
      toast.success(`Warehouse ${whForm.code.toUpperCase()} created!`);
      setShowWhForm(false);
      setWhForm({ code: '', name: '', city: '', state: '', isDefault: false });
      fetchAll();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to create warehouse');
    } finally {
      setSavingWh(false);
    }
  };

  const handleFefoPreview = async (e) => {
    e.preventDefault();
    if (!fefoForm.productId) {
      toast.warning('Select a product to simulate FEFO picking');
      return;
    }
    setFefoLoading(true);
    try {
      const res = await api.post('/batches/fefo-preview', {
        productId: fefoForm.productId,
        warehouseId: fefoForm.warehouseId || null,
        quantity: Number(fefoForm.quantity),
      });
      setFefoResult(res.data?.data || null);
    } catch (err) {
      toast.error(err.response?.data?.message || 'FEFO preview failed');
    } finally {
      setFefoLoading(false);
    }
  };

  const executeConfirmAction = async () => {
    const state = confirmState;
    setConfirmState(null);
    if (!state) return;

    try {
      if (state.type === 'batch-status') {
        await api.patch(`/batches/${state.id}/status`, {
          status: state.nextStatus,
          reason: `Updated from Batch Console to ${state.nextStatus}`,
        });
        toast.success(`Batch updated to ${state.nextStatus}`);
      } else if (state.type === 'warehouse-deactivate') {
        await api.delete(`/warehouses/${state.id}`);
        toast.success('Warehouse deactivated');
      }
      fetchAll();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Action failed');
    }
  };

  const activeWarehouses = warehouses.filter((w) => w.isActive);
  const criticalCount = nearExpiry.filter((b) => ['EXPIRED', 'CRITICAL_30'].includes(getExpiryUrgency(b.expiryDate).bucket)).length;

  return (
    <div className="min-h-screen bg-slate-50 p-4 md:p-6 pb-20">
      <div className="max-w-7xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-black text-slate-900 flex items-center gap-2">
              <Boxes className="text-indigo-600" /> WMS Batch, Serial & Expiry Console
            </h1>
            <p className="text-sm text-slate-500">
              Multi-warehouse lot traceability, FEFO shelf-life allocation, and FIFO/Weighted Avg COGS tracking.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={fetchAll}
              className="px-3 py-2 bg-white border border-slate-200 rounded-lg text-sm font-bold text-slate-700 hover:bg-slate-50 flex items-center gap-1.5"
            >
              <RefreshCw size={15} /> Refresh
            </button>
            <button
              onClick={() => setShowInward(!showInward)}
              className="px-4 py-2 bg-indigo-600 text-white rounded-lg text-sm font-bold hover:bg-indigo-700 flex items-center gap-1.5 shadow-sm"
            >
              <Plus size={16} /> Inward Batch
            </button>
          </div>
        </div>

        {/* Summary Cards */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm">
            <p className="text-xs font-bold uppercase text-slate-400">Active Warehouses</p>
            <p className="text-2xl font-black text-slate-900 mt-1">{activeWarehouses.length}</p>
          </div>
          <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm">
            <p className="text-xs font-bold uppercase text-slate-400">Tracked Batches</p>
            <p className="text-2xl font-black text-indigo-600 mt-1">{batches.length}</p>
          </div>
          <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm">
            <p className="text-xs font-bold uppercase text-slate-400">Expiring (&le;{expiryWindow}d)</p>
            <p className="text-2xl font-black text-amber-600 mt-1">{nearExpiry.length}</p>
          </div>
          <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm">
            <p className="text-xs font-bold uppercase text-slate-400">Expired / &le;30d Alert</p>
            <p className="text-2xl font-black text-rose-600 mt-1">{criticalCount}</p>
          </div>
        </div>

        {/* Inward Batch Form Drawer */}
        {showInward && (
          <form onSubmit={handleInwardSubmit} className="bg-white p-5 rounded-2xl border border-indigo-200 shadow-sm space-y-4">
            <h2 className="font-black text-slate-800 text-lg">Inward New Stock Batch</h2>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label className="text-xs font-bold text-slate-500 uppercase">Product *</label>
                <select
                  required
                  value={inwardForm.productId}
                  onChange={(e) => setInwardForm({ ...inwardForm, productId: e.target.value })}
                  className="mt-1 w-full p-2.5 border border-slate-200 rounded-lg text-sm bg-slate-50"
                >
                  <option value="">-- Select Product --</option>
                  {products.map((p) => (
                    <option key={p._id} value={p._id}>
                      {p.sku} — {p.name} ({p.trackingMode || 'NONE'})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-xs font-bold text-slate-500 uppercase">Warehouse</label>
                <select
                  value={inwardForm.warehouseId}
                  onChange={(e) => setInwardForm({ ...inwardForm, warehouseId: e.target.value })}
                  className="mt-1 w-full p-2.5 border border-slate-200 rounded-lg text-sm bg-slate-50"
                >
                  <option value="">Default (MAIN)</option>
                  {activeWarehouses.map((w) => (
                    <option key={w._id} value={w._id}>{w.code} — {w.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-xs font-bold text-slate-500 uppercase">Batch Number *</label>
                <input
                  required
                  type="text"
                  placeholder="e.g. LOT-2026-A1"
                  value={inwardForm.batchNumber}
                  onChange={(e) => setInwardForm({ ...inwardForm, batchNumber: e.target.value.toUpperCase() })}
                  className="mt-1 w-full p-2.5 border border-slate-200 rounded-lg text-sm font-mono uppercase"
                />
              </div>
              <div>
                <label className="text-xs font-bold text-slate-500 uppercase">Quantity *</label>
                <input
                  required
                  type="number"
                  min="1"
                  value={inwardForm.quantity}
                  onChange={(e) => setInwardForm({ ...inwardForm, quantity: e.target.value })}
                  className="mt-1 w-full p-2.5 border border-slate-200 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="text-xs font-bold text-slate-500 uppercase">Unit Cost (₹)</label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  placeholder="Defaults to basePrice"
                  value={inwardForm.unitCost}
                  onChange={(e) => setInwardForm({ ...inwardForm, unitCost: e.target.value })}
                  className="mt-1 w-full p-2.5 border border-slate-200 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="text-xs font-bold text-slate-500 uppercase">PO / GRN Reference</label>
                <input
                  type="text"
                  placeholder="e.g. PO-2026-014"
                  value={inwardForm.sourceRef}
                  onChange={(e) => setInwardForm({ ...inwardForm, sourceRef: e.target.value })}
                  className="mt-1 w-full p-2.5 border border-slate-200 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="text-xs font-bold text-slate-500 uppercase">Mfg Date</label>
                <input
                  type="date"
                  value={inwardForm.mfgDate}
                  onChange={(e) => setInwardForm({ ...inwardForm, mfgDate: e.target.value })}
                  className="mt-1 w-full p-2.5 border border-slate-200 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="text-xs font-bold text-slate-500 uppercase">Expiry Date</label>
                <input
                  type="date"
                  value={inwardForm.expiryDate}
                  onChange={(e) => setInwardForm({ ...inwardForm, expiryDate: e.target.value })}
                  className="mt-1 w-full p-2.5 border border-slate-200 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="text-xs font-bold text-slate-500 uppercase">Serial Numbers (comma-separated)</label>
                <input
                  type="text"
                  placeholder="SN001, SN002..."
                  value={inwardForm.serialsCsv}
                  onChange={(e) => setInwardForm({ ...inwardForm, serialsCsv: e.target.value })}
                  className="mt-1 w-full p-2.5 border border-slate-200 rounded-lg text-sm font-mono"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowInward(false)} className="px-4 py-2 bg-slate-100 text-slate-700 rounded-lg text-sm font-bold">
                Cancel
              </button>
              <button type="submit" disabled={savingBatch} className="px-5 py-2 bg-indigo-600 text-white rounded-lg text-sm font-bold hover:bg-indigo-700 disabled:opacity-60">
                {savingBatch ? 'Saving...' : 'Inward Batch'}
              </button>
            </div>
          </form>
        )}

        {/* Navigation Tabs */}
        <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2">
          {[
            { id: 'batches', label: 'All Stock Batches' },
            { id: 'near-expiry', label: `Near-Expiry Alerts (${nearExpiry.length})` },
            { id: 'fefo', label: 'FEFO & COGS Simulator' },
            { id: 'warehouses', label: `Warehouses (${warehouses.length})` },
          ].map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`px-4 py-2 rounded-lg text-sm font-bold transition ${
                tab === t.id ? 'bg-slate-900 text-white' : 'bg-white text-slate-600 hover:bg-slate-100 border border-slate-200'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* TAB 1: ALL BATCHES */}
        {tab === 'batches' && (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-3 bg-white p-3 rounded-xl border border-slate-200">
              <div className="relative flex-1 min-w-[200px]">
                <Search size={15} className="absolute left-3 top-3 text-slate-400" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search batch number or PO ref..."
                  className="w-full pl-9 pr-3 py-2 text-sm border border-slate-200 rounded-lg outline-none"
                />
              </div>
              <select
                value={warehouseFilter}
                onChange={(e) => setWarehouseFilter(e.target.value)}
                className="p-2 text-sm border border-slate-200 rounded-lg bg-slate-50"
              >
                <option value="">All Warehouses</option>
                {warehouses.map((w) => (
                  <option key={w._id} value={w._id}>{w.code} — {w.name}</option>
                ))}
              </select>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="p-2 text-sm border border-slate-200 rounded-lg bg-slate-50"
              >
                <option value="">All Statuses</option>
                <option value="ACTIVE">ACTIVE</option>
                <option value="QUARANTINED">QUARANTINED</option>
                <option value="EXPIRED">EXPIRED</option>
                <option value="DEPLETED">DEPLETED</option>
              </select>
            </div>

            <div className="bg-white rounded-2xl border border-slate-200 overflow-x-auto shadow-sm">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 text-xs uppercase text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="p-3">Batch / Warehouse</th>
                    <th className="p-3">Product</th>
                    <th className="p-3">Available</th>
                    <th className="p-3">Unit Cost</th>
                    <th className="p-3">Expiry</th>
                    <th className="p-3">Status</th>
                    <th className="p-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {loading ? (
                    <tr><td colSpan="7" className="p-6 text-center text-slate-400">Loading batches...</td></tr>
                  ) : batches.length === 0 ? (
                    <tr><td colSpan="7" className="p-6 text-center text-slate-400">No batches found. Click &ldquo;Inward Batch&rdquo; to add tracked stock.</td></tr>
                  ) : (
                    batches.map((b) => {
                      const urgency = getExpiryUrgency(b.expiryDate);
                      return (
                        <tr key={b._id} className="hover:bg-slate-50/70">
                          <td className="p-3">
                            <p className="font-mono font-bold text-slate-900">{b.batchNumber}</p>
                            <p className="text-xs text-slate-500">{b.warehouse?.code || 'MAIN'} · {b.sourceRef || 'Manual'}</p>
                          </td>
                          <td className="p-3">
                            <p className="font-bold text-slate-800">{b.product?.name || 'Unknown'}</p>
                            <p className="text-xs text-slate-400 font-mono">{b.product?.sku}</p>
                          </td>
                          <td className="p-3 font-mono font-bold text-slate-800">
                            {b.qtyAvailable} <span className="text-xs text-slate-400 font-normal">/ {b.qtyInitial || b.qtyAvailable}</span>
                          </td>
                          <td className="p-3 font-mono">₹{Number(b.unitCost || 0).toLocaleString()}</td>
                          <td className="p-3">
                            <p className="text-xs text-slate-700">{b.expiryDate ? new Date(b.expiryDate).toLocaleDateString('en-IN') : '—'}</p>
                            <span className={`inline-block mt-0.5 text-[10px] font-bold px-2 py-0.5 rounded-full ${urgency.badgeClass}`}>
                              {urgency.label}
                            </span>
                          </td>
                          <td className="p-3">
                            <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${
                              b.status === 'ACTIVE' ? 'bg-emerald-100 text-emerald-700' :
                              b.status === 'QUARANTINED' ? 'bg-amber-100 text-amber-800' :
                              b.status === 'EXPIRED' ? 'bg-red-100 text-red-700' :
                              'bg-slate-100 text-slate-600'
                            }`}>
                              {b.status}
                            </span>
                          </td>
                          <td className="p-3 text-right space-x-2">
                            {b.status === 'ACTIVE' && b.qtyAvailable > 0 && (
                              <button
                                onClick={() => setConfirmState({
                                  type: 'batch-status',
                                  id: b._id,
                                  nextStatus: 'QUARANTINED',
                                  title: 'Quarantine Batch',
                                  message: `Move batch ${b.batchNumber} (${b.qtyAvailable} units) to QUARANTINED? This deducts it from sellable stock immediately.`,
                                })}
                                className="text-xs font-bold text-amber-700 bg-amber-50 hover:bg-amber-100 px-2.5 py-1 rounded-lg"
                              >
                                Quarantine
                              </button>
                            )}
                            {b.status === 'QUARANTINED' && b.qtyAvailable > 0 && (
                              <button
                                onClick={() => setConfirmState({
                                  type: 'batch-status',
                                  id: b._id,
                                  nextStatus: 'ACTIVE',
                                  title: 'Release Batch to Active Stock',
                                  message: `Reactivate batch ${b.batchNumber} (${b.qtyAvailable} units) back into sellable stock?`,
                                })}
                                className="text-xs font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 px-2.5 py-1 rounded-lg"
                              >
                                Reactivate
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
        )}

        {/* TAB 2: NEAR-EXPIRY ALERTS */}
        {tab === 'near-expiry' && (
          <div className="space-y-4">
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold uppercase text-slate-500">Alert Window:</span>
              {[30, 60, 90, 180].map((d) => (
                <button
                  key={d}
                  onClick={() => setExpiryWindow(d)}
                  className={`px-3 py-1 rounded-full text-xs font-bold ${
                    expiryWindow === d ? 'bg-rose-600 text-white' : 'bg-white border border-slate-200 text-slate-600'
                  }`}
                >
                  &le; {d} days
                </button>
              ))}
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {nearExpiry.length === 0 ? (
                <div className="col-span-full bg-white p-8 rounded-2xl border border-slate-200 text-center text-slate-400">
                  <CheckCircle2 size={32} className="mx-auto mb-2 text-emerald-500" />
                  No stock batches expiring within {expiryWindow} days.
                </div>
              ) : (
                nearExpiry.map((b) => {
                  const urgency = getExpiryUrgency(b.expiryDate);
                  return (
                    <div key={b._id} className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm flex justify-between items-center">
                      <div>
                        <div className="flex items-center gap-2">
                          <AlertTriangle size={16} className={urgency.bucket === 'EXPIRED' ? 'text-red-600' : 'text-amber-500'} />
                          <span className="font-mono font-bold text-slate-900">{b.batchNumber}</span>
                          <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${urgency.badgeClass}`}>
                            {urgency.label}
                          </span>
                        </div>
                        <p className="text-sm font-bold text-slate-700 mt-1">{b.product?.name} ({b.product?.sku})</p>
                        <p className="text-xs text-slate-500">
                          {b.warehouse?.code || 'MAIN'} · Qty: {b.qtyAvailable} · Exp: {new Date(b.expiryDate).toLocaleDateString('en-IN')}
                        </p>
                      </div>
                      {b.status === 'ACTIVE' && (
                        <button
                          onClick={() => setConfirmState({
                            type: 'batch-status',
                            id: b._id,
                            nextStatus: 'EXPIRED',
                            title: 'Mark Batch Expired',
                            message: `Mark ${b.batchNumber} (${b.qtyAvailable} units) as EXPIRED and remove from sellable inventory?`,
                          })}
                          className="text-xs font-bold bg-rose-50 text-rose-700 hover:bg-rose-100 px-3 py-1.5 rounded-lg flex items-center gap-1"
                        >
                          <ShieldAlert size={13} /> Mark Expired
                        </button>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* TAB 3: FEFO & COGS SIMULATOR */}
        {tab === 'fefo' && (
          <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-4">
            <form onSubmit={handleFefoPreview} className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
              <div className="md:col-span-2">
                <label className="text-xs font-bold uppercase text-slate-500">Product</label>
                <select
                  value={fefoForm.productId}
                  onChange={(e) => setFefoForm({ ...fefoForm, productId: e.target.value })}
                  className="mt-1 w-full p-2.5 border border-slate-200 rounded-lg text-sm bg-slate-50"
                >
                  <option value="">-- Select Product --</option>
                  {products.map((p) => (
                    <option key={p._id} value={p._id}>
                      {p.sku} — {p.name} (Shelf Buffer: {p.minShelfLifeDays || 0}d, {p.valuationMethod || 'FIFO'})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-xs font-bold uppercase text-slate-500">Pick Qty</label>
                <input
                  type="number"
                  min="1"
                  value={fefoForm.quantity}
                  onChange={(e) => setFefoForm({ ...fefoForm, quantity: e.target.value })}
                  className="mt-1 w-full p-2.5 border border-slate-200 rounded-lg text-sm"
                />
              </div>
              <button
                type="submit"
                disabled={fefoLoading}
                className="px-4 py-2.5 bg-indigo-600 text-white rounded-lg text-sm font-bold hover:bg-indigo-700 flex items-center justify-center gap-1.5"
              >
                <Play size={15} /> {fefoLoading ? 'Simulating...' : 'Run FEFO Preview'}
              </button>
            </form>

            {fefoResult && (
              <div className="border-t border-slate-100 pt-4 space-y-3">
                <div className="flex flex-wrap gap-3 text-xs">
                  <span className="px-2.5 py-1 rounded-full bg-slate-100 font-bold">
                    Tracking: {fefoResult.trackingMode}
                  </span>
                  <span className="px-2.5 py-1 rounded-full bg-indigo-50 text-indigo-700 font-bold">
                    Valuation: {fefoResult.valuationMethod} (Unit COGS: ₹{fefoResult.cogs?.unitCost ?? 0} · Total: ₹{fefoResult.cogs?.totalCogs ?? 0})
                  </span>
                  <span className={`px-2.5 py-1 rounded-full font-bold ${
                    fefoResult.fefo?.fulfilled ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-700'
                  }`}>
                    {fefoResult.fefo?.fulfilled
                      ? `Fulfilled (${fefoResult.fefo.allocatedQty} units)`
                      : `Shortfall: ${fefoResult.fefo?.shortfallQty} units`}
                  </span>
                </div>
                <div className="space-y-1.5">
                  {(fefoResult.fefo?.allocations || []).map((a, idx) => (
                    <div key={`${a.batchId}-${idx}`} className="flex justify-between items-center p-3 bg-slate-50 rounded-lg text-sm">
                      <div>
                        <span className="font-mono font-bold text-slate-900">{a.batchNumber}</span>
                        <span className="text-xs text-slate-500 ml-2">
                          Exp: {a.expiryDate ? new Date(a.expiryDate).toLocaleDateString('en-IN') : 'None'}
                        </span>
                      </div>
                      <div className="font-mono font-bold text-indigo-700">
                        Pick {a.quantity} @ ₹{a.unitCost}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB 4: WAREHOUSES */}
        {tab === 'warehouses' && (
          <div className="space-y-4">
            {canManageWarehouses && (
              <div className="flex justify-end">
                <button
                  onClick={() => setShowWhForm(!showWhForm)}
                  className="px-4 py-2 bg-slate-900 text-white rounded-lg text-sm font-bold flex items-center gap-1.5"
                >
                  <Plus size={15} /> Add Warehouse / Branch
                </button>
              </div>
            )}

            {showWhForm && (
              <form onSubmit={handleCreateWarehouse} className="bg-white p-4 rounded-xl border border-slate-200 grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
                <div>
                  <label className="text-xs font-bold uppercase text-slate-500">Code *</label>
                  <input
                    required
                    placeholder="e.g. BLR-NORTH"
                    value={whForm.code}
                    onChange={(e) => setWhForm({ ...whForm, code: e.target.value.toUpperCase() })}
                    className="mt-1 w-full p-2 border border-slate-200 rounded-lg text-sm font-mono uppercase"
                  />
                </div>
                <div>
                  <label className="text-xs font-bold uppercase text-slate-500">Name *</label>
                  <input
                    required
                    placeholder="Bangalore North Godown"
                    value={whForm.name}
                    onChange={(e) => setWhForm({ ...whForm, name: e.target.value })}
                    className="mt-1 w-full p-2 border border-slate-200 rounded-lg text-sm"
                  />
                </div>
                <div>
                  <label className="text-xs font-bold uppercase text-slate-500">City</label>
                  <input
                    placeholder="City"
                    value={whForm.city}
                    onChange={(e) => setWhForm({ ...whForm, city: e.target.value })}
                    className="mt-1 w-full p-2 border border-slate-200 rounded-lg text-sm"
                  />
                </div>
                <div className="flex items-center gap-2">
                  <button type="submit" disabled={savingWh} className="flex-1 bg-indigo-600 text-white py-2 rounded-lg text-sm font-bold">
                    {savingWh ? 'Saving...' : 'Save'}
                  </button>
                  <button type="button" onClick={() => setShowWhForm(false)} className="px-3 py-2 bg-slate-100 rounded-lg text-sm font-bold">
                    Cancel
                  </button>
                </div>
              </form>
            )}

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {warehouses.map((w) => (
                <div key={w._id} className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm flex justify-between items-start">
                  <div>
                    <div className="flex items-center gap-2">
                      <Building2 size={16} className="text-indigo-600" />
                      <span className="font-mono font-black text-slate-900">{w.code}</span>
                      {w.isDefault && <span className="text-[10px] font-bold bg-indigo-100 text-indigo-700 px-2 py-0.5 rounded-full">DEFAULT</span>}
                      {!w.isActive && <span className="text-[10px] font-bold bg-slate-200 text-slate-600 px-2 py-0.5 rounded-full">INACTIVE</span>}
                    </div>
                    <p className="font-bold text-slate-700 mt-1">{w.name}</p>
                    <p className="text-xs text-slate-500">{w.address?.city || 'Branch Location'}</p>
                  </div>
                  {canManageWarehouses && w.isActive && !w.isDefault && (
                    <button
                      onClick={() => setConfirmState({
                        type: 'warehouse-deactivate',
                        id: w._id,
                        title: 'Deactivate Warehouse',
                        message: `Soft-deactivate warehouse ${w.code} (${w.name})? Historical batches and transfers remain intact.`,
                      })}
                      className="text-rose-500 hover:text-rose-700 p-1.5"
                      title="Deactivate Warehouse"
                    >
                      <Trash2 size={15} />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      <ConfirmDialog
        isOpen={Boolean(confirmState)}
        title={confirmState?.title || 'Confirm Action'}
        message={confirmState?.message || ''}
        confirmLabel="Confirm"
        variant={confirmState?.nextStatus === 'ACTIVE' ? 'primary' : 'danger'}
        onConfirm={executeConfirmAction}
        onCancel={() => setConfirmState(null)}
      />
    </div>
  );
};

export default BatchExpiryManager;
