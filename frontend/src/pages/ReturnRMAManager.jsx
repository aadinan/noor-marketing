import React, { useState, useEffect, useCallback } from 'react';
import api from '../api/axios';
import { toast } from 'react-toastify';
import { RotateCcw, Plus, ClipboardCheck, CheckCircle2, XCircle, RefreshCw } from 'lucide-react';
import ConfirmDialog from '../components/ConfirmDialog';
import { RETURN_REASONS, RETURN_DISPOSITIONS, getReturnStatusBadge } from '../utils/wmsHelper';

const ReturnRMAManager = () => {
  const user = JSON.parse(localStorage.getItem('user') || '{}');
  const canCreate = ['Salesman', 'Manager', 'Boss', 'Admin'].includes(user.role);
  const canInspect = ['Warehouse', 'Manager', 'Boss', 'Admin'].includes(user.role);
  const canApprove = ['Manager', 'Boss', 'Admin'].includes(user.role);

  const [returns, setReturns] = useState([]);
  const [orders, setOrders] = useState([]);
  const [warehouses, setWarehouses] = useState([]);
  const [statusFilter, setStatusFilter] = useState('');
  const [loading, setLoading] = useState(true);

  // Create RMA form
  const [showCreate, setShowCreate] = useState(false);
  const [selectedOrderId, setSelectedOrderId] = useState('');
  const [rmaItems, setRmaItems] = useState([]);
  const [rmaNotes, setRmaNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Inspection panel state
  const [inspectingRma, setInspectingRma] = useState(null);
  const [inspectWarehouse, setInspectWarehouse] = useState('');
  const [inspectItems, setInspectItems] = useState([]);
  const [inspectNotes, setInspectNotes] = useState('');

  const [confirmState, setConfirmState] = useState(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const q = new URLSearchParams({ limit: '100' });
      if (statusFilter) q.set('status', statusFilter);

      const [rRes, oRes, wRes] = await Promise.all([
        api.get(`/returns?${q.toString()}`),
        canCreate ? api.get('/orders?limit=100').catch(() => ({ data: [] })) : Promise.resolve({ data: [] }),
        api.get('/warehouses?isActive=true&limit=100').catch(() => ({ data: { data: [] } })),
      ]);

      setReturns(rRes.data?.data || []);
      const ordersList = Array.isArray(oRes.data) ? oRes.data : (oRes.data?.data || []);
      setOrders(ordersList.filter((o) => o.status !== 'Cancelled'));
      setWarehouses(wRes.data?.data || []);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to load RMA returns');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, canCreate]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleOrderSelect = (orderId) => {
    setSelectedOrderId(orderId);
    const ord = orders.find((o) => o._id === orderId);
    if (!ord) {
      setRmaItems([]);
      return;
    }
    setRmaItems(
      (ord.items || []).map((it) => ({
        product: it.product?._id || it.product,
        productName: it.product?.name || it.product?.sku || String(it.product),
        maxQty: it.quantity,
        quantity: 0,
        unitPrice: it.wholesalePriceAtTime || 0,
        reason: 'DEFECTIVE',
      }))
    );
  };

  const handleCreateSubmit = async (e) => {
    e.preventDefault();
    const ord = orders.find((o) => o._id === selectedOrderId);
    const selectedLines = rmaItems.filter((it) => Number(it.quantity) > 0);
    if (!ord || selectedLines.length === 0) {
      toast.warning('Select an order and enter return quantity for at least one item');
      return;
    }

    setSubmitting(true);
    try {
      await api.post('/returns', {
        orderId: ord._id,
        retailerId: ord.retailer?._id || ord.retailer,
        items: selectedLines.map((it) => ({
          product: it.product,
          quantity: Number(it.quantity),
          unitPrice: Number(it.unitPrice),
          reason: it.reason,
        })),
        notes: rmaNotes,
      });
      toast.success('RMA Return Request submitted for Warehouse inspection!');
      setShowCreate(false);
      setSelectedOrderId('');
      setRmaItems([]);
      setRmaNotes('');
      loadData();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to submit RMA');
    } finally {
      setSubmitting(false);
    }
  };

  const openInspect = (rma) => {
    setInspectingRma(rma);
    setInspectWarehouse(rma.warehouse?._id || rma.warehouse || warehouses[0]?._id || '');
    setInspectNotes(rma.inspectionNotes || '');
    setInspectItems(
      (rma.items || []).map((it) => ({
        product: it.product?._id || it.product,
        name: it.product?.name || it.product?.sku || 'Item',
        quantity: it.quantity,
        reason: it.reason,
        disposition: it.disposition || 'QUARANTINE',
      }))
    );
  };

  const handleInspectSubmit = async (e) => {
    e.preventDefault();
    if (!inspectingRma) return;
    try {
      await api.put(`/returns/${inspectingRma._id}/inspect`, {
        warehouseId: inspectWarehouse || undefined,
        inspectionNotes: inspectNotes,
        items: inspectItems.map((it) => ({
          product: it.product,
          disposition: it.disposition,
        })),
      });
      toast.success(`RMA ${inspectingRma.rmaNumber} marked INSPECTED!`);
      setInspectingRma(null);
      loadData();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Inspection failed');
    }
  };

  const executeDecision = async () => {
    const state = confirmState;
    setConfirmState(null);
    if (!state) return;

    try {
      const res = await api.post(`/returns/${state.id}/${state.action}`, state.payload || {});
      toast.success(res.data?.message || `RMA ${state.action}d`);
      loadData();
    } catch (err) {
      toast.error(err.response?.data?.message || `Failed to ${state.action} RMA`);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 p-4 md:p-6 pb-20">
      <div className="max-w-7xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-black text-slate-900 flex items-center gap-2">
              <RotateCcw className="text-emerald-600" /> Returns & RMA Disposition Console
            </h1>
            <p className="text-sm text-slate-500">
              3-step RMA flow: Field Request &rarr; Warehouse Disposition (Restock / Quarantine / Scrap) &rarr; Manager Credit Note.
            </p>
          </div>
          <div className="flex gap-2">
            <button onClick={loadData} className="px-3 py-2 bg-white border border-slate-200 rounded-lg text-sm font-bold text-slate-700 flex items-center gap-1.5">
              <RefreshCw size={15} /> Refresh
            </button>
            {canCreate && (
              <button onClick={() => setShowCreate(!showCreate)} className="px-4 py-2 bg-emerald-600 text-white rounded-lg text-sm font-bold hover:bg-emerald-700 flex items-center gap-1.5">
                <Plus size={16} /> Raise RMA
              </button>
            )}
          </div>
        </div>

        {/* Create RMA Drawer */}
        {showCreate && (
          <form onSubmit={handleCreateSubmit} className="bg-white p-5 rounded-2xl border border-emerald-200 shadow-sm space-y-4">
            <h2 className="font-black text-slate-800 text-lg">Raise Return Request (RMA)</h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="text-xs font-bold uppercase text-slate-500">Original Order *</label>
                <select
                  required
                  value={selectedOrderId}
                  onChange={(e) => handleOrderSelect(e.target.value)}
                  className="mt-1 w-full p-2.5 border border-slate-200 rounded-lg text-sm bg-slate-50"
                >
                  <option value="">-- Select Order --</option>
                  {orders.map((o) => (
                    <option key={o._id} value={o._id}>
                      #{o._id.slice(-6).toUpperCase()} — {o.retailer?.shopName || 'Retailer'} (₹{o.netPayable}) [{o.status}]
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-xs font-bold uppercase text-slate-500">Notes</label>
                <input
                  type="text"
                  value={rmaNotes}
                  onChange={(e) => setRmaNotes(e.target.value)}
                  placeholder="Field rep return remarks"
                  className="mt-1 w-full p-2.5 border border-slate-200 rounded-lg text-sm"
                />
              </div>
            </div>

            {rmaItems.length > 0 && (
              <div className="space-y-2">
                <p className="text-xs font-bold uppercase text-slate-500">Select Quantities & Reason</p>
                {rmaItems.map((it, idx) => (
                  <div key={it.product} className="grid grid-cols-1 md:grid-cols-12 gap-2 items-center bg-slate-50 p-2.5 rounded-xl">
                    <div className="md:col-span-5 text-sm font-bold text-slate-800">
                      {it.productName} <span className="text-xs text-slate-400 font-normal">(Ordered: {it.maxQty} @ ₹{it.unitPrice})</span>
                    </div>
                    <div className="md:col-span-3">
                      <input
                        type="number"
                        min="0"
                        max={it.maxQty}
                        value={it.quantity}
                        onChange={(e) => setRmaItems(rmaItems.map((row, i) => (i === idx ? { ...row, quantity: e.target.value } : row)))}
                        className="w-full p-1.5 border border-slate-200 rounded-lg text-sm"
                        placeholder="Return Qty"
                      />
                    </div>
                    <div className="md:col-span-4">
                      <select
                        value={it.reason}
                        onChange={(e) => setRmaItems(rmaItems.map((row, i) => (i === idx ? { ...row, reason: e.target.value } : row)))}
                        className="w-full p-1.5 border border-slate-200 rounded-lg text-sm bg-white"
                      >
                        {RETURN_REASONS.map((r) => <option key={r} value={r}>{r}</option>)}
                      </select>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowCreate(false)} className="px-4 py-2 bg-slate-100 rounded-lg text-sm font-bold">Cancel</button>
              <button type="submit" disabled={submitting} className="px-5 py-2 bg-emerald-600 text-white rounded-lg text-sm font-bold disabled:opacity-60">
                {submitting ? 'Submitting...' : 'Submit RMA'}
              </button>
            </div>
          </form>
        )}

        {/* Warehouse Inspection Drawer */}
        {inspectingRma && (
          <form onSubmit={handleInspectSubmit} className="bg-white p-5 rounded-2xl border border-indigo-300 shadow-md space-y-4">
            <h2 className="font-black text-indigo-900 text-lg">
              Warehouse Disposition Inspection — {inspectingRma.rmaNumber}
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="text-xs font-bold uppercase text-slate-500">Receiving Warehouse</label>
                <select
                  value={inspectWarehouse}
                  onChange={(e) => setInspectWarehouse(e.target.value)}
                  className="mt-1 w-full p-2 border border-slate-200 rounded-lg text-sm bg-slate-50"
                >
                  {warehouses.map((w) => <option key={w._id} value={w._id}>{w.code} — {w.name}</option>)}
                </select>
              </div>
              <div>
                <label className="text-xs font-bold uppercase text-slate-500">Inspection Notes</label>
                <input
                  type="text"
                  value={inspectNotes}
                  onChange={(e) => setInspectNotes(e.target.value)}
                  placeholder="Condition verified at dock"
                  className="mt-1 w-full p-2 border border-slate-200 rounded-lg text-sm"
                />
              </div>
            </div>

            <div className="space-y-2">
              {inspectItems.map((it, idx) => (
                <div key={it.product} className="flex flex-wrap justify-between items-center gap-2 bg-slate-50 p-3 rounded-xl">
                  <div className="text-sm font-bold text-slate-800">
                    {it.name} &times; {it.quantity} <span className="text-xs text-slate-500">({it.reason})</span>
                  </div>
                  <select
                    value={it.disposition}
                    onChange={(e) => setInspectItems(inspectItems.map((row, i) => (i === idx ? { ...row, disposition: e.target.value } : row)))}
                    className="p-2 border border-indigo-200 rounded-lg text-xs font-bold bg-white"
                  >
                    {RETURN_DISPOSITIONS.map((d) => <option key={d} value={d}>{d}</option>)}
                  </select>
                </div>
              ))}
            </div>

            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setInspectingRma(null)} className="px-4 py-2 bg-slate-100 rounded-lg text-sm font-bold">Cancel</button>
              <button type="submit" className="px-5 py-2 bg-indigo-600 text-white rounded-lg text-sm font-bold">
                Complete Inspection
              </button>
            </div>
          </form>
        )}

        {/* Filter Pills */}
        <div className="flex flex-wrap gap-2">
          {['', 'REQUESTED', 'INSPECTED', 'SETTLED', 'REJECTED'].map((st) => (
            <button
              key={st || 'ALL'}
              onClick={() => setStatusFilter(st)}
              className={`px-3.5 py-1.5 rounded-full text-xs font-bold ${
                statusFilter === st ? 'bg-slate-900 text-white' : 'bg-white border border-slate-200 text-slate-600'
              }`}
            >
              {st || 'All RMAs'}
            </button>
          ))}
        </div>

        {/* RMA List */}
        <div className="space-y-3">
          {loading ? (
            <div className="bg-white p-8 rounded-2xl border border-slate-200 text-center text-slate-400">Loading RMAs...</div>
          ) : returns.length === 0 ? (
            <div className="bg-white p-8 rounded-2xl border border-slate-200 text-center text-slate-400">No RMA requests found.</div>
          ) : (
            returns.map((rma) => {
              const badge = getReturnStatusBadge(rma.status);
              return (
                <div key={rma._id} className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-3">
                  <div className="flex flex-wrap justify-between items-start gap-3">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono font-black text-slate-900">{rma.rmaNumber}</span>
                        <span className={`text-xs font-bold px-2.5 py-0.5 rounded-full ${badge.badgeClass}`}>
                          {badge.label}
                        </span>
                        {rma.creditNoteNumber && (
                          <span className="text-xs font-mono font-bold px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200">
                            {rma.creditNoteNumber}
                          </span>
                        )}
                      </div>
                      <p className="text-sm font-bold text-slate-700 mt-1">
                        {rma.retailer?.shopName || 'Retailer'} · Credit Value: ₹{Number(rma.creditNoteAmount || 0).toLocaleString()}
                      </p>
                      <p className="text-xs text-slate-400">
                        Raised by {rma.salesman?.username || 'Rep'} on {new Date(rma.createdAt).toLocaleDateString('en-IN')}
                        {rma.warehouse?.code ? ` · Warehouse: ${rma.warehouse.code}` : ''}
                      </p>
                    </div>

                    <div className="flex flex-wrap gap-2">
                      {canInspect && rma.status === 'REQUESTED' && (
                        <button
                          onClick={() => openInspect(rma)}
                          className="px-3.5 py-1.5 bg-indigo-600 text-white rounded-lg text-xs font-bold hover:bg-indigo-700 flex items-center gap-1"
                        >
                          <ClipboardCheck size={14} /> Inspect
                        </button>
                      )}
                      {canApprove && rma.status === 'INSPECTED' && (
                        <button
                          onClick={() => setConfirmState({
                            id: rma._id,
                            action: 'approve',
                            title: 'Approve RMA & Issue Credit Note',
                            message: `Approve ${rma.rmaNumber}? This atomically executes warehouse dispositions and deducts ₹${Number(rma.creditNoteAmount || 0).toLocaleString()} from ${rma.retailer?.shopName}'s balance.`,
                            variant: 'primary',
                          })}
                          className="px-3.5 py-1.5 bg-emerald-600 text-white rounded-lg text-xs font-bold hover:bg-emerald-700 flex items-center gap-1"
                        >
                          <CheckCircle2 size={14} /> Approve &amp; Credit Note
                        </button>
                      )}
                      {canApprove && ['REQUESTED', 'INSPECTED'].includes(rma.status) && (
                        <button
                          onClick={() => setConfirmState({
                            id: rma._id,
                            action: 'reject',
                            title: 'Reject Return Request',
                            message: `Reject ${rma.rmaNumber}? No stock or retailer balance adjustments will be posted.`,
                            payload: { rejectionReason: 'Rejected from RMA Console' },
                            variant: 'danger',
                          })}
                          className="px-3 py-1.5 bg-rose-50 text-rose-700 rounded-lg text-xs font-bold hover:bg-rose-100 flex items-center gap-1"
                        >
                          <XCircle size={14} /> Reject
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="bg-slate-50 rounded-xl p-3 divide-y divide-slate-200/70">
                    {(rma.items || []).map((it, idx) => (
                      <div key={idx} className="py-1.5 flex flex-wrap justify-between gap-2 text-xs">
                        <span className="font-bold text-slate-700">
                          {it.product?.sku} — {it.product?.name} &times; {it.quantity} @ ₹{it.unitPrice}
                        </span>
                        <div className="flex items-center gap-2">
                          <span className="px-2 py-0.5 rounded bg-slate-200 text-slate-700 font-bold">{it.reason}</span>
                          <span className={`px-2 py-0.5 rounded font-bold ${
                            it.disposition === 'RESTOCK' ? 'bg-emerald-100 text-emerald-700' :
                            it.disposition === 'SCRAP' ? 'bg-rose-100 text-rose-700' :
                            'bg-amber-100 text-amber-800'
                          }`}>
                            {it.disposition}
                          </span>
                        </div>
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
        title={confirmState?.title || 'Confirm RMA Decision'}
        message={confirmState?.message || ''}
        confirmLabel="Confirm"
        variant={confirmState?.variant || 'primary'}
        onConfirm={executeDecision}
        onCancel={() => setConfirmState(null)}
      />
    </div>
  );
};

export default ReturnRMAManager;
