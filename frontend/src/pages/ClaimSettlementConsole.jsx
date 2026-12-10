import React, { useEffect, useState, useCallback } from 'react';
import { toast } from 'react-toastify';
import {
  FileCheck2,
  PlusCircle,
  CheckCircle2,
  XCircle,
  Search,
  Loader2,
  X,
} from 'lucide-react';
import api from '../api/axios';
import AppLayout from '../components/layout/AppLayout';
import ConfirmDialog from '../components/ConfirmDialog';
import { getClaimStatusBadge } from '../utils/portalLoyaltyHelper';

export default function ClaimSettlementConsole() {
  const [claims, setClaims] = useState([]);
  const [schemes, setSchemes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('ALL');

  const [schemeId, setSchemeId] = useState('');
  const [brand, setBrand] = useState('');
  const [periodFrom, setPeriodFrom] = useState(() => {
    const d = new Date();
    d.setDate(1);
    return d.toISOString().slice(0, 10);
  });
  const [periodTo, setPeriodTo] = useState(() => new Date().toISOString().slice(0, 10));
  const [notes, setNotes] = useState('');
  const [preview, setPreview] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  const [settleTarget, setSettleTarget] = useState(null);
  const [approvedAmount, setApprovedAmount] = useState('');
  const [settlementNoteNumber, setSettlementNoteNumber] = useState('');
  const [rejectTarget, setRejectTarget] = useState(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [claimsRes, schemesRes] = await Promise.all([
        api.get(`/claims?status=${encodeURIComponent(statusFilter)}&limit=100`),
        api.get('/schemes?limit=200'),
      ]);
      setClaims(Array.isArray(claimsRes.data?.data) ? claimsRes.data.data : []);
      const sList = Array.isArray(schemesRes.data?.data) ? schemesRes.data.data : Array.isArray(schemesRes.data) ? schemesRes.data : [];
      setSchemes(sList);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to load scheme claims');
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handlePreview = async () => {
    if (!schemeId) {
      toast.warning('Select a Trade Scheme first.');
      return;
    }
    try {
      const res = await api.post('/claims/preview', { schemeId, periodFrom, periodTo });
      setPreview(res.data?.data || null);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Preview failed');
    }
  };

  const handleSubmitClaim = async (e) => {
    e.preventDefault();
    if (!schemeId) {
      toast.warning('Select a Trade Scheme.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.post('/claims', {
        schemeId,
        brand,
        periodFrom,
        periodTo,
        notes,
      });
      toast.success(res.data?.message || 'Claim submitted');
      setPreview(null);
      setBrand('');
      setNotes('');
      loadData();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Claim submission failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSettleSubmit = async (e) => {
    e.preventDefault();
    if (!settleTarget) return;
    try {
      const res = await api.post(`/claims/${settleTarget._id}/settle`, {
        approvedAmount: approvedAmount === '' ? settleTarget.claimedAmount : Number(approvedAmount),
        settlementNoteNumber,
      });
      toast.success(res.data?.message || 'Claim settled');
      setSettleTarget(null);
      setApprovedAmount('');
      setSettlementNoteNumber('');
      loadData();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Settlement failed');
    }
  };

  const handleRejectConfirm = async (reason) => {
    const target = rejectTarget;
    setRejectTarget(null);
    if (!target) return;
    try {
      const res = await api.post(`/claims/${target._id}/reject`, { reason });
      toast.success(res.data?.message || 'Claim rejected');
      loadData();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Reject failed');
    }
  };

  return (
    <AppLayout title="Brand Scheme Claims" breadcrumb={['Trade Schemes', 'Claim Settlements']}>
      <div className="max-w-7xl mx-auto space-y-6">
        {/* Header */}
        <div className="bg-white p-5 rounded-2xl border border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-xl bg-amber-600 text-white flex items-center justify-center">
              <FileCheck2 size={22} />
            </div>
            <div>
              <h1 className="text-xl font-black text-slate-900">Scheme Claim Settlement Console</h1>
              <p className="text-xs text-slate-500">
                Compile secondary pass-through scheme claims and record brand Credit/Debit Note settlements (`SUBMITTED` &rarr; `SETTLED`).
              </p>
            </div>
          </div>

          <div className="flex gap-1 bg-slate-100 p-1 rounded-xl">
            {['ALL', 'SUBMITTED', 'SETTLED', 'REJECTED'].map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition ${
                  statusFilter === st ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500'
                }`}
              >
                {st}
              </button>
            ))}
          </div>
        </div>

        {/* Compile Claim Card */}
        <form onSubmit={handleSubmitClaim} className="bg-white p-5 rounded-2xl border border-slate-200 space-y-4">
          <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <PlusCircle size={16} className="text-amber-600" /> Compile Secondary Scheme Claim
          </h2>

          <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
            <div className="md:col-span-2">
              <label className="block text-[11px] font-bold text-slate-500 mb-1">Trade Scheme</label>
              <select
                required
                value={schemeId}
                onChange={(e) => { setSchemeId(e.target.value); setPreview(null); }}
                className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 bg-white"
              >
                <option value="">-- Select Scheme --</option>
                {schemes.map((s) => (
                  <option key={s._id} value={s._id}>
                    {s.name} ({s.type})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-500 mb-1">Brand / Principal</label>
              <input
                type="text"
                value={brand}
                onChange={(e) => setBrand(e.target.value)}
                placeholder="e.g. Wipro / Finolex"
                className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-500 mb-1">Period From</label>
              <input
                type="date"
                required
                value={periodFrom}
                onChange={(e) => setPeriodFrom(e.target.value)}
                className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-500 mb-1">Period To</label>
              <input
                type="date"
                required
                value={periodTo}
                onChange={(e) => setPeriodTo(e.target.value)}
                className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Optional claim remarks..."
              className="flex-1 min-w-[220px] px-3 py-2 text-xs rounded-xl border border-slate-300"
            />
            <div className="flex gap-2">
              <button
                type="button"
                onClick={handlePreview}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-slate-100 text-slate-700 hover:bg-slate-200 flex items-center gap-1.5"
              >
                <Search size={14} /> Preview Orders
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-5 py-2 rounded-xl text-xs font-bold bg-amber-600 hover:bg-amber-700 text-white disabled:opacity-50"
              >
                {submitting ? 'Submitting...' : 'Submit Claim'}
              </button>
            </div>
          </div>

          {preview && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-900 flex flex-wrap justify-between gap-2">
              <span>
                Qualifying Orders: <strong>{preview.orderCount}</strong>
              </span>
              <span>
                Compiled Claim Amount: <strong>₹{Number(preview.claimedAmount || 0).toLocaleString('en-IN')}</strong>
              </span>
            </div>
          )}
        </form>

        {/* Claims Table */}
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 text-slate-500 uppercase font-bold">
                <tr>
                  <th className="px-4 py-3">Claim #</th>
                  <th className="px-4 py-3">Scheme / Brand</th>
                  <th className="px-4 py-3">Period</th>
                  <th className="px-4 py-3 text-right">Orders</th>
                  <th className="px-4 py-3 text-right">Claimed</th>
                  <th className="px-4 py-3 text-right">Approved</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-10 text-center text-slate-400">
                      <Loader2 size={18} className="animate-spin inline mr-2" /> Loading claims...
                    </td>
                  </tr>
                ) : claims.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-10 text-center text-slate-400">
                      No claims found for the selected filter.
                    </td>
                  </tr>
                ) : (
                  claims.map((c) => {
                    const badge = getClaimStatusBadge(c.status);
                    return (
                      <tr key={c._id}>
                        <td className="px-4 py-3 font-mono font-bold text-slate-900">{c.claimNumber}</td>
                        <td className="px-4 py-3">
                          <p className="font-bold text-slate-800">{c.schemeId?.name || c.schemeName}</p>
                          {c.brand && <p className="text-[11px] text-slate-500">{c.brand}</p>}
                        </td>
                        <td className="px-4 py-3 text-slate-600">
                          {new Date(c.periodFrom).toLocaleDateString('en-IN')} – {new Date(c.periodTo).toLocaleDateString('en-IN')}
                        </td>
                        <td className="px-4 py-3 text-right font-mono">{c.orderCount}</td>
                        <td className="px-4 py-3 text-right font-mono font-bold">
                          ₹{Number(c.claimedAmount || 0).toLocaleString('en-IN')}
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-bold text-emerald-700">
                          {c.status === 'SETTLED' ? `₹${Number(c.approvedAmount || 0).toLocaleString('en-IN')}` : '—'}
                          {c.settlementNoteNumber && (
                            <p className="text-[10px] font-mono text-slate-400">{c.settlementNoteNumber}</p>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold ${badge.className}`}>
                            {badge.label}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right">
                          {c.status === 'SUBMITTED' ? (
                            <div className="inline-flex gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setSettleTarget(c);
                                  setApprovedAmount(String(c.claimedAmount || 0));
                                  setSettlementNoteNumber(`CN-${c.claimNumber}`);
                                }}
                                className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 font-bold text-[11px] inline-flex items-center gap-1"
                              >
                                <CheckCircle2 size={12} /> Settle
                              </button>
                              <button
                                type="button"
                                onClick={() => setRejectTarget(c)}
                                className="px-2.5 py-1 rounded-lg bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100 font-bold text-[11px] inline-flex items-center gap-1"
                              >
                                <XCircle size={12} /> Reject
                              </button>
                            </div>
                          ) : (
                            <span className="text-[11px] text-slate-400">Closed</span>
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

      {/* Settle Modal */}
      {settleTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4" role="dialog" aria-modal="true">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-md overflow-hidden">
            <div className="flex justify-between items-center px-5 py-4 border-b border-slate-100">
              <h3 className="font-bold text-slate-900">Settle Claim {settleTarget.claimNumber}</h3>
              <button type="button" onClick={() => setSettleTarget(null)} className="text-slate-400 hover:text-slate-600">
                <X size={18} />
              </button>
            </div>
            <form onSubmit={handleSettleSubmit} className="p-5 space-y-4 text-xs">
              <div>
                <label className="block font-bold text-slate-500 uppercase mb-1">Approved Amount (₹)</label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  required
                  value={approvedAmount}
                  onChange={(e) => setApprovedAmount(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono font-bold"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-500 uppercase mb-1">Credit / Debit Note Number</label>
                <input
                  type="text"
                  required
                  value={settlementNoteNumber}
                  onChange={(e) => setSettlementNoteNumber(e.target.value.toUpperCase())}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono uppercase"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setSettleTarget(null)}
                  className="px-4 py-2 rounded-xl font-bold bg-slate-100 text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl font-bold bg-emerald-600 text-white hover:bg-emerald-700"
                >
                  Confirm Settlement
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmDialog
        isOpen={Boolean(rejectTarget)}
        title={`Reject Claim ${rejectTarget?.claimNumber || ''}`}
        message="Provide the rejection reason for this brand scheme claim."
        confirmLabel="Reject Claim"
        variant="danger"
        requireInput
        inputLabel="Rejection Reason"
        inputPlaceholder="e.g. Expired brand campaign window"
        onConfirm={handleRejectConfirm}
        onCancel={() => setRejectTarget(null)}
      />
    </AppLayout>
  );
}
