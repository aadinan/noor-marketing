import React, { useState, useEffect } from 'react';
import api from '../api/axios';
import { toast } from 'react-toastify';
import {
  Users,
  UserPlus,
  Shield,
  LogOut,
  Loader2,
  X,
  AlertTriangle,
  Eye,
  CheckCircle2,
  XCircle,
  GitCompare,
  Clock,
  MapPin,
  RefreshCw,
  Gift,
  Tags,
  FileCheck2,
  Award,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import ConfirmDialog from '../components/ConfirmDialog';

const formatDiffValue = (value) => {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
};

const AdminDashboard = () => {
  const navigate = useNavigate();
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [kpis, setKpis] = useState(null);
  const [auditLogs, setAuditLogs] = useState([]);
  const [auditFilter, setAuditFilter] = useState('ALL');
  const [selectedAuditLog, setSelectedAuditLog] = useState(null);
  const [exceptions, setExceptions] = useState([]);
  const [exceptionFilter, setExceptionFilter] = useState('PENDING_REVIEW');
  const [reconcileDialog, setReconcileDialog] = useState({ id: null, action: null, productName: '' });
  const [activeView, setActiveView] = useState('users'); // 'users' | 'audit' | 'exceptions' | 'sync'
  const [pendingDeleteUserId, setPendingDeleteUserId] = useState(null);

  const [formData, setFormData] = useState({
    username: '', password: '', role: 'Salesman', retailerId: '', email: '', phone: ''
  });
  const [retailerOptions, setRetailerOptions] = useState([]);

  const fetchUsers = async () => {
    try {
      const res = await api.get('/users');
      setUsers(Array.isArray(res.data) ? res.data : (res.data.data || []));
    } catch {
      toast.error("Failed to load users");
    } finally {
      setLoading(false);
    }
  };

  const refreshAuditAndExceptions = async () => {
    const results = await Promise.allSettled([
      api.get('/users/audit-logs'),
      api.get('/inventory/exceptions'),
    ]);
    if (results[0].status === 'fulfilled') {
      setAuditLogs(Array.isArray(results[0].value.data) ? results[0].value.data : []);
    } else {
      toast.error('Failed to refresh audit logs');
    }
    if (results[1].status === 'fulfilled') {
      setExceptions(Array.isArray(results[1].value.data?.data) ? results[1].value.data.data : []);
    } else {
      toast.error('Failed to refresh stock exceptions');
    }
  };

  useEffect(() => {
    let active = true;
    const loadInitial = async () => {
      try {
        const res = await api.get('/users');
        if (active) setUsers(Array.isArray(res.data) ? res.data : (res.data.data || []));
      } catch {
        if (active) toast.error("Failed to load users");
      } finally {
        if (active) setLoading(false);
      }

      const secondary = await Promise.allSettled([
        api.get('/dashboard/admin'),
        api.get('/users/audit-logs'),
        api.get('/inventory/exceptions'),
      ]);
      if (!active) return;

      let failedCount = 0;
      if (secondary[0].status === 'fulfilled' && secondary[0].value.data?.today) {
        setKpis(secondary[0].value.data.today);
      } else {
        failedCount += 1;
      }
      if (secondary[1].status === 'fulfilled') {
        setAuditLogs(Array.isArray(secondary[1].value.data) ? secondary[1].value.data : []);
      } else {
        failedCount += 1;
      }
      if (secondary[2].status === 'fulfilled') {
        setExceptions(Array.isArray(secondary[2].value.data?.data) ? secondary[2].value.data.data : []);
      } else {
        failedCount += 1;
      }
      if (failedCount > 0) {
        toast.warning(`Some admin widgets failed to load (${failedCount}). Refresh to retry.`);
      }
    };
    loadInitial();
    return () => { active = false; };
  }, []);

  const getSyncStatusBadge = (user) => {
    if (!user.lastLogin) return { color: 'bg-slate-700 border-slate-600', dot: 'bg-slate-500', label: 'Never Logged In', text: 'text-slate-400' };
    const lastSync = new Date(user.lastLogin);
    const today = new Date();
    const isToday = lastSync.toDateString() === today.toDateString();
    const hoursDiff = (today - lastSync) / (1000 * 60 * 60);
    if (isToday) return { color: 'bg-emerald-900/30 border-emerald-700/50', dot: 'bg-emerald-400', label: 'Active Today', text: 'text-emerald-400' };
    if (hoursDiff < 48) return { color: 'bg-yellow-900/20 border-yellow-700/30', dot: 'bg-yellow-400', label: 'Yesterday', text: 'text-yellow-400' };
    return { color: 'bg-red-900/20 border-red-700/30', dot: 'bg-red-500', label: `${Math.floor(hoursDiff/24)}d ago`, text: 'text-red-400' };
  };

  const handleLogout = () => {
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    navigate('/');
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const payload = {
        username: formData.username,
        password: formData.password,
        role: formData.role,
        ...(formData.role === 'Retailer' && formData.retailerId ? { retailerId: formData.retailerId } : {}),
      };
      await api.post('/users', payload);
      toast.success("User created successfully");
      setShowForm(false);
      setFormData({ username: '', password: '', role: 'Salesman', retailerId: '', email: '', phone: '' });
      fetchUsers();
    } catch (err) {
      toast.error(err.response?.data?.message || "Creation failed");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = (userId) => {
    setPendingDeleteUserId(userId);
  };

  const confirmDeleteUser = async () => {
    const userId = pendingDeleteUserId;
    setPendingDeleteUserId(null);
    if (!userId) return;
    try {
      await api.delete(`/users/${userId}`);
      toast.success('User removed');
      fetchUsers();
      refreshAuditAndExceptions();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Delete failed');
    }
  };

  const confirmReconcileException = async (resolutionNotes) => {
    const { id, action } = reconcileDialog;
    setReconcileDialog({ id: null, action: null, productName: '' });
    if (!id || !action) return;
    try {
      const res = await api.put(`/inventory/exceptions/${id}/reconcile`, {
        action,
        resolutionNotes: typeof resolutionNotes === 'string' ? resolutionNotes : '',
      });
      toast.success(res.data?.message || 'Stock exception updated');
      refreshAuditAndExceptions();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Reconciliation failed');
    }
  };

  const pendingExceptionCount = exceptions.filter((e) => e.status === 'PENDING_REVIEW').length;
  const uniqueAuditActions = ['ALL', ...Array.from(new Set(auditLogs.map((l) => l.action).filter(Boolean)))];
  const filteredAuditLogs = auditFilter === 'ALL'
    ? auditLogs
    : auditLogs.filter((l) => l.action === auditFilter);
  const filteredExceptions = exceptionFilter === 'ALL'
    ? exceptions
    : exceptions.filter((e) => e.status === exceptionFilter);

  return (
    <div className="flex h-screen bg-slate-950 text-slate-100 font-sans">
      {/* Sidebar */}
      <div className="w-64 bg-slate-900 border-r border-slate-800 p-6 flex flex-col justify-between hidden md:flex">
        <div>
          <h2 className="text-2xl font-black mb-8 text-indigo-500 tracking-tighter flex items-center gap-2">
            <Shield size={24} /> ROOT
          </h2>
          <nav className="space-y-3">
            <button onClick={() => setActiveView('users')} className={`flex items-center gap-3 w-full p-3 rounded-xl transition ${activeView === 'users' ? 'bg-indigo-600/10 text-indigo-400 border border-indigo-600/20 font-bold' : 'hover:bg-slate-800 text-slate-400'}`}>
              <Users size={20} /> User Management
            </button>
            <button onClick={() => setActiveView('audit')} className={`flex items-center gap-3 w-full p-3 rounded-xl transition ${activeView === 'audit' ? 'bg-indigo-600/10 text-indigo-400 border border-indigo-600/20 font-bold' : 'hover:bg-slate-800 text-slate-400'}`}>
              <GitCompare size={20} /> Audit Diff Logs
            </button>
            <button onClick={() => setActiveView('exceptions')} className={`flex items-center justify-between w-full p-3 rounded-xl transition ${activeView === 'exceptions' ? 'bg-indigo-600/10 text-indigo-400 border border-indigo-600/20 font-bold' : 'hover:bg-slate-800 text-slate-400'}`}>
              <span className="flex items-center gap-3"><AlertTriangle size={20} /> Stock Exceptions</span>
              {pendingExceptionCount > 0 && (
                <span className="px-2 py-0.5 text-[10px] font-black rounded-full bg-amber-500 text-slate-950">
                  {pendingExceptionCount}
                </span>
              )}
            </button>
            <button onClick={() => setActiveView('sync')} className={`flex items-center gap-3 w-full p-3 rounded-xl transition ${activeView === 'sync' ? 'bg-indigo-600/10 text-indigo-400 border border-indigo-600/20 font-bold' : 'hover:bg-slate-800 text-slate-400'}`}>
              <Users size={20} /> Staff Sync Map
            </button>
            <div className="pt-4 mt-4 border-t border-slate-800 space-y-2">
              <button onClick={() => navigate('/credit-aging')} className="flex items-center gap-3 w-full p-2.5 rounded-xl hover:bg-slate-800 text-slate-400 text-sm transition">
                <Clock size={18} className="text-red-400" /> Credit Aging
              </button>
              <button onClick={() => navigate('/vyapar-sync')} className="flex items-center gap-3 w-full p-2.5 rounded-xl hover:bg-slate-800 text-slate-400 text-sm transition">
                <RefreshCw size={18} className="text-emerald-400" /> Vyapar Sync Console
              </button>
              <button onClick={() => navigate('/rate-sheets')} className="flex items-center gap-3 w-full p-2.5 rounded-xl hover:bg-slate-800 text-slate-400 text-sm transition">
                <Tags size={18} className="text-indigo-400" /> Rate Sheets
              </button>
              <button onClick={() => navigate('/schemes')} className="flex items-center gap-3 w-full p-2.5 rounded-xl hover:bg-slate-800 text-slate-400 text-sm transition">
                <Gift size={18} className="text-pink-400" /> Trade Schemes
              </button>
              <button onClick={() => navigate('/claims')} className="flex items-center gap-3 w-full p-2.5 rounded-xl hover:bg-slate-800 text-slate-400 text-sm transition">
                <FileCheck2 size={18} className="text-amber-400" /> Scheme Claims
              </button>
              <button onClick={() => navigate('/loyalty')} className="flex items-center gap-3 w-full p-2.5 rounded-xl hover:bg-slate-800 text-slate-400 text-sm transition">
                <Award size={18} className="text-purple-400" /> Loyalty Program
              </button>
              <button onClick={() => navigate('/beats')} className="flex items-center gap-3 w-full p-2.5 rounded-xl hover:bg-slate-800 text-slate-400 text-sm transition">
                <MapPin size={18} className="text-emerald-400" /> Field Beats
              </button>
            </div>
          </nav>
        </div>
        <button onClick={handleLogout} className="flex items-center gap-3 w-full p-3 hover:bg-red-900/20 text-red-500 rounded-xl transition font-bold">
          <LogOut size={20} /> Secure Logout
        </button>
      </div>

      {/* Main Content */}
      <div className="flex-1 overflow-y-auto p-6 md:p-10 relative">

        {/* Header */}
        <header className="flex justify-between items-center mb-8 border-b border-slate-800 pb-6">
          <div>
            <h1 className="text-3xl font-black tracking-tight text-white">System Access Control</h1>
            <p className="text-slate-400">Manage organizational roles and permissions</p>
          </div>
          <button
            onClick={() => setShowForm(true)}
            className="bg-indigo-600 hover:bg-indigo-500 text-white px-6 py-3 rounded-xl font-bold flex items-center gap-2 transition shadow-lg shadow-indigo-900/50"
          >
            <UserPlus size={20} /> Provision User
          </button>
        </header>

        {/* KPI CARDS */}
        {kpis && activeView !== 'audit' && (
          <div className="grid grid-cols-3 gap-4 mb-8">
            <div className="bg-slate-800 border border-slate-700 rounded-2xl p-4">
              <p className="text-xs text-slate-400 uppercase font-bold mb-1">Today Revenue</p>
              <p className="text-2xl font-black text-white">₹{kpis.revenue?.toLocaleString() || 0}</p>
            </div>
            <div className="bg-slate-800 border border-slate-700 rounded-2xl p-4">
              <p className="text-xs text-slate-400 uppercase font-bold mb-1">Collected</p>
              <p className="text-2xl font-black text-green-400">₹{kpis.collected?.toLocaleString() || 0}</p>
            </div>
            <div className="bg-slate-800 border border-slate-700 rounded-2xl p-4">
              <p className="text-xs text-red-400 uppercase font-bold mb-1">Outstanding</p>
              <p className="text-2xl font-black text-red-400">₹{kpis.outstandingDebts?.toLocaleString() || 0}</p>
            </div>
          </div>
        )}

        {/* Staff Sync Map View */}
        {activeView === 'sync' && (
          <div className="mb-8">
            <h2 className="text-lg font-bold text-white mb-4">📡 Staff Sync Status — Live View</h2>
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
              {users.filter(u => u.role !== 'Boss').map(u => {
                const badge = getSyncStatusBadge(u);
                return (
                  <div key={u._id} className={`flex items-start gap-3 p-4 rounded-2xl border ${badge.color} transition-all`}>
                    <div className={`w-3 h-3 rounded-full flex-shrink-0 mt-1 ${badge.dot} ring-2 ring-offset-2 ring-offset-slate-900 ring-current`} />
                    <div className="overflow-hidden">
                      <p className="text-sm font-bold text-white truncate">{u.username}</p>
                      <p className="text-[10px] text-slate-400 uppercase font-semibold">{u.role}</p>
                      <p className={`text-xs font-medium mt-1 ${badge.text}`}>{badge.label}</p>
                      {u.lastLogin && (
                        <p className="text-[10px] text-slate-500 mt-0.5">
                          {new Date(u.lastLogin).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}
                        </p>
                      )}
                    </div>
                  </div>
                );
              })}
              {users.filter(u => u.role !== 'Boss').length === 0 && (
                <div className="col-span-4 text-center py-12 text-slate-500">No staff members found</div>
              )}
            </div>
            <div className="flex gap-4 mt-4 text-xs text-slate-400">
              <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-emerald-400" /> Active Today</span>
              <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-yellow-400" /> Yesterday</span>
              <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-red-500" /> Inactive 2+ Days</span>
              <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-slate-500" /> Never Logged In</span>
            </div>
          </div>
        )}

        {/* User Table / Audit Diff Viewer / Stock Exceptions */}
        {activeView === 'audit' ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold text-white flex items-center gap-2">
                  <GitCompare size={18} className="text-indigo-400" /> Security &amp; State Audit Trail
                </h2>
                <p className="text-xs text-slate-400">Click any event to inspect before/after field-level diffs</p>
              </div>
              <select
                value={auditFilter}
                onChange={(e) => setAuditFilter(e.target.value)}
                className="bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-200 outline-none focus:border-indigo-500"
              >
                {uniqueAuditActions.map((act) => (
                  <option key={act} value={act}>
                    {act === 'ALL' ? 'All Actions' : act}
                  </option>
                ))}
              </select>
            </div>

            <div className="bg-slate-900 rounded-3xl border border-slate-800 overflow-hidden shadow-2xl">
              <table className="w-full text-left">
                <thead className="bg-slate-800 text-xs uppercase font-bold text-slate-400">
                  <tr>
                    <th className="px-6 py-4">Time</th>
                    <th className="px-6 py-4">User</th>
                    <th className="px-6 py-4">Action</th>
                    <th className="px-6 py-4">Changes</th>
                    <th className="px-6 py-4 text-right">Inspect</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/50">
                  {filteredAuditLogs.length === 0 ? (
                    <tr><td colSpan="5" className="p-8 text-center text-slate-500">No audit logs found</td></tr>
                  ) : filteredAuditLogs.map(log => {
                    const diffCount = Array.isArray(log.fieldDiffs) ? log.fieldDiffs.length : 0;
                    return (
                      <tr
                        key={log._id}
                        onClick={() => setSelectedAuditLog(log)}
                        className="hover:bg-slate-800/60 transition cursor-pointer"
                      >
                        <td className="px-6 py-4 text-slate-400 text-xs font-mono">
                          {new Date(log.createdAt).toLocaleString()}
                        </td>
                        <td className="px-6 py-4 font-bold text-white text-sm">
                          {log.performedBy?.username || log.user?.username || 'System'}
                        </td>
                        <td className="px-6 py-4">
                          <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/20">
                            {log.action}
                          </span>
                        </td>
                        <td className="px-6 py-4 text-xs text-slate-400">
                          {diffCount > 0 ? `${diffCount} field(s) recorded` : 'Metadata only'}
                        </td>
                        <td className="px-6 py-4 text-right">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedAuditLog(log);
                            }}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-indigo-500/20 text-indigo-300 hover:bg-indigo-500/30 text-xs font-bold"
                          >
                            <Eye size={13} /> Diff
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        ) : activeView === 'exceptions' ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold text-white flex items-center gap-2">
                  <AlertTriangle size={18} className="text-amber-400" /> Stock Exception Reconciliation
                </h2>
                <p className="text-xs text-slate-400">Approve physical stock variance to adjust inventory atomically with an audit trail</p>
              </div>
              <div className="flex gap-2">
                {['PENDING_REVIEW', 'APPROVED_ADJUSTMENT', 'REJECTED', 'ALL'].map((status) => (
                  <button
                    key={status}
                    type="button"
                    onClick={() => setExceptionFilter(status)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition ${
                      exceptionFilter === status
                        ? 'bg-indigo-600 text-white border-indigo-500'
                        : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-white'
                    }`}
                  >
                    {status.replace('_', ' ')}
                  </button>
                ))}
              </div>
            </div>

            <div className="bg-slate-900 rounded-3xl border border-slate-800 overflow-hidden shadow-2xl">
              <table className="w-full text-left">
                <thead className="bg-slate-800 text-xs uppercase font-bold text-slate-400">
                  <tr>
                    <th className="px-6 py-4">Product</th>
                    <th className="px-6 py-4">Reported By</th>
                    <th className="px-6 py-4 text-right">System</th>
                    <th className="px-6 py-4 text-right">Actual</th>
                    <th className="px-6 py-4 text-right">Variance</th>
                    <th className="px-6 py-4">Status</th>
                    <th className="px-6 py-4 text-right">Reconcile</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/50">
                  {filteredExceptions.length === 0 ? (
                    <tr><td colSpan="7" className="p-8 text-center text-slate-500">No stock exceptions in this queue</td></tr>
                  ) : filteredExceptions.map((exc) => {
                    const variance = Number(exc.discrepancy) || 0;
                    return (
                      <tr key={exc._id} className="hover:bg-slate-800/50 transition">
                        <td className="px-6 py-4">
                          <p className="font-bold text-white text-sm">{exc.product?.name || 'Unknown SKU'}</p>
                          <p className="text-xs text-slate-400 font-mono">{exc.product?.sku || exc._id}</p>
                          {exc.notes && <p className="text-xs text-slate-500 mt-0.5 italic">&ldquo;{exc.notes}&rdquo;</p>}
                        </td>
                        <td className="px-6 py-4 text-sm text-slate-300">
                          {exc.reportedBy?.username || 'Warehouse'}
                        </td>
                        <td className="px-6 py-4 text-right font-mono text-slate-300">{exc.systemCount}</td>
                        <td className="px-6 py-4 text-right font-mono font-bold text-white">{exc.actualCount}</td>
                        <td className={`px-6 py-4 text-right font-mono font-bold ${variance < 0 ? 'text-red-400' : 'text-emerald-400'}`}>
                          {variance > 0 ? `+${variance}` : variance}
                        </td>
                        <td className="px-6 py-4">
                          <span className={`px-2.5 py-1 rounded-full text-[10px] font-black uppercase ${
                            exc.status === 'PENDING_REVIEW'
                              ? 'bg-amber-500/20 text-amber-300'
                              : exc.status === 'APPROVED_ADJUSTMENT'
                                ? 'bg-emerald-500/20 text-emerald-300'
                                : 'bg-red-500/20 text-red-300'
                          }`}>
                            {exc.status.replace('_', ' ')}
                          </span>
                        </td>
                        <td className="px-6 py-4 text-right">
                          {exc.status === 'PENDING_REVIEW' ? (
                            <div className="inline-flex gap-2">
                              <button
                                type="button"
                                onClick={() => setReconcileDialog({
                                  id: exc._id,
                                  action: 'approve',
                                  productName: exc.product?.name || 'Product',
                                })}
                                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition"
                              >
                                <CheckCircle2 size={13} /> Adjust
                              </button>
                              <button
                                type="button"
                                onClick={() => setReconcileDialog({
                                  id: exc._id,
                                  action: 'reject',
                                  productName: exc.product?.name || 'Product',
                                })}
                                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-red-500/20 hover:bg-red-500/30 text-red-300 text-xs font-bold transition"
                              >
                                <XCircle size={13} /> Reject
                              </button>
                            </div>
                          ) : (
                            <span className="text-xs text-slate-500">
                              By {exc.reviewedBy?.username || 'Admin'}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        ) : activeView === 'users' ? (
          <div className="bg-slate-900 rounded-3xl border border-slate-800 overflow-hidden shadow-2xl">
            <table className="w-full text-left">
              <thead className="bg-slate-800 text-xs uppercase font-bold text-slate-400">
                <tr>
                  <th className="px-6 py-4">Username</th>
                  <th className="px-6 py-4">Role</th>
                  <th className="px-6 py-4">Email</th>
                  <th className="px-6 py-4">Phone</th>
                  <th className="px-6 py-4">Status</th>
                  <th className="px-6 py-4">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/50">
                {loading ? (
                  <tr><td colSpan="6" className="p-10 text-center text-slate-500"><Loader2 className="animate-spin mx-auto" /></td></tr>
                ) : users.map(u => (
                  <tr key={u._id} className="hover:bg-slate-800/50 transition">
                    <td className="px-6 py-4 font-bold text-white">{u.username}</td>
                    <td className="px-6 py-4">
                      <span className={`px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-wider
                        ${u.role === 'Admin' ? 'bg-purple-500/20 text-purple-400' :
                          u.role === 'Boss' ? 'bg-amber-500/20 text-amber-400' :
                            u.role === 'Manager' ? 'bg-blue-500/20 text-blue-400' :
                              'bg-slate-700 text-slate-300'}`}>
                        {u.role}
                      </span>
                    </td>
                    <td className="px-6 py-4 text-sm text-slate-400">{u.email || '-'}</td>
                    <td className="px-6 py-4 text-sm text-slate-400">{u.phone || '-'}</td>
                    <td className="px-6 py-4">
                      <span className="flex items-center gap-2 text-xs font-bold text-emerald-400">
                        <div className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></div> Active
                      </span>
                    </td>
                    <td className="px-6 py-4">
                      <button onClick={() => handleDelete(u._id)} className="text-red-400 hover:text-red-300 text-xs font-bold">Remove</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}

        {/* Registration Modal Overlay */}
        {showForm && (
          <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4 z-50 animate-in fade-in">
            <div className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-md shadow-2xl animate-in zoom-in-95">
              <div className="flex justify-between items-center p-6 border-b border-slate-800">
                <h3 className="text-xl font-bold text-white">Create New User</h3>
                <button onClick={() => setShowForm(false)} className="text-slate-400 hover:text-white"><X size={24} /></button>
              </div>
              <form onSubmit={handleCreate} className="p-6 space-y-4">
                <div>
                  <label className="block text-xs font-bold text-slate-400 uppercase mb-2">Username</label>
                  <input required type="text" className="w-full bg-slate-950 border border-slate-700 rounded-lg p-3 text-white outline-none focus:border-indigo-500 transition"
                    value={formData.username} onChange={e => setFormData({ ...formData, username: e.target.value })} />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-400 uppercase mb-2">Password</label>
                  <input required type="password" minLength="6" className="w-full bg-slate-950 border border-slate-700 rounded-lg p-3 text-white outline-none focus:border-indigo-500 transition"
                    value={formData.password} onChange={e => setFormData({ ...formData, password: e.target.value })} />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-400 uppercase mb-2">Role</label>
                  <select className="w-full bg-slate-950 border border-slate-700 rounded-lg p-3 text-white outline-none focus:border-indigo-500 transition"
                    value={formData.role} onChange={async (e) => {
                      const nextRole = e.target.value;
                      setFormData({ ...formData, role: nextRole, retailerId: nextRole === 'Retailer' ? formData.retailerId : '' });
                      if (nextRole === 'Retailer' && retailerOptions.length === 0) {
                        try {
                          const rRes = await api.get('/retailers?limit=200');
                          const rList = Array.isArray(rRes.data) ? rRes.data : (rRes.data?.data || []);
                          setRetailerOptions(rList.filter((r) => String(r.tagName || '').toUpperCase() !== 'WALK-IN'));
                        } catch {
                          toast.error('Failed to load retailers for portal linking');
                        }
                      }
                    }} >
                    <option value="Salesman">Salesman</option>
                    <option value="Warehouse">Warehouse</option>
                    <option value="Manager">Manager</option>
                    <option value="Boss">Boss</option>
                    <option value="Admin">Admin</option>
                    <option value="Retailer">Retailer (B2B Portal)</option>
                  </select>
                </div>
                {formData.role === 'Retailer' && (
                  <div>
                    <label className="block text-xs font-bold text-slate-400 uppercase mb-2">Link B2B Retailer Account</label>
                    <select
                      required
                      className="w-full bg-slate-950 border border-slate-700 rounded-lg p-3 text-white outline-none focus:border-indigo-500 transition"
                      value={formData.retailerId}
                      onChange={(e) => setFormData({ ...formData, retailerId: e.target.value })}
                    >
                      <option value="">-- Choose Shop Account --</option>
                      {retailerOptions.map((r) => (
                        <option key={r._id} value={r._id}>
                          {r.shopName} ({r.phoneNumber})
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-bold text-slate-400 uppercase mb-2">Email</label>
                    <input type="email" className="w-full bg-slate-950 border border-slate-700 rounded-lg p-3 text-white outline-none focus:border-indigo-500 transition"
                      value={formData.email} onChange={e => setFormData({ ...formData, email: e.target.value })} />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-400 uppercase mb-2">Phone</label>
                    <input type="text" className="w-full bg-slate-950 border border-slate-700 rounded-lg p-3 text-white outline-none focus:border-indigo-500 transition"
                      value={formData.phone} onChange={e => setFormData({ ...formData, phone: e.target.value })} />
                  </div>
                </div>
                <button type="submit" disabled={submitting} className="w-full bg-indigo-600 hover:bg-indigo-500 text-white font-bold p-4 rounded-lg mt-4 disabled:opacity-50 transition">
                  {submitting ? 'Provisioning...' : 'Provision Access'}
                </button>
              </form>
            </div>
          </div>
        )}

        {/* Vyapar Sync Placeholder */}
        <div className="mt-8 p-6 bg-slate-800 border border-dashed border-indigo-500/30 rounded-2xl">
          <div className="flex items-center gap-3 text-indigo-400">
            <div className="w-10 h-10 bg-indigo-500/20 rounded-xl flex items-center justify-center">📊</div>
            <div>
              <h4 className="font-bold text-white">Vyapar Billing Sync</h4>
              <p className="text-xs text-slate-400">Automatic billing data sync from Vyapar will appear here.</p>
            </div>
          </div>
        </div>
      </div>

      {/* Audit Log Field Diff Modal */}
      {selectedAuditLog && (
        <div
          className="fixed inset-0 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4 z-50"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-2xl shadow-2xl overflow-hidden">
            <div className="flex justify-between items-center px-6 py-4 border-b border-slate-800">
              <div>
                <h3 className="text-lg font-bold text-white flex items-center gap-2">
                  <GitCompare size={18} className="text-indigo-400" /> {selectedAuditLog.action}
                </h3>
                <p className="text-xs text-slate-400 font-mono mt-0.5">
                  Actor: {selectedAuditLog.performedBy?.username || 'System'} · Target: {selectedAuditLog.targetId || 'N/A'} · {new Date(selectedAuditLog.createdAt).toLocaleString()}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedAuditLog(null)}
                className="text-slate-400 hover:text-white p-1"
                aria-label="Close diff viewer"
              >
                <X size={20} />
              </button>
            </div>

            <div className="p-6 max-h-[65vh] overflow-y-auto">
              {Array.isArray(selectedAuditLog.fieldDiffs) && selectedAuditLog.fieldDiffs.length > 0 ? (
                <table className="w-full text-left text-xs border border-slate-800 rounded-xl overflow-hidden">
                  <thead className="bg-slate-800 text-slate-400 uppercase font-bold">
                    <tr>
                      <th className="px-4 py-3">Field</th>
                      <th className="px-4 py-3">Before</th>
                      <th className="px-4 py-3">After</th>
                      <th className="px-4 py-3 text-right">Type</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800">
                    {selectedAuditLog.fieldDiffs.map((diff, idx) => (
                      <tr key={`${diff.field}-${idx}`}>
                        <td className="px-4 py-3 font-mono font-bold text-slate-200">{diff.field}</td>
                        <td className="px-4 py-3 font-mono text-red-300 bg-red-950/20">
                          {formatDiffValue(diff.before)}
                        </td>
                        <td className="px-4 py-3 font-mono text-emerald-300 bg-emerald-950/20">
                          {formatDiffValue(diff.after)}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-slate-800 text-slate-300">
                            {diff.changeType}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <pre className="bg-slate-950 text-slate-300 p-4 rounded-xl text-xs font-mono overflow-x-auto">
                  {JSON.stringify(selectedAuditLog.details || {}, null, 2)}
                </pre>
              )}
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        isOpen={Boolean(pendingDeleteUserId)}
        title="Remove User Account"
        message="Remove this user from the system? Their active sessions will be invalidated."
        confirmLabel="Remove User"
        variant="danger"
        onConfirm={confirmDeleteUser}
        onCancel={() => setPendingDeleteUserId(null)}
      />

      <ConfirmDialog
        isOpen={Boolean(reconcileDialog.id)}
        title={reconcileDialog.action === 'approve' ? 'Approve Stock Adjustment' : 'Reject Stock Exception'}
        message={
          reconcileDialog.action === 'approve'
            ? `Reconcile system stock for "${reconcileDialog.productName}" to match the physical count? An InventoryTransaction and AuditLog diff will be recorded.`
            : `Reject this variance report for "${reconcileDialog.productName}" without modifying stock?`
        }
        confirmLabel={reconcileDialog.action === 'approve' ? 'Approve & Adjust Stock' : 'Reject Exception'}
        variant={reconcileDialog.action === 'approve' ? 'primary' : 'danger'}
        requireInput
        inputLabel="Resolution Notes"
        inputPlaceholder="e.g. Verified physical bin count with warehouse supervisor"
        onConfirm={confirmReconcileException}
        onCancel={() => setReconcileDialog({ id: null, action: null, productName: '' })}
      />
    </div>
  );
};

export default AdminDashboard;