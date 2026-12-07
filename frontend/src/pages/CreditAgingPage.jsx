import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../api/axios';
import { toast } from 'react-toastify';
import {
  ArrowLeft,
  AlertTriangle,
  Send,
  ExternalLink,
  RefreshCw,
  Loader2,
  CheckSquare,
  Square,
  ShieldAlert,
} from 'lucide-react';
import ConfirmDialog from '../components/ConfirmDialog';

const BUCKETS = ['ALL', '90+', '61-90', '31-60', '0-30'];

const CreditAgingPage = () => {
  const navigate = useNavigate();
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [activeBucket, setActiveBucket] = useState('ALL');
  const [selectedIds, setSelectedIds] = useState([]);
  const [sending, setSending] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let active = true;
    const loadAging = async () => {
      setLoading(true);
      try {
        const res = await api.get('/credit/aging-report');
        if (active) {
          setReport(res.data);
        }
      } catch {
        if (active) {
          toast.error('Failed to load credit aging report');
          setReport({
            summary: {
              days0to30: 0,
              days31to60: 0,
              days61to90: 0,
              days90plus: 0,
              totalOutstanding: 0,
              overdueCount: 0,
              criticalCount: 0,
            },
            retailers: [],
          });
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    loadAging();
    return () => { active = false; };
  }, [reloadKey]);

  const summary = report?.summary || {};
  const retailers = report?.retailers || [];
  const filteredRetailers =
    activeBucket === 'ALL'
      ? retailers
      : retailers.filter((r) => r.bucket === activeBucket);

  const toggleSelect = (id) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const toggleSelectAll = () => {
    if (selectedIds.length === filteredRetailers.length && filteredRetailers.length > 0) {
      setSelectedIds([]);
    } else {
      setSelectedIds(filteredRetailers.map((r) => r._id));
    }
  };

  const executeBulkReminders = async () => {
    setConfirmOpen(false);
    setSending(true);
    try {
      const payload =
        selectedIds.length > 0 ? { retailerIds: selectedIds } : { minDaysOverdue: 1 };
      const res = await api.post('/credit/send-reminders', payload);
      if (res.data?.cloudConfigured) {
        toast.success(res.data.message);
      } else {
        toast.info(res.data?.message || 'Reminder links ready.');
      }
      setSelectedIds([]);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to send reminders');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 pb-16">
      <div className="bg-white border-b border-slate-200 px-6 py-4 sticky top-0 z-20 shadow-xs">
        <div className="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => navigate(-1)}
              className="p-2 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50"
              aria-label="Go back"
            >
              <ArrowLeft size={18} />
            </button>
            <div>
              <h1 className="text-xl font-black text-slate-900">Overdue Credit Aging & Reminders</h1>
              <p className="text-xs text-slate-500">
                {summary.overdueCount || 0} overdue shops · Total Market Debt ₹{(summary.totalOutstanding || 0).toLocaleString('en-IN')}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setReloadKey((k) => k + 1)}
              className="p-2.5 rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
              aria-label="Refresh aging report"
            >
              <RefreshCw size={16} />
            </button>
            <button
              type="button"
              disabled={sending || filteredRetailers.length === 0}
              onClick={() => setConfirmOpen(true)}
              className="px-4 py-2.5 rounded-xl bg-green-600 hover:bg-green-700 text-white text-xs font-bold flex items-center gap-2 transition disabled:opacity-50"
            >
              {sending ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
              {selectedIds.length > 0
                ? `Send WhatsApp Reminders (${selectedIds.length})`
                : 'Remind All Overdue'}
            </button>
          </div>
        </div>
      </div>

      <div className="max-w-6xl mx-auto p-6 space-y-6">
        {/* 4 Aging Bucket Cards */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white p-5 rounded-2xl border border-emerald-200 shadow-xs">
            <p className="text-xs font-bold uppercase text-emerald-600">0-30 Days (Current)</p>
            <p className="text-2xl font-black text-slate-900 mt-1">
              ₹{(summary.days0to30 || 0).toLocaleString('en-IN')}
            </p>
          </div>
          <div className="bg-white p-5 rounded-2xl border border-amber-200 shadow-xs">
            <p className="text-xs font-bold uppercase text-amber-600">31-60 Days (Watch)</p>
            <p className="text-2xl font-black text-amber-700 mt-1">
              ₹{(summary.days31to60 || 0).toLocaleString('en-IN')}
            </p>
          </div>
          <div className="bg-white p-5 rounded-2xl border border-orange-200 shadow-xs">
            <p className="text-xs font-bold uppercase text-orange-600">61-90 Days (High)</p>
            <p className="text-2xl font-black text-orange-700 mt-1">
              ₹{(summary.days61to90 || 0).toLocaleString('en-IN')}
            </p>
          </div>
          <div className="bg-white p-5 rounded-2xl border border-red-200 shadow-xs">
            <p className="text-xs font-bold uppercase text-red-600 flex items-center gap-1">
              <AlertTriangle size={14} /> 90+ Days (Critical)
            </p>
            <p className="text-2xl font-black text-red-600 mt-1">
              ₹{(summary.days90plus || 0).toLocaleString('en-IN')}
            </p>
          </div>
        </div>

        {/* Bucket Filter Pills */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex gap-2 overflow-x-auto pb-1">
            {BUCKETS.map((bucket) => (
              <button
                key={bucket}
                type="button"
                onClick={() => {
                  setActiveBucket(bucket);
                  setSelectedIds([]);
                }}
                className={`px-3.5 py-1.5 rounded-xl text-xs font-bold border transition ${
                  activeBucket === bucket
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                }`}
              >
                {bucket === 'ALL' ? `All (${retailers.length})` : `${bucket} Days`}
              </button>
            ))}
          </div>

          {filteredRetailers.length > 0 && (
            <button
              type="button"
              onClick={toggleSelectAll}
              className="text-xs font-bold text-blue-600 hover:underline flex items-center gap-1.5"
            >
              {selectedIds.length === filteredRetailers.length ? (
                <CheckSquare size={14} />
              ) : (
                <Square size={14} />
              )}
              {selectedIds.length === filteredRetailers.length ? 'Clear Selection' : 'Select All Visible'}
            </button>
          )}
        </div>

        {/* Retailers Table */}
        <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
          {loading ? (
            <div className="py-16 text-center text-slate-500">
              <Loader2 className="animate-spin mx-auto mb-2" size={28} />
              <p className="text-sm font-medium">Calculating aging ledger...</p>
            </div>
          ) : filteredRetailers.length === 0 ? (
            <div className="py-14 text-center text-slate-400">
              <ShieldAlert size={36} className="mx-auto mb-2 opacity-40" />
              <p className="font-bold text-slate-600">No outstanding receivables in this aging bucket.</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 text-xs uppercase font-bold text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-3 w-10"></th>
                    <th className="px-4 py-3">Retailer</th>
                    <th className="px-4 py-3 text-right">Outstanding</th>
                    <th className="px-4 py-3 text-center">Age / Overdue</th>
                    <th className="px-4 py-3 text-center">Severity</th>
                    <th className="px-4 py-3 text-right">WhatsApp</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredRetailers.map((row) => {
                    const isSelected = selectedIds.includes(row._id);
                    const severityColor =
                      row.severity === 'Critical'
                        ? 'bg-red-50 text-red-700 border-red-200'
                        : row.severity === 'High'
                          ? 'bg-orange-50 text-orange-700 border-orange-200'
                          : row.severity === 'Watch'
                            ? 'bg-amber-50 text-amber-700 border-amber-200'
                            : 'bg-emerald-50 text-emerald-700 border-emerald-200';

                    return (
                      <tr key={row._id} className="hover:bg-slate-50 transition">
                        <td className="px-4 py-3">
                          <button
                            type="button"
                            onClick={() => toggleSelect(row._id)}
                            className="text-slate-500 hover:text-blue-600"
                            aria-label={`Select ${row.shopName}`}
                          >
                            {isSelected ? <CheckSquare size={18} className="text-blue-600" /> : <Square size={18} />}
                          </button>
                        </td>
                        <td className="px-4 py-3">
                          <button
                            type="button"
                            onClick={() => navigate(`/retailers/${row._id}`)}
                            className="text-left hover:underline"
                          >
                            <p className="font-bold text-slate-900">{row.shopName}</p>
                            <p className="text-xs text-slate-500">
                              {row.ownerName} · {row.phoneNumber}
                            </p>
                          </button>
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-bold text-slate-900">
                          ₹{row.outstandingBalance.toLocaleString('en-IN')}
                          <p className="text-[10px] text-slate-400 font-sans">
                            Limit: ₹{row.creditLimit.toLocaleString('en-IN')}
                          </p>
                        </td>
                        <td className="px-4 py-3 text-center">
                          <p className="font-mono font-bold text-slate-800">{row.daysOutstanding}d</p>
                          <p className="text-[10px] text-red-500 font-bold">
                            {row.daysOverdue > 0 ? `+${row.daysOverdue}d overdue` : 'Within terms'}
                          </p>
                        </td>
                        <td className="px-4 py-3 text-center">
                          <span className={`text-[10px] px-2.5 py-1 rounded-full font-bold border ${severityColor}`}>
                            {row.severity} ({row.bucket})
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <a
                            href={row.whatsappUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-bold bg-green-50 text-green-700 hover:bg-green-100 border border-green-200 transition"
                          >
                            <ExternalLink size={12} /> Remind
                          </a>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      <ConfirmDialog
        isOpen={confirmOpen}
        title="Dispatch Payment Reminders"
        message={
          selectedIds.length > 0
            ? `Send WhatsApp payment reminders to ${selectedIds.length} selected retailer(s)?`
            : 'Send WhatsApp payment reminders to all overdue retailers?'
        }
        confirmLabel="Send Reminders"
        variant="primary"
        onConfirm={executeBulkReminders}
        onCancel={() => setConfirmOpen(false)}
      />
    </div>
  );
};

export default CreditAgingPage;
