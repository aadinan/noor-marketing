import React, { useState, useEffect, useCallback } from 'react';
import api from '../api/axios';
import { toast } from 'react-toastify';
import { ArrowLeftRight, Plus, Truck, CheckCircle2, XCircle, RefreshCw, Trash2 } from 'lucide-react';
import ConfirmDialog from '../components/ConfirmDialog';
import { getTransferStatusBadge } from '../utils/wmsHelper';

const StockTransferManager = () => {
  const [transfers, setTransfers] = useState([]);
  const [warehouses, setWarehouses] = useState([]);
  const [products, setProducts] = useState([]);
  const [batches, setBatches] = useState([]);
  const [statusFilter, setStatusFilter] = useState('');
  const [loading, setLoading] = useState(true);

  const [showCreate, setShowCreate] = useState(false);
  const [fromWarehouse, setFromWarehouse] = useState('');
  const [toWarehouse, setToWarehouse] = useState('');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState([{ product: '', batchId: '', quantity: 1 }]);
  const [saving, setSaving] = useState(false);

  const [confirmState, setConfirmState] = useState(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const q = new URLSearchParams({ limit: '100' });
      if (statusFilter) q.set('status', statusFilter);

      const [tRes, wRes, pRes, bRes] = await Promise.all([
        api.get(`/transfers?${q.toString()}`),
        api.get('/warehouses?isActive=true&limit=100'),
        api.get('/products?limit=200'),
        api.get('/batches?status=ACTIVE&limit=200'),
      ]);
      setTransfers(tRes.data?.data || []);
      setWarehouses(wRes.data?.data || []);
      setProducts(pRes.data?.products || pRes.data?.data || []);
      setBatches(bRes.data?.data || []);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to load stock transfers');
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const addLine = () => setLines([...lines, { product: '', batchId: '', quantity: 1 }]);
  const removeLine = (idx) => setLines(lines.filter((_, i) => i !== idx));
  const updateLine = (idx, field, val) => {
    setLines(lines.map((l, i) => (i === idx ? { ...l, [field]: val, ...(field === 'product' ? { batchId: '' } : {}) } : l)));
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    if (!fromWarehouse || !toWarehouse) {
      toast.warning('Select source and destination warehouses');
      return;
    }
    if (fromWarehouse === toWarehouse) {
      toast.error('Source and destination warehouses must be different');
      return;
    }
    const validItems = lines
      .filter((l) => l.product && Number(l.quantity) > 0)
      .map((l) => ({
        product: l.product,
        batchId: l.batchId || null,
        quantity: Number(l.quantity),
      }));
    if (validItems.length === 0) {
      toast.warning('Add at least one valid product line');
      return;
    }

    setSaving(true);
    try {
      await api.post('/transfers', { fromWarehouse, toWarehouse, items: validItems, notes });
      toast.success('Draft stock transfer created!');
      setShowCreate(false);
      setFromWarehouse('');
      setToWarehouse('');
      setNotes('');
      setLines([{ product: '', batchId: '', quantity: 1 }]);
      loadData();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to create transfer');
    } finally {
      setSaving(false);
    }
  };

  const executeTransferAction = async () => {
    const state = confirmState;
    setConfirmState(null);
    if (!state) return;

    try {
      await api.post(`/transfers/${state.id}/${state.action}`);
      toast.success(state.successMsg);
      loadData();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Transfer action failed');
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 p-4 md:p-6 pb-20">
      <div className="max-w-7xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-black text-slate-900 flex items-center gap-2">
              <ArrowLeftRight className="text-blue-600" /> Inter-Warehouse Stock Transfers
            </h1>
            <p className="text-sm text-slate-500">
              Atomic dispatch, in-transit stock reservation, and destination warehouse receiving.
            </p>
          </div>
          <div className="flex gap-2">
            <button onClick={loadData} className="px-3 py-2 bg-white border border-slate-200 rounded-lg text-sm font-bold text-slate-700 flex items-center gap-1.5">
              <RefreshCw size={15} /> Refresh
            </button>
            <button onClick={() => setShowCreate(!showCreate)} className="px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-bold hover:bg-blue-700 flex items-center gap-1.5">
              <Plus size={16} /> New Transfer
            </button>
          </div>
        </div>

        {showCreate && (
          <form onSubmit={handleCreate} className="bg-white p-5 rounded-2xl border border-blue-200 shadow-sm space-y-4">
            <h2 className="font-black text-slate-800 text-lg">Create Inter-Warehouse Transfer (Draft)</h2>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label className="text-xs font-bold uppercase text-slate-500">From Warehouse *</label>
                <select
                  required
                  value={fromWarehouse}
                  onChange={(e) => setFromWarehouse(e.target.value)}
                  className="mt-1 w-full p-2.5 border border-slate-200 rounded-lg text-sm bg-slate-50"
                >
                  <option value="">-- Source --</option>
                  {warehouses.map((w) => <option key={w._id} value={w._id}>{w.code} — {w.name}</option>)}
                </select>
              </div>
              <div>
                <label className="text-xs font-bold uppercase text-slate-500">To Warehouse *</label>
                <select
                  required
                  value={toWarehouse}
                  onChange={(e) => setToWarehouse(e.target.value)}
                  className="mt-1 w-full p-2.5 border border-slate-200 rounded-lg text-sm bg-slate-50"
                >
                  <option value="">-- Destination --</option>
                  {warehouses.map((w) => <option key={w._id} value={w._id}>{w.code} — {w.name}</option>)}
                </select>
              </div>
              <div>
                <label className="text-xs font-bold uppercase text-slate-500">Notes / Vehicle Ref</label>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Vehicle / Challan ref"
                  className="mt-1 w-full p-2.5 border border-slate-200 rounded-lg text-sm"
                />
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex justify-between items-center">
                <span className="text-xs font-bold uppercase text-slate-500">Items to Transfer</span>
                <button type="button" onClick={addLine} className="text-xs font-bold text-blue-600 hover:underline flex items-center gap-1">
                  <Plus size={12} /> Add Line
                </button>
              </div>
              {lines.map((line, idx) => {
                const matchingBatches = batches.filter(
                  (b) =>
                    String(b.product?._id || b.product) === String(line.product) &&
                    (!fromWarehouse || String(b.warehouse?._id || b.warehouse) === String(fromWarehouse))
                );
                return (
                  <div key={idx} className="grid grid-cols-1 md:grid-cols-12 gap-2 items-center">
                    <select
                      required
                      value={line.product}
                      onChange={(e) => updateLine(idx, 'product', e.target.value)}
                      className="md:col-span-5 p-2 border border-slate-200 rounded-lg text-sm bg-slate-50"
                    >
                      <option value="">-- Select Product --</option>
                      {products.map((p) => (
                        <option key={p._id} value={p._id}>
                          {p.sku} — {p.name} (Stock: {p.inventory?.stockCount ?? 0})
                        </option>
                      ))}
                    </select>
                    <select
                      value={line.batchId}
                      onChange={(e) => updateLine(idx, 'batchId', e.target.value)}
                      className="md:col-span-4 p-2 border border-slate-200 rounded-lg text-sm bg-slate-50"
                    >
                      <option value="">No Specific Batch (Untracked)</option>
                      {matchingBatches.map((b) => (
                        <option key={b._id} value={b._id}>
                          {b.batchNumber} (Avail: {b.qtyAvailable})
                        </option>
                      ))}
                    </select>
                    <input
                      type="number"
                      min="1"
                      required
                      value={line.quantity}
                      onChange={(e) => updateLine(idx, 'quantity', e.target.value)}
                      className="md:col-span-2 p-2 border border-slate-200 rounded-lg text-sm"
                      placeholder="Qty"
                    />
                    <div className="md:col-span-1 flex justify-end">
                      {lines.length > 1 && (
                        <button type="button" onClick={() => removeLine(idx)} className="text-rose-500 p-1.5">
                          <Trash2 size={15} />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowCreate(false)} className="px-4 py-2 bg-slate-100 rounded-lg text-sm font-bold">Cancel</button>
              <button type="submit" disabled={saving} className="px-5 py-2 bg-blue-600 text-white rounded-lg text-sm font-bold disabled:opacity-60">
                {saving ? 'Creating...' : 'Create Draft Transfer'}
              </button>
            </div>
          </form>
        )}

        {/* Filter Bar */}
        <div className="flex flex-wrap gap-2">
          {['', 'DRAFT', 'IN_TRANSIT', 'RECEIVED', 'CANCELLED'].map((st) => (
            <button
              key={st || 'ALL'}
              onClick={() => setStatusFilter(st)}
              className={`px-3.5 py-1.5 rounded-full text-xs font-bold ${
                statusFilter === st ? 'bg-slate-900 text-white' : 'bg-white border border-slate-200 text-slate-600'
              }`}
            >
              {st || 'All Transfers'}
            </button>
          ))}
        </div>

        {/* Transfers List */}
        <div className="space-y-3">
          {loading ? (
            <div className="bg-white p-8 rounded-2xl border border-slate-200 text-center text-slate-400">Loading transfers...</div>
          ) : transfers.length === 0 ? (
            <div className="bg-white p-8 rounded-2xl border border-slate-200 text-center text-slate-400">
              No stock transfers recorded yet.
            </div>
          ) : (
            transfers.map((tr) => {
              const badge = getTransferStatusBadge(tr.status);
              return (
                <div key={tr._id} className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-3">
                  <div className="flex flex-wrap justify-between items-start gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-black text-slate-900">{tr.transferNumber}</span>
                        <span className={`text-xs font-bold px-2.5 py-0.5 rounded-full ${badge.badgeClass}`}>
                          {badge.label}
                        </span>
                      </div>
                      <p className="text-sm font-bold text-slate-700 mt-1">
                        {tr.fromWarehouse?.code || 'SRC'} ({tr.fromWarehouse?.name}) &rarr; {tr.toWarehouse?.code || 'DST'} ({tr.toWarehouse?.name})
                      </p>
                      <p className="text-xs text-slate-400">
                        Created {new Date(tr.createdAt).toLocaleString('en-IN')} {tr.notes ? `· ${tr.notes}` : ''}
                      </p>
                    </div>

                    <div className="flex flex-wrap gap-2">
                      {tr.status === 'DRAFT' && (
                        <button
                          onClick={() => setConfirmState({
                            id: tr._id,
                            action: 'dispatch',
                            title: 'Dispatch Transfer',
                            message: `Dispatch ${tr.transferNumber}? Source batch and sellable stock will be reserved as IN_TRANSIT.`,
                            successMsg: `${tr.transferNumber} dispatched (IN_TRANSIT)`,
                            variant: 'primary',
                          })}
                          className="px-3.5 py-1.5 bg-blue-600 text-white rounded-lg text-xs font-bold hover:bg-blue-700 flex items-center gap-1"
                        >
                          <Truck size={14} /> Dispatch
                        </button>
                      )}
                      {tr.status === 'IN_TRANSIT' && (
                        <button
                          onClick={() => setConfirmState({
                            id: tr._id,
                            action: 'receive',
                            title: 'Confirm Transfer Receipt',
                            message: `Receive ${tr.transferNumber} into ${tr.toWarehouse?.code}? Stock will become sellable at the destination warehouse.`,
                            successMsg: `${tr.transferNumber} received at destination`,
                            variant: 'primary',
                          })}
                          className="px-3.5 py-1.5 bg-emerald-600 text-white rounded-lg text-xs font-bold hover:bg-emerald-700 flex items-center gap-1"
                        >
                          <CheckCircle2 size={14} /> Receive Stock
                        </button>
                      )}
                      {['DRAFT', 'IN_TRANSIT'].includes(tr.status) && (
                        <button
                          onClick={() => setConfirmState({
                            id: tr._id,
                            action: 'cancel',
                            title: 'Cancel Stock Transfer',
                            message: tr.status === 'IN_TRANSIT'
                              ? `Cancel ${tr.transferNumber}? Reserved IN_TRANSIT stock will be restored back to ${tr.fromWarehouse?.code}.`
                              : `Cancel draft transfer ${tr.transferNumber}?`,
                            successMsg: `${tr.transferNumber} cancelled`,
                            variant: 'danger',
                          })}
                          className="px-3 py-1.5 bg-rose-50 text-rose-700 rounded-lg text-xs font-bold hover:bg-rose-100 flex items-center gap-1"
                        >
                          <XCircle size={14} /> Cancel
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="bg-slate-50 rounded-xl p-3 divide-y divide-slate-200/70">
                    {(tr.items || []).map((it, idx) => (
                      <div key={idx} className="py-1.5 flex justify-between text-xs">
                        <span className="font-bold text-slate-700">
                          {it.product?.sku} — {it.product?.name}
                          {it.batchNumber ? ` [Batch: ${it.batchNumber}]` : ''}
                        </span>
                        <span className="font-mono font-bold text-slate-900">Qty: {it.quantity}</span>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      <ConfirmDialog
        isOpen={Boolean(confirmState)}
        title={confirmState?.title || 'Confirm Transfer'}
        message={confirmState?.message || ''}
        confirmLabel="Confirm"
        variant={confirmState?.variant || 'primary'}
        onConfirm={executeTransferAction}
        onCancel={() => setConfirmState(null)}
      />
    </div>
  );
};

export default StockTransferManager;
