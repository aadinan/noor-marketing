import React, { useEffect, useState, useCallback } from 'react';
import { toast } from 'react-toastify';
import {
  FileSpreadsheet,
  Download,
  Truck,
  RefreshCw,
  FileJson,
  Loader2,
  ShieldCheck,
} from 'lucide-react';
import api from '../api/axios';
import AppLayout from '../components/layout/AppLayout';
import { EWAY_BILL_THRESHOLD, getCurrentMonthInput } from '../utils/gstPosHelper';

function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export default function GstFilingConsole() {
  const [activeTab, setActiveTab] = useState('gstr1'); // 'gstr1' | 'gstr3b' | 'eway'
  const [month, setMonth] = useState(getCurrentMonthInput());
  const [loading, setLoading] = useState(false);

  const [gstr1, setGstr1] = useState(null);
  const [gstr3b, setGstr3b] = useState(null);
  const [ewayData, setEwayData] = useState(null);

  // E-Way Bill filters & transport metadata
  const [includeBelowThreshold, setIncludeBelowThreshold] = useState(false);
  const [transporterName, setTransporterName] = useState('');
  const [transporterId, setTransporterId] = useState('');
  const [vehicleNumber, setVehicleNumber] = useState('');
  const [distanceKm, setDistanceKm] = useState('');

  const loadReports = useCallback(async () => {
    setLoading(true);
    try {
      const ewayParams = new URLSearchParams({ month });
      if (includeBelowThreshold) ewayParams.set('includeBelowThreshold', 'true');
      if (transporterName.trim()) ewayParams.set('transporterName', transporterName.trim());
      if (transporterId.trim()) ewayParams.set('transporterId', transporterId.trim());
      if (vehicleNumber.trim()) ewayParams.set('vehicleNumber', vehicleNumber.trim());
      if (distanceKm !== '') ewayParams.set('distanceKm', distanceKm);

      const [r1, r3b, ew] = await Promise.all([
        api.get(`/gst/gstr1?month=${encodeURIComponent(month)}`),
        api.get(`/gst/gstr3b?month=${encodeURIComponent(month)}`),
        api.get(`/gst/eway-bill?${ewayParams.toString()}`),
      ]);
      setGstr1(r1.data?.data || null);
      setGstr3b(r3b.data?.data || null);
      setEwayData(ew.data?.data || null);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to load GST reports');
    } finally {
      setLoading(false);
    }
  }, [month, includeBelowThreshold, transporterName, transporterId, vehicleNumber, distanceKm]);

  useEffect(() => {
    loadReports();
  }, [loadReports]);

  const handleDownload = async (endpoint, format, filename) => {
    try {
      const sep = endpoint.includes('?') ? '&' : '?';
      const url = `${endpoint}${sep}format=${format}&download=true`;
      const res = await api.get(url, { responseType: 'blob' });
      triggerBlobDownload(res.data, filename);
      toast.success(`Downloaded ${filename}`);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Download failed');
    }
  };

  const handleDownloadEwayJson = async (orderId = '') => {
    const params = new URLSearchParams();
    if (orderId) {
      params.set('orderId', orderId);
    } else {
      params.set('month', month);
    }
    if (includeBelowThreshold) params.set('includeBelowThreshold', 'true');
    if (transporterName.trim()) params.set('transporterName', transporterName.trim());
    if (transporterId.trim()) params.set('transporterId', transporterId.trim());
    if (vehicleNumber.trim()) params.set('vehicleNumber', vehicleNumber.trim());
    if (distanceKm !== '') params.set('distanceKm', distanceKm);

    const filename = orderId ? `EWayBill_${orderId.slice(-6)}.json` : `EWayBill_${month}.json`;
    await handleDownload(`/gst/eway-bill?${params.toString()}`, 'json', filename);
  };

  return (
    <AppLayout title="GST & E-Way Bill Filing" breadcrumb={['Compliance', 'GST Filing Console']}>
      <div className="p-6 max-w-7xl mx-auto space-y-6">
        {/* Header & Period Picker */}
        <div className="flex flex-wrap items-center justify-between gap-4 bg-white p-5 rounded-2xl border border-slate-200 shadow-xs">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-xl bg-emerald-600 text-white flex items-center justify-center">
              <ShieldCheck size={22} />
            </div>
            <div>
              <h1 className="text-xl font-black text-slate-900">GST Statutory Filing &amp; E-Way Bill Console</h1>
              <p className="text-xs text-slate-500">
                GSTN-ready GSTR-1 (B2B, B2CS, CDNR, HSN), GSTR-3B ITC reconciliation, and NIC E-Way Bill JSON exports.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <div>
              <label className="block text-[10px] font-bold uppercase text-slate-400">Return Period</label>
              <input
                type="month"
                value={month}
                onChange={(e) => setMonth(e.target.value)}
                className="px-3 py-2 text-xs font-bold border border-slate-300 rounded-xl bg-white"
              />
            </div>
            <button
              type="button"
              onClick={loadReports}
              disabled={loading}
              className="mt-4 px-3.5 py-2 rounded-xl text-xs font-bold bg-slate-900 text-white hover:bg-slate-800 flex items-center gap-1.5 disabled:opacity-50"
            >
              {loading ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
              Refresh
            </button>
          </div>
        </div>

        {/* Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex gap-1 bg-white p-1 rounded-xl border border-slate-200">
            {[
              { id: 'gstr1', label: 'GSTR-1 Outward & HSN', icon: FileSpreadsheet },
              { id: 'gstr3b', label: 'GSTR-3B Summary & ITC', icon: FileJson },
              { id: 'eway', label: `E-Way Bill (>= ₹${EWAY_BILL_THRESHOLD.toLocaleString('en-IN')})`, icon: Truck },
            ].map((tab) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`px-4 py-2 rounded-lg text-xs font-bold flex items-center gap-1.5 transition ${
                    activeTab === tab.id ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  <Icon size={14} /> {tab.label}
                </button>
              );
            })}
          </div>

          {activeTab === 'gstr1' && (
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => handleDownload(`/gst/gstr1?month=${encodeURIComponent(month)}`, 'json', `GSTR1_${month}.json`)}
                className="px-3.5 py-2 rounded-xl text-xs font-bold bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 flex items-center gap-1.5"
              >
                <Download size={14} /> GSTR-1 JSON
              </button>
              <button
                type="button"
                onClick={() => handleDownload(`/gst/gstr1?month=${encodeURIComponent(month)}`, 'csv', `GSTR1_${month}.csv`)}
                className="px-3.5 py-2 rounded-xl text-xs font-bold bg-emerald-600 text-white hover:bg-emerald-700 flex items-center gap-1.5"
              >
                <Download size={14} /> GSTR-1 CSV
              </button>
            </div>
          )}

          {activeTab === 'gstr3b' && (
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => handleDownload(`/gst/gstr3b?month=${encodeURIComponent(month)}`, 'json', `GSTR3B_${month}.json`)}
                className="px-3.5 py-2 rounded-xl text-xs font-bold bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 flex items-center gap-1.5"
              >
                <Download size={14} /> GSTR-3B JSON
              </button>
              <button
                type="button"
                onClick={() => handleDownload(`/gst/gstr3b?month=${encodeURIComponent(month)}`, 'csv', `GSTR3B_${month}.csv`)}
                className="px-3.5 py-2 rounded-xl text-xs font-bold bg-emerald-600 text-white hover:bg-emerald-700 flex items-center gap-1.5"
              >
                <Download size={14} /> GSTR-3B CSV
              </button>
            </div>
          )}

          {activeTab === 'eway' && (
            <button
              type="button"
              onClick={() => handleDownloadEwayJson('')}
              className="px-4 py-2 rounded-xl text-xs font-bold bg-blue-600 text-white hover:bg-blue-700 flex items-center gap-1.5"
            >
              <Download size={14} /> Download Bulk NIC JSON
            </button>
          )}
        </div>

        {/* GSTR-1 View */}
        {activeTab === 'gstr1' && gstr1 && (
          <div className="space-y-5">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <div className="bg-white p-4 rounded-2xl border border-slate-200">
                <p className="text-[11px] font-bold uppercase text-slate-400">B2B / B2C Invoices</p>
                <p className="text-2xl font-black text-slate-900 mt-1">
                  {gstr1.summary.totalB2bInvoices} <span className="text-sm font-semibold text-slate-400">/ {gstr1.summary.totalB2cInvoices}</span>
                </p>
              </div>
              <div className="bg-white p-4 rounded-2xl border border-slate-200">
                <p className="text-[11px] font-bold uppercase text-slate-400">Taxable Turnover</p>
                <p className="text-2xl font-black text-slate-900 mt-1">
                  ₹{gstr1.summary.totalTaxableValue.toLocaleString('en-IN')}
                </p>
              </div>
              <div className="bg-white p-4 rounded-2xl border border-slate-200">
                <p className="text-[11px] font-bold uppercase text-slate-400">Output GST (IGST / CGST+SGST)</p>
                <p className="text-xl font-black text-blue-700 mt-1">
                  ₹{gstr1.summary.totalTax.toLocaleString('en-IN')}
                </p>
                <p className="text-[10px] text-slate-500">
                  IGST ₹{gstr1.summary.totalIgst} · CGST ₹{gstr1.summary.totalCgst} · SGST ₹{gstr1.summary.totalSgst}
                </p>
              </div>
              <div className="bg-white p-4 rounded-2xl border border-slate-200">
                <p className="text-[11px] font-bold uppercase text-slate-400">CDNR Credit Notes</p>
                <p className="text-2xl font-black text-amber-700 mt-1">
                  {gstr1.summary.totalCreditNotes}
                </p>
                <p className="text-[10px] text-slate-500">₹{gstr1.summary.totalCreditNoteValue.toLocaleString('en-IN')}</p>
              </div>
            </div>

            {/* HSN Summary Table */}
            <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
                <h2 className="text-sm font-bold text-slate-900">HSN-Wise Outward Summary</h2>
                <span className="text-xs text-slate-400">{gstr1.hsn?.data?.length || 0} HSN group(s)</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 text-slate-500 uppercase font-bold">
                    <tr>
                      <th className="px-4 py-2.5">HSN</th>
                      <th className="px-4 py-2.5">Description</th>
                      <th className="px-4 py-2.5 text-right">Qty</th>
                      <th className="px-4 py-2.5 text-right">Taxable</th>
                      <th className="px-4 py-2.5 text-right">IGST</th>
                      <th className="px-4 py-2.5 text-right">CGST</th>
                      <th className="px-4 py-2.5 text-right">SGST</th>
                      <th className="px-4 py-2.5 text-right">Total Value</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(gstr1.hsn?.data || []).map((row) => (
                      <tr key={`${row.hsn_sc}-${row.rt}`}>
                        <td className="px-4 py-2.5 font-mono font-bold text-slate-800">{row.hsn_sc}</td>
                        <td className="px-4 py-2.5 text-slate-600">{row.desc}</td>
                        <td className="px-4 py-2.5 text-right font-mono">{row.qty}</td>
                        <td className="px-4 py-2.5 text-right font-mono">₹{row.txval.toFixed(2)}</td>
                        <td className="px-4 py-2.5 text-right font-mono">₹{row.iamt.toFixed(2)}</td>
                        <td className="px-4 py-2.5 text-right font-mono">₹{row.camt.toFixed(2)}</td>
                        <td className="px-4 py-2.5 text-right font-mono">₹{row.samt.toFixed(2)}</td>
                        <td className="px-4 py-2.5 text-right font-mono font-bold">₹{row.val.toFixed(2)}</td>
                      </tr>
                    ))}
                    {(gstr1.hsn?.data || []).length === 0 && (
                      <tr>
                        <td colSpan={8} className="px-4 py-8 text-center text-slate-400">
                          No taxable outward supplies recorded in {month}.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* GSTR-3B View */}
        {activeTab === 'gstr3b' && gstr3b && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="bg-white p-5 rounded-2xl border border-slate-200 space-y-2">
              <p className="text-xs font-bold uppercase text-slate-400">3.1(a) Outward Liability (Net)</p>
              <p className="text-2xl font-black text-slate-900">
                ₹{gstr3b.sup_details.osup_det.txval.toLocaleString('en-IN')}
              </p>
              <div className="text-xs text-slate-600 space-y-1 pt-2 border-t border-slate-100">
                <div className="flex justify-between"><span>IGST</span><span className="font-mono">₹{gstr3b.sup_details.osup_det.iamt.toFixed(2)}</span></div>
                <div className="flex justify-between"><span>CGST</span><span className="font-mono">₹{gstr3b.sup_details.osup_det.camt.toFixed(2)}</span></div>
                <div className="flex justify-between"><span>SGST</span><span className="font-mono">₹{gstr3b.sup_details.osup_det.samt.toFixed(2)}</span></div>
              </div>
            </div>

            <div className="bg-white p-5 rounded-2xl border border-slate-200 space-y-2">
              <p className="text-xs font-bold uppercase text-slate-400">4(A) Eligible Input Tax Credit (ITC)</p>
              <p className="text-2xl font-black text-emerald-700">
                ₹{(gstr3b.itc_elg.taxablePurchaseValue || 0).toLocaleString('en-IN')}
              </p>
              <p className="text-[11px] text-slate-400">From {gstr3b.itc_elg.purchaseCount} received Purchase Order(s)</p>
              <div className="text-xs text-slate-600 space-y-1 pt-2 border-t border-slate-100">
                <div className="flex justify-between"><span>ITC IGST</span><span className="font-mono">₹{(gstr3b.itc_elg.itc_avl[0]?.iamt || 0).toFixed(2)}</span></div>
                <div className="flex justify-between"><span>ITC CGST</span><span className="font-mono">₹{(gstr3b.itc_elg.itc_avl[0]?.camt || 0).toFixed(2)}</span></div>
                <div className="flex justify-between"><span>ITC SGST</span><span className="font-mono">₹{(gstr3b.itc_elg.itc_avl[0]?.samt || 0).toFixed(2)}</span></div>
              </div>
            </div>

            <div className="bg-white p-5 rounded-2xl border border-blue-200 bg-blue-50/30 space-y-2">
              <p className="text-xs font-bold uppercase text-blue-600">6.1 Net GST Payable (Cash)</p>
              <p className="text-2xl font-black text-blue-900">
                ₹{gstr3b.netTaxPayable.total.toLocaleString('en-IN')}
              </p>
              <div className="text-xs text-slate-700 space-y-1 pt-2 border-t border-blue-100">
                <div className="flex justify-between"><span>Payable IGST</span><span className="font-mono font-bold">₹{gstr3b.netTaxPayable.igst.toFixed(2)}</span></div>
                <div className="flex justify-between"><span>Payable CGST</span><span className="font-mono font-bold">₹{gstr3b.netTaxPayable.cgst.toFixed(2)}</span></div>
                <div className="flex justify-between"><span>Payable SGST</span><span className="font-mono font-bold">₹{gstr3b.netTaxPayable.sgst.toFixed(2)}</span></div>
              </div>
            </div>
          </div>
        )}

        {/* E-Way Bill View */}
        {activeTab === 'eway' && (
          <div className="space-y-4">
            <div className="bg-white p-5 rounded-2xl border border-slate-200 grid grid-cols-1 md:grid-cols-5 gap-3 items-end">
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-1">Transporter Name</label>
                <input
                  type="text"
                  value={transporterName}
                  onChange={(e) => setTransporterName(e.target.value)}
                  placeholder="VRL / SafeExpress"
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-1">Transporter GSTIN</label>
                <input
                  type="text"
                  value={transporterId}
                  onChange={(e) => setTransporterId(e.target.value.toUpperCase())}
                  placeholder="27AAACT1234A1Z5"
                  className="w-full px-3 py-2 text-xs font-mono uppercase rounded-xl border border-slate-300"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-1">Vehicle Number</label>
                <input
                  type="text"
                  value={vehicleNumber}
                  onChange={(e) => setVehicleNumber(e.target.value.toUpperCase())}
                  placeholder="MH12AB1234"
                  className="w-full px-3 py-2 text-xs font-mono uppercase rounded-xl border border-slate-300"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-1">Distance (km)</label>
                <input
                  type="number"
                  min="0"
                  value={distanceKm}
                  onChange={(e) => setDistanceKm(e.target.value)}
                  placeholder="120"
                  className="w-full px-3 py-2 text-xs font-mono rounded-xl border border-slate-300"
                />
              </div>
              <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 py-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeBelowThreshold}
                  onChange={(e) => setIncludeBelowThreshold(e.target.checked)}
                  className="rounded border-slate-300"
                />
                Include &lt; ₹50,000
              </label>
            </div>

            <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
                <h2 className="text-sm font-bold text-slate-900">
                  Eligible E-Way Bill Invoices ({ewayData?.totalEligibleCount || 0})
                </h2>
                <span className="text-xs text-slate-500">NIC Schema v{ewayData?.version || '1.0.042024'}</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 text-slate-500 uppercase font-bold">
                    <tr>
                      <th className="px-4 py-2.5">Doc No</th>
                      <th className="px-4 py-2.5">Date</th>
                      <th className="px-4 py-2.5">Buyer</th>
                      <th className="px-4 py-2.5">To GSTIN</th>
                      <th className="px-4 py-2.5 text-right">Invoice Value</th>
                      <th className="px-4 py-2.5 text-right">NIC JSON</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(ewayData?.billLists || []).map((bill) => (
                      <tr key={bill.docNo}>
                        <td className="px-4 py-2.5 font-mono font-bold text-slate-800">{bill.docNo}</td>
                        <td className="px-4 py-2.5 text-slate-600">{bill.docDate}</td>
                        <td className="px-4 py-2.5 font-medium text-slate-800">{bill.toTrdName}</td>
                        <td className="px-4 py-2.5 font-mono text-slate-500">{bill.toGstin}</td>
                        <td className="px-4 py-2.5 text-right font-mono font-bold">
                          ₹{Number(bill.totInvValue || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() => handleDownloadEwayJson(bill.orderId)}
                            className="px-2.5 py-1 rounded-lg bg-blue-50 text-blue-700 hover:bg-blue-100 font-bold text-[11px]"
                          >
                            Export JSON
                          </button>
                        </td>
                      </tr>
                    ))}
                    {(ewayData?.billLists || []).length === 0 && (
                      <tr>
                        <td colSpan={6} className="px-4 py-8 text-center text-slate-400">
                          No invoices matching the E-Way Bill threshold in {month}. Toggle &ldquo;Include &lt; ₹50,000&rdquo; for voluntary E-Way Bills.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </div>
    </AppLayout>
  );
}
