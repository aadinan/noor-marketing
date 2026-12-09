import React, { useState, useEffect, useCallback } from 'react';
import {
  RefreshCw,
  Upload,
  Download,
  AlertTriangle,
  CheckCircle2,
  KeyRound,
  Link2,
  Trash2,
  RotateCcw,
  GitCompare,
  Copy,
  Check,
  Search,
  FileSpreadsheet,
  Loader2,
  ShieldAlert,
} from 'lucide-react';
import { toast } from 'react-toastify';
import api from '../api/axios';
import AppLayout from '../components/layout/AppLayout';
import ConfirmDialog from '../components/ConfirmDialog';
import {
  detectVyaparFileFormat,
  arrayBufferToBase64,
  getSyncStatusBadge,
  formatInrCurrency,
} from '../utils/vyaparHelper';

const MAX_FILE_BYTES = 12 * 1024 * 1024;

function getStoredUser() {
  try {
    return JSON.parse(localStorage.getItem('user') || '{}');
  } catch {
    return {};
  }
}

export default function VyaparSyncConsole() {
  const user = getStoredUser();
  const canManageKeys = ['Admin', 'Boss'].includes(user.role);

  const [activeTab, setActiveTab] = useState('upload'); // upload | quarantine | mappings | history
  const [distributorId, setDistributorId] = useState('DEFAULT');

  // Upload state
  const [selectedFile, setSelectedFile] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [lastBatchResult, setLastBatchResult] = useState(null);
  const [downloadingTemplate, setDownloadingTemplate] = useState('');

  // Logs & counts
  const [logs, setLogs] = useState([]);
  const [counts, setCounts] = useState({});
  const [logsLoading, setLogsLoading] = useState(false);
  const [logStatusFilter, setLogStatusFilter] = useState('');
  const [logSearch, setLogSearch] = useState('');

  // Quarantine assisted suggestions
  const [suggestionsByKey, setSuggestionsByKey] = useState({});
  const [selectedTargetByKey, setSelectedTargetByKey] = useState({});
  const [busyLogId, setBusyLogId] = useState(null);

  // Mappings tab
  const [mappings, setMappings] = useState([]);
  const [mappingTypeFilter, setMappingTypeFilter] = useState('');
  const [mappingSearch, setMappingSearch] = useState('');
  const [newMapForm, setNewMapForm] = useState({
    entityType: 'SKU',
    vyaparKey: '',
    vyaparName: '',
    targetId: '',
  });
  const [manualCandidates, setManualCandidates] = useState([]);

  // Connector Keys tab (Admin/Boss only)
  const [connectorKeys, setConnectorKeys] = useState([]);
  const [newKeyLabel, setNewKeyLabel] = useState('');
  const [newKeyDistributor, setNewKeyDistributor] = useState('DEFAULT');
  const [revealedKey, setRevealedKey] = useState(null);
  const [copiedKey, setCopiedKey] = useState(false);

  // Confirm dialog state
  const [confirmState, setConfirmState] = useState({
    open: false,
    title: '',
    message: '',
    confirmLabel: 'Confirm',
    variant: 'danger',
    onConfirm: null,
  });

  const loadLogs = useCallback(async () => {
    setLogsLoading(true);
    try {
      const params = new URLSearchParams();
      params.set('limit', '100');
      if (logStatusFilter) params.set('status', logStatusFilter);
      if (logSearch.trim()) params.set('search', logSearch.trim());
      const res = await api.get(`/connectors/vyapar/logs?${params.toString()}`);
      setLogs(Array.isArray(res.data?.data) ? res.data.data : []);
      setCounts(res.data?.counts || {});
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to load Vyapar sync logs');
    } finally {
      setLogsLoading(false);
    }
  }, [logStatusFilter, logSearch]);

  const loadMappings = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      params.set('limit', '100');
      if (mappingTypeFilter) params.set('entityType', mappingTypeFilter);
      if (mappingSearch.trim()) params.set('search', mappingSearch.trim());
      const res = await api.get(`/connectors/vyapar/mappings?${params.toString()}`);
      setMappings(Array.isArray(res.data?.data) ? res.data.data : []);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to load Vyapar mappings');
    }
  }, [mappingTypeFilter, mappingSearch]);

  const loadConnectorKeys = useCallback(async () => {
    if (!canManageKeys) return;
    try {
      const res = await api.get('/connectors/vyapar/keys');
      setConnectorKeys(Array.isArray(res.data?.data) ? res.data.data : []);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to load connector keys');
    }
  }, [canManageKeys]);

  const loadManualCandidates = useCallback(async (entityType, q = '') => {
    try {
      const params = new URLSearchParams({ entityType });
      if (q.trim()) params.set('q', q.trim());
      const res = await api.get(`/connectors/vyapar/mappings/suggestions?${params.toString()}`);
      setManualCandidates(Array.isArray(res.data?.data) ? res.data.data : []);
    } catch {
      setManualCandidates([]);
    }
  }, []);

  useEffect(() => {
    loadLogs();
    loadMappings();
    if (canManageKeys) loadConnectorKeys();
  }, [loadLogs, loadMappings, loadConnectorKeys, canManageKeys]);

  useEffect(() => {
    if (activeTab === 'mappings') {
      loadManualCandidates(newMapForm.entityType, newMapForm.vyaparName || newMapForm.vyaparKey);
    }
  }, [activeTab, newMapForm.entityType, newMapForm.vyaparName, newMapForm.vyaparKey, loadManualCandidates]);

  const handleFileChange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const fmt = detectVyaparFileFormat(file.name);
    if (!fmt) {
      toast.error('Unsupported file format. Please select a Vyapar .xml, .xlsx, .csv, or .json file.');
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      toast.error('File exceeds 12 MB limit. Split the export by date range and retry.');
      return;
    }
    setSelectedFile(file);
  };

  const handleUploadSync = async () => {
    if (!selectedFile) {
      toast.warning('Select a Vyapar export file first.');
      return;
    }
    const format = detectVyaparFileFormat(selectedFile.name);
    setUploading(true);
    try {
      const payload = {
        distributorId: distributorId.trim() || 'DEFAULT',
        fileName: selectedFile.name,
        format,
      };
      if (format === 'xlsx') {
        const buffer = await selectedFile.arrayBuffer();
        payload.fileContentBase64 = arrayBufferToBase64(buffer);
      } else {
        payload.rawText = await selectedFile.text();
      }

      const res = await api.post('/connectors/vyapar/sync', payload);
      const summary = res.data?.data;
      setLastBatchResult(summary);
      toast.success(
        `Sync complete: ${summary?.committed || 0} committed, ${summary?.duplicateSkipped || 0} skipped, ${(summary?.quarantinedMapping || 0) + (summary?.quarantinedStock || 0)} quarantined.`
      );
      setSelectedFile(null);
      await loadLogs();
      await loadMappings();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Vyapar file sync failed');
    } finally {
      setUploading(false);
    }
  };

  const handleDownloadTemplate = async (template, format) => {
    const busyKey = `${template}-${format}`;
    setDownloadingTemplate(busyKey);
    try {
      const res = await api.get(`/connectors/vyapar/inbox-template?template=${template}&format=${format}`, {
        responseType: 'blob',
      });
      const blob = new Blob([res.data]);
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `vyapar_inbox_${template}_${new Date().toISOString().slice(0, 10)}.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
      toast.success(`Downloaded Vyapar ${template} (${format.toUpperCase()}) template`);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to export Vyapar template');
    } finally {
      setDownloadingTemplate('');
    }
  };

  const fetchSuggestionsForMissing = async (missing) => {
    const cacheKey = `${missing.entityType}|${missing.vyaparKey}`;
    try {
      const params = new URLSearchParams({
        entityType: missing.entityType,
        q: missing.vyaparName || missing.vyaparKey || '',
      });
      if (missing.hsnCode) params.set('hsn', missing.hsnCode);
      if (missing.barcode) params.set('barcode', missing.barcode);
      if (missing.gstin) params.set('gstin', missing.gstin);

      const res = await api.get(`/connectors/vyapar/mappings/suggestions?${params.toString()}`);
      const list = Array.isArray(res.data?.data) ? res.data.data : [];
      setSuggestionsByKey((prev) => ({ ...prev, [cacheKey]: list }));
      if (list.length > 0) {
        setSelectedTargetByKey((prev) => ({
          ...prev,
          [cacheKey]: prev[cacheKey] || list[0]._id,
        }));
      }
    } catch {
      toast.error(`Failed to load ${missing.entityType} suggestions`);
    }
  };

  const handleSaveMissingAndReplay = async (log) => {
    setBusyLogId(log._id);
    try {
      for (const m of (log.missingMappings || [])) {
        const cacheKey = `${m.entityType}|${m.vyaparKey}`;
        const targetId = selectedTargetByKey[cacheKey];
        if (!targetId) {
          toast.warning(`Select an ERP match for ${m.entityType}: ${m.vyaparName || m.vyaparKey}`);
          setBusyLogId(null);
          return;
        }
        await api.post('/connectors/vyapar/mappings', {
          distributorId: log.distributorId || 'DEFAULT',
          entityType: m.entityType,
          vyaparKey: m.vyaparKey,
          vyaparName: m.vyaparName || m.vyaparKey,
          vyaparHsn: m.hsnCode || '',
          vyaparBarcode: m.barcode || '',
          vyaparGstin: m.gstin || '',
          targetId,
        });
      }

      const replayRes = await api.post(`/connectors/vyapar/logs/${log._id}/replay`);
      const nextStatus = replayRes.data?.data?.status;
      if (nextStatus === 'COMMITTED') {
        toast.success(`Mapped & committed voucher ${log.invoiceNo}`);
      } else {
        toast.warning(`Voucher ${log.invoiceNo} updated to ${nextStatus}`);
      }
      await loadLogs();
      await loadMappings();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to save mapping & replay voucher');
    } finally {
      setBusyLogId(null);
    }
  };

  const handleReplayOnly = async (log) => {
    setBusyLogId(log._id);
    try {
      const res = await api.post(`/connectors/vyapar/logs/${log._id}/replay`);
      const nextStatus = res.data?.data?.status;
      if (nextStatus === 'COMMITTED') {
        toast.success(`Replayed & committed ${log.invoiceNo}`);
      } else {
        toast.warning(`Voucher ${log.invoiceNo} status: ${nextStatus}`);
      }
      await loadLogs();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Replay failed');
    } finally {
      setBusyLogId(null);
    }
  };

  const handleResolveConflict = (log, action) => {
    setConfirmState({
      open: true,
      title: action === 'APPLY_DELTA' ? 'Re-apply Vyapar Invoice Delta?' : 'Dismiss Modified Invoice?',
      message:
        action === 'APPLY_DELTA'
          ? `This will atomically adjust ERP stock, order totals, and retailer outstanding balance for ${log.invoiceNo} to match the edited Vyapar export.`
          : `Keep current ERP values for ${log.invoiceNo} and discard the edited Vyapar payload?`,
      confirmLabel: action === 'APPLY_DELTA' ? 'Re-apply Delta' : 'Dismiss Change',
      variant: action === 'APPLY_DELTA' ? 'warning' : 'danger',
      onConfirm: async () => {
        setConfirmState((prev) => ({ ...prev, open: false }));
        setBusyLogId(log._id);
        try {
          await api.post(`/connectors/vyapar/logs/${log._id}/resolve-conflict`, { action });
          toast.success(
            action === 'APPLY_DELTA'
              ? `Applied invoice delta for ${log.invoiceNo}`
              : `Dismissed conflict for ${log.invoiceNo}`
          );
          await loadLogs();
        } catch (err) {
          toast.error(err.response?.data?.message || 'Failed to resolve conflict');
        } finally {
          setBusyLogId(null);
        }
      },
    });
  };

  const handleCreateManualMapping = async (e) => {
    e.preventDefault();
    if (!newMapForm.vyaparKey.trim() || !newMapForm.targetId) {
      toast.warning('Enter a Vyapar Key and select an ERP target');
      return;
    }
    try {
      await api.post('/connectors/vyapar/mappings', {
        distributorId: distributorId.trim() || 'DEFAULT',
        entityType: newMapForm.entityType,
        vyaparKey: newMapForm.vyaparKey.trim(),
        vyaparName: newMapForm.vyaparName.trim() || newMapForm.vyaparKey.trim(),
        targetId: newMapForm.targetId,
      });
      toast.success('Mapping saved');
      setNewMapForm((prev) => ({ ...prev, vyaparKey: '', vyaparName: '', targetId: '' }));
      await loadMappings();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to save mapping');
    }
  };

  const handleDeleteMapping = (mapping) => {
    setConfirmState({
      open: true,
      title: 'Delete Vyapar Mapping?',
      message: `Remove mapping for ${mapping.entityType} "${mapping.vyaparKey}"? Future Vyapar exports using this key will require re-mapping.`,
      confirmLabel: 'Delete Mapping',
      variant: 'danger',
      onConfirm: async () => {
        setConfirmState((prev) => ({ ...prev, open: false }));
        try {
          await api.delete(`/connectors/vyapar/mappings/${mapping._id}`);
          toast.success('Mapping deleted');
          await loadMappings();
        } catch (err) {
          toast.error(err.response?.data?.message || 'Failed to delete mapping');
        }
      },
    });
  };

  const handleCreateConnectorKey = async (e) => {
    e.preventDefault();
    if (!newKeyLabel.trim()) {
      toast.warning('Enter a label for the Windows Connector Agent (e.g. "Main Counter PC")');
      return;
    }
    try {
      const res = await api.post('/connectors/vyapar/keys', {
        label: newKeyLabel.trim(),
        distributorId: newKeyDistributor.trim() || 'DEFAULT',
      });
      setRevealedKey(res.data?.data?.connectorKey || null);
      setCopiedKey(false);
      setNewKeyLabel('');
      toast.success('Connector API key generated — copy it now; it will not be shown again.');
      await loadConnectorKeys();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to generate connector key');
    }
  };

  const handleRevokeKey = (keyDoc) => {
    setConfirmState({
      open: true,
      title: 'Revoke Connector Key?',
      message: `Immediately revoke "${keyDoc.label}" (${keyDoc.keyPrefix}...)? Any Windows Agent using this key will fail authentication until reconfigured.`,
      confirmLabel: 'Revoke Key',
      variant: 'danger',
      onConfirm: async () => {
        setConfirmState((prev) => ({ ...prev, open: false }));
        try {
          await api.delete(`/connectors/vyapar/keys/${keyDoc._id}`);
          toast.success('Connector key revoked');
          await loadConnectorKeys();
        } catch (err) {
          toast.error(err.response?.data?.message || 'Failed to revoke key');
        }
      },
    });
  };

  const handleCopySecret = async () => {
    if (!revealedKey) return;
    try {
      await navigator.clipboard.writeText(revealedKey);
      setCopiedKey(true);
      toast.success('Connector key copied to clipboard');
    } catch {
      toast.warning('Could not access clipboard — please copy manually');
    }
  };

  const actionQueueLogs = logs.filter((l) =>
    ['QUARANTINED_MAPPING', 'QUARANTINED_STOCK', 'CONFLICT_MODIFIED'].includes(l.status)
  );

  const quarantineCount =
    (counts.QUARANTINED_MAPPING || 0) +
    (counts.QUARANTINED_STOCK || 0) +
    (counts.CONFLICT_MODIFIED || 0);

  return (
    <AppLayout title="Vyapar Sync & Mapping Console" breadcrumb={['Vyapar Sync']}>
      <div className="max-w-7xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
              <RefreshCw className="text-blue-600" size={24} />
              Vyapar Sync &amp; Mapping Console
            </h1>
            <p className="text-sm text-slate-500 mt-1">
              Ingest Vyapar XML/Excel exports with SHA-256 idempotency, resolve quarantined SKUs/Parties, and manage Windows Connector Agent keys.
            </p>
          </div>
          <button
            onClick={() => { loadLogs(); loadMappings(); if (canManageKeys) loadConnectorKeys(); }}
            className="inline-flex items-center gap-2 px-4 py-2 bg-white border border-slate-200 rounded-lg text-sm font-medium text-slate-700 hover:bg-slate-50 transition"
          >
            <RefreshCw size={15} className={logsLoading ? 'animate-spin' : ''} />
            Refresh
          </button>
        </div>

        {/* KPI Cards */}
        <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
          <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm">
            <p className="text-xs font-semibold text-slate-500 uppercase">Committed</p>
            <p className="text-2xl font-bold text-emerald-700 mt-1">{counts.COMMITTED || 0}</p>
          </div>
          <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm">
            <p className="text-xs font-semibold text-slate-500 uppercase">Unmapped Queue</p>
            <p className="text-2xl font-bold text-amber-600 mt-1">{counts.QUARANTINED_MAPPING || 0}</p>
          </div>
          <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm">
            <p className="text-xs font-semibold text-slate-500 uppercase">Stock Shortfall</p>
            <p className="text-2xl font-bold text-orange-600 mt-1">{counts.QUARANTINED_STOCK || 0}</p>
          </div>
          <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm">
            <p className="text-xs font-semibold text-slate-500 uppercase">Edited Conflicts</p>
            <p className="text-2xl font-bold text-rose-600 mt-1">{counts.CONFLICT_MODIFIED || 0}</p>
          </div>
          <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm">
            <p className="text-xs font-semibold text-slate-500 uppercase">Saved Mappings</p>
            <p className="text-2xl font-bold text-blue-700 mt-1">{mappings.length}</p>
          </div>
        </div>

        {/* Tabs */}
        <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2">
          {[
            { id: 'upload', label: 'Upload & Inbox Export', icon: Upload },
            { id: 'quarantine', label: `Quarantine & Conflicts (${quarantineCount})`, icon: AlertTriangle },
            { id: 'mappings', label: 'SKU & Party Mappings', icon: Link2 },
            { id: 'history', label: canManageKeys ? 'Sync History & Agent Keys' : 'Sync History', icon: KeyRound },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition ${
                  active
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
                }`}
              >
                <Icon size={15} />
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* TAB 1: UPLOAD & INBOX EXPORT */}
        {activeTab === 'upload' && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="lg:col-span-2 bg-white rounded-xl border border-slate-200 p-6 space-y-5 shadow-sm">
              <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                <Upload size={18} className="text-blue-600" />
                Manual Vyapar File Sync
              </h2>
              <p className="text-sm text-slate-500">
                Upload Vyapar Tally XML (<code>master.xml</code>, <code>voucher.xml</code>) or Sales / Purchase / Stock spreadsheets (<code>.xlsx</code>, <code>.csv</code>). Duplicate exports are automatically skipped via SHA-256 idempotency.
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 uppercase mb-1">
                    Distributor ID
                  </label>
                  <input
                    type="text"
                    value={distributorId}
                    onChange={(e) => setDistributorId(e.target.value)}
                    placeholder="DEFAULT"
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 uppercase mb-1">
                    Vyapar Export File (.xml, .xlsx, .csv)
                  </label>
                  <input
                    type="file"
                    accept=".xml,.xlsx,.csv,.json"
                    onChange={handleFileChange}
                    className="w-full text-sm text-slate-600 file:mr-3 file:py-2 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-blue-50 file:text-blue-700 hover:file:bg-blue-100"
                  />
                </div>
              </div>

              {selectedFile && (
                <div className="flex items-center justify-between bg-blue-50 border border-blue-200 rounded-lg px-4 py-3 text-sm">
                  <div className="flex items-center gap-2 text-blue-900 font-medium">
                    <FileSpreadsheet size={16} />
                    <span>{selectedFile.name}</span>
                    <span className="text-xs text-blue-600">
                      ({(selectedFile.size / 1024).toFixed(1)} KB)
                    </span>
                  </div>
                  <button
                    onClick={handleUploadSync}
                    disabled={uploading}
                    className="inline-flex items-center gap-2 px-4 py-1.5 bg-blue-600 text-white rounded-lg text-xs font-semibold hover:bg-blue-700 disabled:opacity-50"
                  >
                    {uploading ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />}
                    {uploading ? 'Syncing...' : 'Ingest Now'}
                  </button>
                </div>
              )}

              {lastBatchResult && (
                <div className="border border-slate-200 rounded-xl p-4 bg-slate-50 space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="font-bold text-slate-800 text-sm">
                      Last Batch: <span className="font-mono text-blue-700">{lastBatchResult.batchId}</span>
                    </h3>
                    <span className="text-xs text-slate-500">
                      {lastBatchResult.totalVouchers} voucher(s) processed
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-center text-xs">
                    <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-2">
                      <div className="font-bold text-emerald-700 text-base">{lastBatchResult.committed}</div>
                      <div className="text-emerald-700">Committed</div>
                    </div>
                    <div className="bg-slate-100 border border-slate-200 rounded-lg p-2">
                      <div className="font-bold text-slate-700 text-base">{lastBatchResult.duplicateSkipped}</div>
                      <div className="text-slate-600">Duplicates</div>
                    </div>
                    <div className="bg-amber-50 border border-amber-200 rounded-lg p-2">
                      <div className="font-bold text-amber-700 text-base">{lastBatchResult.quarantinedMapping}</div>
                      <div className="text-amber-700">Unmapped</div>
                    </div>
                    <div className="bg-orange-50 border border-orange-200 rounded-lg p-2">
                      <div className="font-bold text-orange-700 text-base">{lastBatchResult.quarantinedStock}</div>
                      <div className="text-orange-700">Low Stock</div>
                    </div>
                    <div className="bg-rose-50 border border-rose-200 rounded-lg p-2">
                      <div className="font-bold text-rose-700 text-base">{lastBatchResult.conflicts}</div>
                      <div className="text-rose-700">Conflicts</div>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* ERP -> Vyapar Inbox Templates */}
            <div className="bg-white rounded-xl border border-slate-200 p-6 space-y-4 shadow-sm">
              <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                <Download size={18} className="text-emerald-600" />
                ERP &rarr; Vyapar Inbox
              </h2>
              <p className="text-xs text-slate-500">
                Download Vyapar-ready Excel/CSV templates (or let the Windows Agent auto-sync them into <code>C:\ERP_Sync\Vyapar_Inbox\</code>).
              </p>

              {[
                { id: 'products', title: 'Items & Stock Master', desc: 'SKU, HSN, Barcode, MRP, Wholesale Price' },
                { id: 'pending-orders', title: 'Pending Field Orders', desc: 'Processing/Packed orders ready for GST billing' },
                { id: 'price-list', title: 'Updated Price List', desc: 'Active catalog wholesale & MRP sheet' },
              ].map((tpl) => (
                <div key={tpl.id} className="border border-slate-200 rounded-lg p-3 space-y-2">
                  <div>
                    <p className="font-semibold text-sm text-slate-800">{tpl.title}</p>
                    <p className="text-xs text-slate-500">{tpl.desc}</p>
                  </div>
                  <div className="flex gap-2">
                    <button
                      onClick={() => handleDownloadTemplate(tpl.id, 'xlsx')}
                      disabled={downloadingTemplate === `${tpl.id}-xlsx`}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 bg-emerald-600 text-white rounded-lg text-xs font-semibold hover:bg-emerald-700 disabled:opacity-50"
                    >
                      <Download size={13} />
                      .XLSX
                    </button>
                    <button
                      onClick={() => handleDownloadTemplate(tpl.id, 'csv')}
                      disabled={downloadingTemplate === `${tpl.id}-csv`}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 bg-white border border-slate-200 text-slate-700 rounded-lg text-xs font-semibold hover:bg-slate-50 disabled:opacity-50"
                    >
                      <Download size={13} />
                      .CSV
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* TAB 2: QUARANTINE & CONFLICTS */}
        {activeTab === 'quarantine' && (
          <div className="space-y-4">
            {actionQueueLogs.length === 0 ? (
              <div className="bg-white rounded-xl border border-slate-200 p-10 text-center">
                <CheckCircle2 size={36} className="text-emerald-500 mx-auto mb-2" />
                <p className="font-semibold text-slate-800">Quarantine &amp; Conflict Queue is Empty</p>
                <p className="text-sm text-slate-500 mt-1">All synced Vyapar vouchers are cleanly mapped and reconciled.</p>
              </div>
            ) : (
              actionQueueLogs.map((log) => {
                const badge = getSyncStatusBadge(log.status);
                return (
                  <div key={log._id} className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-3">
                        <span className={`px-2.5 py-1 rounded-full text-xs font-semibold border ${badge.className}`}>
                          {badge.label}
                        </span>
                        <span className="font-bold text-slate-900">
                          {log.voucherType} #{log.invoiceNo}
                        </span>
                        <span className="text-xs text-slate-500 font-mono">{log.financialYear}</span>
                      </div>
                      <div className="text-sm font-semibold text-slate-700">
                        {formatInrCurrency(log.totalAmount)}
                        {log.roundOffAmount !== 0 && (
                          <span className="text-xs text-slate-500 ml-2">
                            (Round Off: {log.roundOffAmount > 0 ? '+' : ''}{log.roundOffAmount})
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Case A: QUARANTINED_MAPPING */}
                    {log.status === 'QUARANTINED_MAPPING' && (
                      <div className="space-y-3">
                        <p className="text-xs font-semibold text-amber-800 uppercase">
                          Link Missing Vyapar Entities ({log.missingMappings?.length || 0})
                        </p>
                        {(log.missingMappings || []).map((m) => {
                          const cacheKey = `${m.entityType}|${m.vyaparKey}`;
                          const candidates = suggestionsByKey[cacheKey];
                          return (
                            <div key={cacheKey} className="flex flex-col md:flex-row md:items-center gap-3 bg-amber-50/50 border border-amber-200 rounded-lg p-3">
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-2">
                                  <span className="px-2 py-0.5 text-[10px] font-bold rounded bg-amber-200 text-amber-900">
                                    {m.entityType}
                                  </span>
                                  <span className="font-semibold text-sm text-slate-900 truncate">
                                    {m.vyaparName || m.vyaparKey}
                                  </span>
                                </div>
                                <div className="text-xs text-slate-500 mt-0.5 flex flex-wrap gap-3">
                                  <span>Key: <code>{m.vyaparKey}</code></span>
                                  {m.hsnCode && <span>HSN: <code>{m.hsnCode}</code></span>}
                                  {m.barcode && <span>Barcode: <code>{m.barcode}</code></span>}
                                  {m.gstin && <span>GSTIN: <code>{m.gstin}</code></span>}
                                </div>
                              </div>
                              <div className="flex items-center gap-2">
                                {!candidates ? (
                                  <button
                                    onClick={() => fetchSuggestionsForMissing(m)}
                                    className="px-3 py-1.5 bg-white border border-amber-300 text-amber-800 rounded-lg text-xs font-semibold hover:bg-amber-50"
                                  >
                                    Find ERP Match
                                  </button>
                                ) : (
                                  <select
                                    value={selectedTargetByKey[cacheKey] || ''}
                                    onChange={(e) =>
                                      setSelectedTargetByKey((prev) => ({
                                        ...prev,
                                        [cacheKey]: e.target.value,
                                      }))
                                    }
                                    className="px-3 py-1.5 border border-slate-300 rounded-lg text-xs bg-white min-w-[220px]"
                                  >
                                    <option value="">-- Select ERP {m.entityType} --</option>
                                    {candidates.map((c) => (
                                      <option key={c._id} value={c._id}>
                                        {m.entityType === 'SKU'
                                          ? `${c.sku} — ${c.name}${c.matchReasons?.length ? ` (${c.matchReasons.join(', ')})` : ''}`
                                          : m.entityType === 'PARTY'
                                            ? `${c.shopName} (${c.gstNumber || 'No GST'})`
                                            : `${c.name} (${c.gstNumber || 'No GST'})`}
                                      </option>
                                    ))}
                                  </select>
                                )}
                              </div>
                            </div>
                          );
                        })}

                        <div className="flex justify-end">
                          <button
                            onClick={() => handleSaveMissingAndReplay(log)}
                            disabled={busyLogId === log._id}
                            className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg text-xs font-semibold hover:bg-blue-700 disabled:opacity-50"
                          >
                            {busyLogId === log._id ? <Loader2 size={14} className="animate-spin" /> : <RotateCcw size={14} />}
                            Save Mapping &amp; Replay Voucher
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Case B: QUARANTINED_STOCK */}
                    {log.status === 'QUARANTINED_STOCK' && (
                      <div className="space-y-3">
                        <p className="text-xs font-semibold text-orange-800 uppercase">
                          Insufficient ERP Stock — Sync Purchase / Stock Export First, Then Replay
                        </p>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {(log.stockShortfalls || []).map((sf, i) => (
                            <div key={i} className="bg-orange-50 border border-orange-200 rounded-lg p-3 text-xs">
                              <p className="font-bold text-slate-900">{sf.sku} — {sf.name}</p>
                              <p className="text-orange-800 mt-1">
                                Billed: <strong>{sf.requiredQty}</strong> · Available in ERP: <strong>{sf.availableQty}</strong>
                              </p>
                            </div>
                          ))}
                        </div>
                        <div className="flex justify-end">
                          <button
                            onClick={() => handleReplayOnly(log)}
                            disabled={busyLogId === log._id}
                            className="inline-flex items-center gap-2 px-4 py-2 bg-orange-600 text-white rounded-lg text-xs font-semibold hover:bg-orange-700 disabled:opacity-50"
                          >
                            {busyLogId === log._id ? <Loader2 size={14} className="animate-spin" /> : <RotateCcw size={14} />}
                            Replay After Stock Inward
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Case C: CONFLICT_MODIFIED */}
                    {log.status === 'CONFLICT_MODIFIED' && (
                      <div className="space-y-3">
                        <div className="flex items-center gap-2 text-xs font-semibold text-rose-700 uppercase">
                          <GitCompare size={14} />
                          Invoice Edited in Vyapar After Initial Sync
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs bg-rose-50/50 border border-rose-200 rounded-lg p-3">
                          <div>
                            <p className="text-slate-500">Net Payable</p>
                            <p className="font-semibold text-slate-900">
                              {formatInrCurrency(log.conflictDiff?.netPayable?.old)} &rarr; {formatInrCurrency(log.conflictDiff?.netPayable?.new)}
                            </p>
                          </div>
                          <div>
                            <p className="text-slate-500">Round Off</p>
                            <p className="font-semibold text-slate-900">
                              {log.conflictDiff?.roundOffAmount?.old ?? 0} &rarr; {log.conflictDiff?.roundOffAmount?.new ?? 0}
                            </p>
                          </div>
                          <div>
                            <p className="text-slate-500">Paid Amount</p>
                            <p className="font-semibold text-slate-900">
                              {formatInrCurrency(log.conflictDiff?.paidAmount?.old)} &rarr; {formatInrCurrency(log.conflictDiff?.paidAmount?.new)}
                            </p>
                          </div>
                        </div>
                        {log.conflictDiff?.itemDeltas?.length > 0 && (
                          <div className="text-xs text-slate-700 space-y-1">
                            {log.conflictDiff.itemDeltas.map((d, idx) => (
                              <div key={idx} className="font-mono bg-slate-50 px-2 py-1 rounded border border-slate-200">
                                {d.vyaparKey}: {d.oldQty} &rarr; {d.newQty} (delta {d.deltaQty > 0 ? `+${d.deltaQty}` : d.deltaQty})
                              </div>
                            ))}
                          </div>
                        )}
                        <div className="flex justify-end gap-2">
                          <button
                            onClick={() => handleResolveConflict(log, 'DISMISS')}
                            disabled={busyLogId === log._id}
                            className="px-3 py-1.5 bg-white border border-slate-300 text-slate-700 rounded-lg text-xs font-semibold hover:bg-slate-50"
                          >
                            Dismiss (Keep ERP)
                          </button>
                          <button
                            onClick={() => handleResolveConflict(log, 'APPLY_DELTA')}
                            disabled={busyLogId === log._id}
                            className="px-3 py-1.5 bg-rose-600 text-white rounded-lg text-xs font-semibold hover:bg-rose-700"
                          >
                            Re-apply Delta Atomically
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}

        {/* TAB 3: SKU & PARTY MAPPINGS */}
        {activeTab === 'mappings' && (
          <div className="space-y-6">
            <form onSubmit={handleCreateManualMapping} className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm grid grid-cols-1 md:grid-cols-5 gap-3 items-end">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Entity Type</label>
                <select
                  value={newMapForm.entityType}
                  onChange={(e) => setNewMapForm({ ...newMapForm, entityType: e.target.value, targetId: '' })}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"
                >
                  <option value="SKU">SKU (Product)</option>
                  <option value="PARTY">Party (Retailer)</option>
                  <option value="SUPPLIER">Supplier</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Vyapar Key / Code</label>
                <input
                  type="text"
                  value={newMapForm.vyaparKey}
                  onChange={(e) => setNewMapForm({ ...newMapForm, vyaparKey: e.target.value })}
                  placeholder="e.g. WIP-LED-9W or GSTIN"
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Vyapar Display Name</label>
                <input
                  type="text"
                  value={newMapForm.vyaparName}
                  onChange={(e) => setNewMapForm({ ...newMapForm, vyaparName: e.target.value })}
                  placeholder="Optional label"
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">ERP Target</label>
                <select
                  value={newMapForm.targetId}
                  onChange={(e) => setNewMapForm({ ...newMapForm, targetId: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"
                >
                  <option value="">-- Select Target --</option>
                  {manualCandidates.map((c) => (
                    <option key={c._id} value={c._id}>
                      {newMapForm.entityType === 'SKU'
                        ? `${c.sku} — ${c.name}`
                        : newMapForm.entityType === 'PARTY'
                          ? `${c.shopName} (${c.gstNumber || ''})`
                          : c.name}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="submit"
                className="px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-semibold hover:bg-blue-700"
              >
                Save Mapping
              </button>
            </form>

            <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
              <div className="p-4 border-b border-slate-100 flex flex-wrap gap-3 items-center justify-between">
                <div className="flex items-center gap-2">
                  <select
                    value={mappingTypeFilter}
                    onChange={(e) => setMappingTypeFilter(e.target.value)}
                    className="px-3 py-1.5 border border-slate-200 rounded-lg text-xs bg-white"
                  >
                    <option value="">All Types</option>
                    <option value="SKU">SKU</option>
                    <option value="PARTY">PARTY</option>
                    <option value="SUPPLIER">SUPPLIER</option>
                  </select>
                  <div className="relative">
                    <Search size={14} className="absolute left-2.5 top-2 text-slate-400" />
                    <input
                      type="text"
                      value={mappingSearch}
                      onChange={(e) => setMappingSearch(e.target.value)}
                      placeholder="Search key, HSN, GSTIN..."
                      className="pl-8 pr-3 py-1.5 border border-slate-200 rounded-lg text-xs"
                    />
                  </div>
                </div>
                <span className="text-xs text-slate-500">{mappings.length} mapping(s)</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 text-xs text-slate-500 uppercase">
                    <tr>
                      <th className="px-4 py-3">Type</th>
                      <th className="px-4 py-3">Vyapar Key / Name</th>
                      <th className="px-4 py-3">ERP Linked Record</th>
                      <th className="px-4 py-3">Match Method</th>
                      <th className="px-4 py-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {mappings.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="px-4 py-8 text-center text-slate-400">
                          No saved mappings yet. Exact SKU, Barcode, and GSTIN matches are created automatically on first sync.
                        </td>
                      </tr>
                    ) : (
                      mappings.map((m) => (
                        <tr key={m._id} className="hover:bg-slate-50">
                          <td className="px-4 py-3">
                            <span className="px-2 py-0.5 text-xs font-semibold rounded bg-slate-100 text-slate-700">
                              {m.entityType}
                            </span>
                          </td>
                          <td className="px-4 py-3">
                            <div className="font-mono text-xs font-semibold text-slate-900">{m.vyaparKey}</div>
                            <div className="text-xs text-slate-500">{m.vyaparName}</div>
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-700">
                            {m.targetId?.name || m.targetId?.shopName || String(m.targetId || '—')}
                            {m.targetId?.sku && <span className="ml-1 text-slate-400">({m.targetId.sku})</span>}
                          </td>
                          <td className="px-4 py-3">
                            <span className="px-2 py-0.5 text-[11px] rounded bg-blue-50 text-blue-700 font-medium">
                              {m.matchMethod}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-right">
                            <button
                              onClick={() => handleDeleteMapping(m)}
                              className="p-1.5 text-rose-600 hover:bg-rose-50 rounded-lg"
                              title="Delete mapping"
                            >
                              <Trash2 size={15} />
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* TAB 4: SYNC HISTORY & CONNECTOR KEYS */}
        {activeTab === 'history' && (
          <div className="space-y-6">
            {/* Connector Keys (Admin / Boss only) */}
            {canManageKeys && (
              <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                      <KeyRound size={17} className="text-indigo-600" />
                      Windows Connector Agent Keys
                    </h2>
                    <p className="text-xs text-slate-500">
                      Generate revocable SHA-256 hashed <code>X-Connector-Key</code> credentials for unattended <code>connectors/vyapar-agent/</code> installs.
                    </p>
                  </div>
                </div>

                <form onSubmit={handleCreateConnectorKey} className="flex flex-wrap gap-3 items-end">
                  <div className="flex-1 min-w-[200px]">
                    <label className="block text-xs font-semibold text-slate-600 mb-1">Agent Label</label>
                    <input
                      type="text"
                      value={newKeyLabel}
                      onChange={(e) => setNewKeyLabel(e.target.value)}
                      placeholder="e.g. Main Counter Vyapar PC"
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
                    />
                  </div>
                  <div className="w-40">
                    <label className="block text-xs font-semibold text-slate-600 mb-1">Distributor ID</label>
                    <input
                      type="text"
                      value={newKeyDistributor}
                      onChange={(e) => setNewKeyDistributor(e.target.value)}
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
                    />
                  </div>
                  <button
                    type="submit"
                    className="px-4 py-2 bg-indigo-600 text-white rounded-lg text-sm font-semibold hover:bg-indigo-700"
                  >
                    Generate Key
                  </button>
                </form>

                {revealedKey && (
                  <div className="bg-amber-50 border border-amber-300 rounded-xl p-4 space-y-2">
                    <div className="flex items-center gap-2 text-amber-900 font-bold text-xs uppercase">
                      <ShieldAlert size={15} />
                      Copy Now — This Secret Will Not Be Displayed Again
                    </div>
                    <div className="flex items-center gap-2">
                      <code className="flex-1 bg-white px-3 py-2 rounded-lg border border-amber-200 text-xs font-mono break-all">
                        {revealedKey}
                      </code>
                      <button
                        onClick={handleCopySecret}
                        className="inline-flex items-center gap-1.5 px-3 py-2 bg-amber-600 text-white rounded-lg text-xs font-semibold hover:bg-amber-700"
                      >
                        {copiedKey ? <Check size={14} /> : <Copy size={14} />}
                        {copiedKey ? 'Copied' : 'Copy'}
                      </button>
                      <button
                        onClick={() => setRevealedKey(null)}
                        className="px-3 py-2 bg-white border border-amber-300 text-amber-800 rounded-lg text-xs font-semibold"
                      >
                        Dismiss
                      </button>
                    </div>
                  </div>
                )}

                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 text-slate-500 uppercase">
                      <tr>
                        <th className="px-3 py-2">Label</th>
                        <th className="px-3 py-2">Prefix</th>
                        <th className="px-3 py-2">Distributor</th>
                        <th className="px-3 py-2">Last Heartbeat</th>
                        <th className="px-3 py-2">Status</th>
                        <th className="px-3 py-2 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {connectorKeys.map((k) => (
                        <tr key={k._id}>
                          <td className="px-3 py-2 font-semibold text-slate-800">{k.label}</td>
                          <td className="px-3 py-2 font-mono text-slate-600">{k.keyPrefix}...</td>
                          <td className="px-3 py-2 font-mono">{k.distributorId}</td>
                          <td className="px-3 py-2 text-slate-500">
                            {k.lastHeartbeatAt ? new Date(k.lastHeartbeatAt).toLocaleString() : 'Never'}
                            {k.lastAgentMeta?.hostname && ` (${k.lastAgentMeta.hostname})`}
                          </td>
                          <td className="px-3 py-2">
                            <span
                              className={`px-2 py-0.5 rounded-full font-semibold ${
                                k.isActive ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'
                              }`}
                            >
                              {k.isActive ? 'Active' : 'Revoked'}
                            </span>
                          </td>
                          <td className="px-3 py-2 text-right">
                            {k.isActive && (
                              <button
                                onClick={() => handleRevokeKey(k)}
                                className="text-rose-600 hover:underline font-semibold"
                              >
                                Revoke
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                      {connectorKeys.length === 0 && (
                        <tr>
                          <td colSpan={6} className="px-3 py-4 text-center text-slate-400">
                            No connector keys generated yet.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Sync History Table */}
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
              <div className="p-4 border-b border-slate-100 flex flex-wrap gap-3 items-center justify-between">
                <div className="flex items-center gap-2">
                  <select
                    value={logStatusFilter}
                    onChange={(e) => setLogStatusFilter(e.target.value)}
                    className="px-3 py-1.5 border border-slate-200 rounded-lg text-xs bg-white"
                  >
                    <option value="">All Statuses</option>
                    <option value="COMMITTED">Committed</option>
                    <option value="QUARANTINED_MAPPING">Unmapped</option>
                    <option value="QUARANTINED_STOCK">Stock Shortfall</option>
                    <option value="CONFLICT_MODIFIED">Edited Conflict</option>
                    <option value="FAILED">Failed</option>
                  </select>
                  <div className="relative">
                    <Search size={14} className="absolute left-2.5 top-2 text-slate-400" />
                    <input
                      type="text"
                      value={logSearch}
                      onChange={(e) => setLogSearch(e.target.value)}
                      placeholder="Invoice #, batch, file..."
                      className="pl-8 pr-3 py-1.5 border border-slate-200 rounded-lg text-xs"
                    />
                  </div>
                </div>
                <span className="text-xs text-slate-500">{logs.length} record(s)</span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 text-slate-500 uppercase">
                    <tr>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Voucher</th>
                      <th className="px-4 py-3">FY</th>
                      <th className="px-4 py-3">Amount / Round Off</th>
                      <th className="px-4 py-3">Source File</th>
                      <th className="px-4 py-3">Synced At</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {logs.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-4 py-8 text-center text-slate-400">
                          No Vyapar sync logs recorded yet.
                        </td>
                      </tr>
                    ) : (
                      logs.map((log) => {
                        const badge = getSyncStatusBadge(log.status);
                        return (
                          <tr key={log._id} className="hover:bg-slate-50">
                            <td className="px-4 py-3">
                              <span className={`px-2 py-0.5 rounded-full font-semibold border ${badge.className}`}>
                                {badge.label}
                              </span>
                            </td>
                            <td className="px-4 py-3 font-semibold text-slate-800">
                              {log.voucherType} #{log.invoiceNo}
                            </td>
                            <td className="px-4 py-3 font-mono text-slate-600">{log.financialYear}</td>
                            <td className="px-4 py-3">
                              <span className="font-semibold text-slate-800">{formatInrCurrency(log.totalAmount)}</span>
                              {log.roundOffAmount !== 0 && (
                                <span className="ml-1 text-slate-500">
                                  ({log.roundOffAmount > 0 ? '+' : ''}{log.roundOffAmount})
                                </span>
                              )}
                            </td>
                            <td className="px-4 py-3 text-slate-500">{log.sourceFileName || 'JSON API'}</td>
                            <td className="px-4 py-3 text-slate-500">
                              {log.createdAt ? new Date(log.createdAt).toLocaleString() : '—'}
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
        )}
      </div>

      <ConfirmDialog
        isOpen={confirmState.open}
        title={confirmState.title}
        message={confirmState.message}
        confirmLabel={confirmState.confirmLabel}
        variant={confirmState.variant}
        onConfirm={() => confirmState.onConfirm && confirmState.onConfirm()}
        onCancel={() => setConfirmState((prev) => ({ ...prev, open: false }))}
      />
    </AppLayout>
  );
}
