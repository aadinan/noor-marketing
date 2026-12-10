import React, { useEffect, useState, useCallback } from 'react';
import { toast } from 'react-toastify';
import { Award, Plus, Gift, Loader2 } from 'lucide-react';
import api from '../api/axios';
import AppLayout from '../components/layout/AppLayout';
import ConfirmDialog from '../components/ConfirmDialog';
import {
  getLoyaltyTypeBadge,
  calculateLoyaltyPreviewPoints,
} from '../utils/portalLoyaltyHelper';

export default function LoyaltyManager() {
  const [entries, setEntries] = useState([]);
  const [retailers, setRetailers] = useState([]);
  const [loading, setLoading] = useState(true);

  const [retailerId, setRetailerId] = useState('');
  const [type, setType] = useState('EARN');
  const [points, setPoints] = useState('');
  const [reference, setReference] = useState('');
  const [description, setDescription] = useState('');
  const [calcOrderAmt, setCalcOrderAmt] = useState('');

  // Redemption state
  const [redeemRetailerId, setRedeemRetailerId] = useState('');
  const [redeemPoints, setRedeemPoints] = useState('');
  const [applyAsCreditNote, setApplyAsCreditNote] = useState(true);
  const [confirmRedeemOpen, setConfirmRedeemOpen] = useState(false);

  const loadLedger = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get('/loyalty/ledger?limit=150');
      setEntries(Array.isArray(res.data?.data) ? res.data.data : []);
      setRetailers(Array.isArray(res.data?.retailers) ? res.data.retailers : []);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to load loyalty ledger');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadLedger();
  }, [loadLedger]);

  const handleAdjustSubmit = async (e) => {
    e.preventDefault();
    if (!retailerId || !points) {
      toast.warning('Select a retailer and enter points.');
      return;
    }
    try {
      const res = await api.post('/loyalty/adjust', {
        retailerId,
        type,
        points: Number(points),
        reference,
        description,
      });
      toast.success(res.data?.message || 'Loyalty points updated');
      setPoints('');
      setReference('');
      setDescription('');
      loadLedger();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Adjustment failed');
    }
  };

  const confirmRedeem = async () => {
    setConfirmRedeemOpen(false);
    try {
      const res = await api.post('/loyalty/redeem', {
        retailerId: redeemRetailerId,
        points: Number(redeemPoints),
        applyAsCreditNote,
        rupeePerPoint: 1,
      });
      toast.success(res.data?.message || 'Points redeemed');
      setRedeemPoints('');
      loadLedger();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Redemption failed');
    }
  };

  const selectedRedeemRetailer = retailers.find((r) => String(r._id) === String(redeemRetailerId));

  return (
    <AppLayout title="Retailer Loyalty Program" breadcrumb={['Trade Schemes', 'Loyalty Program']}>
      <div className="max-w-7xl mx-auto space-y-6">
        {/* Header */}
        <div className="bg-white p-5 rounded-2xl border border-slate-200 flex items-center gap-3">
          <div className="w-11 h-11 rounded-xl bg-purple-600 text-white flex items-center justify-center">
            <Award size={22} />
          </div>
          <div>
            <h1 className="text-xl font-black text-slate-900">Channel Loyalty &amp; Point Redemption</h1>
            <p className="text-xs text-slate-500">
              Manually award, adjust, or redeem retailer loyalty points (1 pt = ₹1 AR credit-note offset with `$gte` balance guard).
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Manual Award / Adjust Form */}
          <form onSubmit={handleAdjustSubmit} className="bg-white p-5 rounded-2xl border border-slate-200 space-y-4 text-xs">
            <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Plus size={15} className="text-purple-600" /> Award / Adjust Points
            </h2>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-bold text-slate-500 mb-1">Retailer</label>
                <select
                  required
                  value={retailerId}
                  onChange={(e) => setRetailerId(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white"
                >
                  <option value="">-- Select Retailer --</option>
                  {retailers.map((r) => (
                    <option key={r._id} value={r._id}>
                      {r.shopName} ({r.loyaltyPoints || 0} pts)
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-bold text-slate-500 mb-1">Entry Type</label>
                <select
                  value={type}
                  onChange={(e) => setType(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white"
                >
                  <option value="EARN">EARN (Award Points)</option>
                  <option value="ADJUST">ADJUST (+ / - Manual)</option>
                  <option value="EXPIRE">EXPIRE (Deduct Points)</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-bold text-slate-500 mb-1">Points</label>
                <input
                  type="number"
                  required
                  value={points}
                  onChange={(e) => setPoints(e.target.value)}
                  placeholder="e.g. 250"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 font-mono font-bold"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-500 mb-1">Helper: Order Amt (₹) &rarr; 1pt/₹100</label>
                <div className="flex gap-1.5">
                  <input
                    type="number"
                    min="0"
                    value={calcOrderAmt}
                    onChange={(e) => setCalcOrderAmt(e.target.value)}
                    placeholder="e.g. 25000"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setPoints(String(calculateLoyaltyPreviewPoints({ orderAmount: calcOrderAmt })))}
                    className="px-2.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 font-bold"
                  >
                    Fill
                  </button>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <input
                type="text"
                value={reference}
                onChange={(e) => setReference(e.target.value)}
                placeholder="Order # / Campaign Ref"
                className="px-3 py-2 rounded-xl border border-slate-300"
              />
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Description"
                className="px-3 py-2 rounded-xl border border-slate-300"
              />
            </div>

            <button
              type="submit"
              className="w-full py-2.5 rounded-xl bg-purple-600 hover:bg-purple-700 text-white font-bold"
            >
              Post Loyalty Entry
            </button>
          </form>

          {/* Redeem Points Form */}
          <div className="bg-white p-5 rounded-2xl border border-slate-200 space-y-4 text-xs">
            <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Gift size={15} className="text-blue-600" /> Redeem Loyalty Points
            </h2>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-bold text-slate-500 mb-1">Retailer</label>
                <select
                  value={redeemRetailerId}
                  onChange={(e) => setRedeemRetailerId(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white"
                >
                  <option value="">-- Select Retailer --</option>
                  {retailers.map((r) => (
                    <option key={r._id} value={r._id}>
                      {r.shopName} ({r.loyaltyPoints || 0} pts)
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-bold text-slate-500 mb-1">Points to Redeem</label>
                <input
                  type="number"
                  min="1"
                  value={redeemPoints}
                  onChange={(e) => setRedeemPoints(e.target.value)}
                  placeholder="e.g. 100"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 font-mono font-bold"
                />
              </div>
            </div>

            {selectedRedeemRetailer && (
              <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 flex justify-between">
                <span>Available Points: <strong>{selectedRedeemRetailer.loyaltyPoints || 0} pts</strong></span>
                <span>Current AR Balance: <strong>₹{Number(selectedRedeemRetailer.outstandingBalance || 0).toLocaleString('en-IN')}</strong></span>
              </div>
            )}

            <label className="flex items-center gap-2 font-semibold text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={applyAsCreditNote}
                onChange={(e) => setApplyAsCreditNote(e.target.checked)}
              />
              Deduct redemption value (₹1/pt) from Retailer Outstanding Balance
            </label>

            <button
              type="button"
              disabled={!redeemRetailerId || !redeemPoints || Number(redeemPoints) <= 0}
              onClick={() => setConfirmRedeemOpen(true)}
              className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold disabled:opacity-50"
            >
              Redeem Points
            </button>
          </div>
        </div>

        {/* Immutable Ledger Table */}
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 font-bold text-sm text-slate-900">
            Loyalty Ledger Audit Trail
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 text-slate-500 uppercase font-bold">
                <tr>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">Retailer</th>
                  <th className="px-4 py-3">Type</th>
                  <th className="px-4 py-3">Description</th>
                  <th className="px-4 py-3 text-right">Points</th>
                  <th className="px-4 py-3 text-right">AR Offset</th>
                  <th className="px-4 py-3 text-right">Balance After</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-10 text-center text-slate-400">
                      <Loader2 size={16} className="animate-spin inline mr-2" /> Loading ledger...
                    </td>
                  </tr>
                ) : entries.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-10 text-center text-slate-400">No loyalty transactions recorded yet.</td>
                  </tr>
                ) : (
                  entries.map((entry) => {
                    const badge = getLoyaltyTypeBadge(entry.type);
                    return (
                      <tr key={entry._id}>
                        <td className="px-4 py-3 text-slate-600">
                          {new Date(entry.createdAt).toLocaleDateString('en-IN')}
                        </td>
                        <td className="px-4 py-3 font-bold text-slate-800">
                          {entry.retailer?.shopName || 'Retailer'}
                        </td>
                        <td className="px-4 py-3">
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${badge.className}`}>
                            {badge.label}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-slate-600">{entry.description}</td>
                        <td className={`px-4 py-3 text-right font-mono font-bold ${entry.points >= 0 ? 'text-emerald-700' : 'text-blue-700'}`}>
                          {entry.points >= 0 ? `+${entry.points}` : entry.points}
                        </td>
                        <td className="px-4 py-3 text-right font-mono">
                          {entry.creditAppliedAmount > 0 ? `₹${entry.creditAppliedAmount}` : '—'}
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-bold text-slate-900">
                          {entry.balanceAfter} pts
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
        isOpen={confirmRedeemOpen}
        title="Confirm Loyalty Point Redemption"
        message={`Redeem ${redeemPoints} point(s) for ${selectedRedeemRetailer?.shopName || 'retailer'}${
          applyAsCreditNote ? ` and deduct ₹${Number(redeemPoints || 0)} from outstanding balance` : ''
        }?`}
        confirmLabel="Confirm Redemption"
        onConfirm={confirmRedeem}
        onCancel={() => setConfirmRedeemOpen(false)}
      />
    </AppLayout>
  );
}
