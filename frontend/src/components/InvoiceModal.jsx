import React, { useEffect, useState } from 'react';
import api from '../api/axios';
import { toast } from 'react-toastify';
import { X, Printer, Copy, Send, FileText, Receipt, CheckCircle2, ExternalLink, Loader2, QrCode } from 'lucide-react';

const UpiQrCard = ({ upiQr, compact = false }) => {
  if (!upiQr?.svg) return null;
  const dataUri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(upiQr.svg)}`;

  return (
    <div
      className={`flex flex-col items-center justify-center bg-white border border-slate-200 rounded-xl ${
        compact ? 'p-3 mt-3 max-w-[240px] mx-auto' : 'p-3.5'
      }`}
    >
      <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-700 mb-1.5">
        <QrCode size={13} className="text-blue-600" /> Scan &amp; Pay via UPI
      </div>
      <img
        src={dataUri}
        alt={`UPI QR for ${upiQr.upiId}`}
        className={compact ? 'w-32 h-32' : 'w-36 h-36'}
      />
      <p className="font-mono text-[11px] font-semibold text-slate-800 mt-1.5 break-all text-center">
        {upiQr.upiId}
      </p>
      <p className="text-[11px] font-bold text-emerald-700 mt-0.5">
        ₹{Number(upiQr.amount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
      </p>
    </div>
  );
};

const InvoiceModalBody = ({ orderId, initialPayload = null, invoiceEndpoint = null, hideWhatsAppApi = false, onClose }) => {
  const [loading, setLoading] = useState(!initialPayload);
  const [payload, setPayload] = useState(initialPayload);
  const [viewMode, setViewMode] = useState('invoice'); // 'invoice' | 'thermal'
  const [sending, setSending] = useState(false);

  useEffect(() => {
    if (initialPayload) {
      setPayload(initialPayload);
      setLoading(false);
      return undefined;
    }
    if (!orderId) return undefined;
    let active = true;
    setLoading(true);
    const targetUrl = invoiceEndpoint || `/orders/${orderId}/invoice`;
    api.get(targetUrl)
      .then((res) => {
        if (!active) return;
        setPayload(res.data);
      })
      .catch((err) => {
        if (!active) return;
        toast.error(err.response?.data?.message || 'Failed to load invoice');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [orderId, initialPayload, invoiceEndpoint]);

  const handleCopyThermal = async () => {
    if (!payload?.thermalReceipt) return;
    try {
      await navigator.clipboard.writeText(payload.thermalReceipt);
      toast.success('Thermal receipt copied to clipboard');
    } catch {
      toast.error('Clipboard copy unavailable in this browser');
    }
  };

  const handleSendWhatsApp = async () => {
    const targetOrderId = orderId || payload?.invoice?.orderId;
    if (!targetOrderId) return;
    setSending(true);
    try {
      const res = await api.post(`/orders/${targetOrderId}/send-whatsapp`, {});
      const delivery = res.data?.delivery;
      if (delivery?.sent) {
        toast.success(`Invoice sent via WhatsApp Cloud API (${res.data.invoiceNumber})`);
        setPayload((prev) => (prev ? { ...prev, whatsappSent: true } : prev));
      } else {
        toast.info(delivery?.reason || 'Use the direct WhatsApp link below to send.');
      }
    } catch (err) {
      toast.error(err.response?.data?.message || 'WhatsApp delivery failed');
    } finally {
      setSending(false);
    }
  };

  const invoice = payload?.invoice;
  const isInterState = invoice?.totals?.taxType === 'INTER_STATE';
  const isB2c = invoice?.invoiceType === 'B2C';
  const whatsappLink =
    payload?.whatsappUrl ||
    (payload?.whatsappMessage
      ? `https://wa.me/${String(invoice?.customer?.phoneNumber || '').replace(/\D/g, '')}?text=${encodeURIComponent(payload.whatsappMessage)}`
      : null);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/65 backdrop-blur-xs p-4 print:static print:bg-white print:p-0"
      role="dialog"
      aria-modal="true"
      aria-labelledby="invoice-modal-title"
    >
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden print:max-h-none print:shadow-none print:border-none">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 print:hidden">
          <div className="flex items-center gap-3">
            <h2 id="invoice-modal-title" className="font-bold text-slate-900 text-lg">
              {invoice ? `Invoice ${invoice.invoiceNumber}` : 'Order Invoice & Receipt'}
            </h2>
            {invoice && (
              <span
                className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full border ${
                  isB2c
                    ? 'bg-amber-50 text-amber-700 border-amber-200'
                    : 'bg-blue-50 text-blue-700 border-blue-200'
                }`}
              >
                {isB2c ? 'B2C Retail' : 'B2B Tax'}
              </span>
            )}
            {payload?.whatsappSent && (
              <span className="inline-flex items-center gap-1 text-xs font-bold px-2 py-0.5 rounded-full bg-green-50 text-green-700 border border-green-200">
                <CheckCircle2 size={12} /> Sent on WhatsApp
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
            aria-label="Close invoice modal"
          >
            <X size={20} />
          </button>
        </div>

        {/* Mode Toggle Bar */}
        <div className="flex items-center justify-between px-5 py-3 bg-slate-50 border-b border-slate-200 print:hidden">
          <div className="flex gap-1 bg-white p-1 rounded-lg border border-slate-200">
            <button
              type="button"
              onClick={() => setViewMode('invoice')}
              className={`px-3 py-1.5 rounded-md text-xs font-bold flex items-center gap-1.5 transition ${
                viewMode === 'invoice' ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <FileText size={14} /> A4 GST Invoice
            </button>
            <button
              type="button"
              onClick={() => setViewMode('thermal')}
              className={`px-3 py-1.5 rounded-md text-xs font-bold flex items-center gap-1.5 transition ${
                viewMode === 'thermal' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <Receipt size={14} /> 80mm Thermal
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => window.print()}
              disabled={!invoice}
              className="px-3 py-1.5 rounded-lg text-xs font-bold bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 flex items-center gap-1.5 disabled:opacity-50"
            >
              <Printer size={14} /> Print / PDF
            </button>
            <button
              type="button"
              onClick={handleCopyThermal}
              disabled={!payload?.thermalReceipt}
              className="px-3 py-1.5 rounded-lg text-xs font-bold bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 flex items-center gap-1.5 disabled:opacity-50"
            >
              <Copy size={14} /> Copy Text
            </button>
          </div>
        </div>

        {/* Content */}
        <div className="p-6 overflow-y-auto flex-1">
          {loading ? (
            <div className="py-16 flex flex-col items-center justify-center text-slate-500">
              <Loader2 className="animate-spin mb-2" size={28} />
              <p className="text-sm font-medium">Generating invoice...</p>
            </div>
          ) : !invoice ? (
            <div className="py-12 text-center text-red-500 text-sm font-medium">
              Unable to load invoice for this order.
            </div>
          ) : viewMode === 'thermal' ? (
            <div className="flex flex-col items-center">
              <pre className="bg-slate-950 text-emerald-300 p-5 rounded-xl font-mono text-xs leading-relaxed overflow-x-auto shadow-inner border border-slate-800 print:bg-white print:text-black print:border-none">
                {payload.thermalReceipt}
              </pre>
              <UpiQrCard upiQr={invoice.upiQr} compact />
            </div>
          ) : (
            <div className="space-y-5 text-slate-800">
              <div className="flex justify-between items-start border-b border-slate-200 pb-4">
                <div>
                  <h3 className="text-xl font-black tracking-tight text-slate-900">{invoice.company.name}</h3>
                  <p className="text-xs text-slate-500">{invoice.company.tagline}</p>
                  <p className="text-xs text-slate-500 mt-1">{invoice.company.address}</p>
                  <p className="text-xs font-mono text-slate-600 mt-0.5">GSTIN: {invoice.company.gstin}</p>
                </div>
                <div className="text-right">
                  <span
                    className={`text-[10px] font-bold uppercase tracking-wider px-2.5 py-1 rounded-md border ${
                      isB2c
                        ? 'bg-amber-50 text-amber-700 border-amber-200'
                        : 'bg-blue-50 text-blue-700 border-blue-200'
                    }`}
                  >
                    {invoice.invoiceTitle || 'TAX INVOICE'}
                  </span>
                  <p className="font-mono font-bold text-sm mt-2">{invoice.invoiceNumber}</p>
                  <p className="text-xs text-slate-500">
                    {new Date(invoice.issuedAt).toLocaleDateString('en-IN')}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4 bg-slate-50 p-4 rounded-xl border border-slate-200 text-xs">
                <div>
                  <p className="font-bold uppercase text-slate-400 mb-1">Billed To</p>
                  <p className="font-bold text-slate-900 text-sm">{invoice.customer.shopName}</p>
                  {invoice.customer.ownerName && <p className="text-slate-600">{invoice.customer.ownerName}</p>}
                  {invoice.customer.address && <p className="text-slate-500">{invoice.customer.address}</p>}
                  {invoice.customer.gstNumber && (
                    <p className="font-mono text-slate-600 mt-1">GSTIN: {invoice.customer.gstNumber}</p>
                  )}
                  {invoice.customer.stateCode && (
                    <p className="text-slate-500 mt-0.5">
                      Place of Supply: <span className="font-semibold text-slate-700">{invoice.customer.stateCode} — {invoice.customer.placeOfSupply}</span>
                    </p>
                  )}
                </div>
                <div className="text-right">
                  <p className="font-bold uppercase text-slate-400 mb-1">Order Details</p>
                  <p className="text-slate-700">Rep: <span className="font-bold">{invoice.salesman}</span></p>
                  <p className="text-slate-700">Status: <span className="font-bold">{invoice.status}</span></p>
                  {invoice.paymentMode && (
                    <p className="text-slate-700">Payment: <span className="font-bold">{invoice.paymentMode}</span></p>
                  )}
                  <p className="text-slate-600">
                    Supply: <span className="font-semibold">{isInterState ? 'Inter-State (IGST)' : 'Intra-State (CGST+SGST)'}</span>
                  </p>
                  {invoice.customer.phoneNumber && (
                    <p className="text-slate-600 mt-1">Ph: {invoice.customer.phoneNumber}</p>
                  )}
                </div>
              </div>

              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-100 text-slate-600 uppercase font-bold">
                    <tr>
                      <th className="px-3 py-2.5">#</th>
                      <th className="px-3 py-2.5">Item</th>
                      <th className="px-3 py-2.5">HSN</th>
                      <th className="px-3 py-2.5 text-right">Qty</th>
                      <th className="px-3 py-2.5 text-right">Rate</th>
                      <th className="px-3 py-2.5 text-right">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {invoice.items.map((item) => (
                      <tr key={item.srNo}>
                        <td className="px-3 py-2.5 text-slate-400">{item.srNo}</td>
                        <td className="px-3 py-2.5 font-medium text-slate-800">
                          {item.name}
                          {item.sku && <span className="text-[10px] text-slate-400 ml-1">({item.sku})</span>}
                          {item.isFreeItem && (
                            <span className="ml-1.5 text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
                              FREE
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-slate-500">{item.hsn || '8544'}</td>
                        <td className="px-3 py-2.5 text-right font-mono">{item.quantity}</td>
                        <td className="px-3 py-2.5 text-right font-mono">₹{item.unitPrice.toFixed(2)}</td>
                        <td className="px-3 py-2.5 text-right font-mono font-bold">₹{item.lineTotal.toFixed(2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className={`flex flex-wrap gap-4 items-start ${invoice.upiQr ? 'justify-between' : 'justify-end'}`}>
                {invoice.upiQr && <UpiQrCard upiQr={invoice.upiQr} />}

                <div className="w-full max-w-xs space-y-1.5 text-xs bg-slate-50 p-4 rounded-xl border border-slate-200 ml-auto">
                  <div className="flex justify-between text-slate-600">
                    <span>Gross Subtotal</span>
                    <span className="font-mono">₹{invoice.totals.grossTotal.toFixed(2)}</span>
                  </div>
                  {invoice.totals.discountApplied > 0 && (
                    <div className="flex justify-between text-green-700">
                      <span>Discount</span>
                      <span className="font-mono">-₹{invoice.totals.discountApplied.toFixed(2)}</span>
                    </div>
                  )}
                  <div className="flex justify-between text-slate-500">
                    <span>Taxable Value</span>
                    <span className="font-mono">₹{invoice.totals.taxableValue.toFixed(2)}</span>
                  </div>
                  {isInterState ? (
                    <div className="flex justify-between text-slate-500">
                      <span>IGST ({invoice.totals.gstRate}%)</span>
                      <span className="font-mono">₹{(invoice.totals.igst || 0).toFixed(2)}</span>
                    </div>
                  ) : (
                    <>
                      <div className="flex justify-between text-slate-500">
                        <span>CGST ({invoice.totals.gstRate / 2}%)</span>
                        <span className="font-mono">₹{(invoice.totals.cgst || 0).toFixed(2)}</span>
                      </div>
                      <div className="flex justify-between text-slate-500">
                        <span>SGST ({invoice.totals.gstRate / 2}%)</span>
                        <span className="font-mono">₹{(invoice.totals.sgst || 0).toFixed(2)}</span>
                      </div>
                    </>
                  )}
                  <div className="flex justify-between text-sm font-black text-slate-900 pt-2 border-t border-slate-300">
                    <span>Net Payable</span>
                    <span className="font-mono">₹{invoice.totals.grandTotal.toLocaleString('en-IN')}</span>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        {invoice && (
          <div className="px-5 py-4 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 print:hidden">
            {whatsappLink ? (
              <a
                href={whatsappLink}
                target="_blank"
                rel="noopener noreferrer"
                className="px-4 py-2 rounded-xl text-xs font-bold bg-white border border-green-300 text-green-700 hover:bg-green-50 flex items-center gap-1.5 transition"
              >
                <ExternalLink size={14} /> Open in WhatsApp
              </a>
            ) : <span />}
            {!hideWhatsAppApi && (
              <button
                type="button"
                onClick={handleSendWhatsApp}
                disabled={sending}
                className="px-5 py-2.5 rounded-xl text-xs font-bold bg-green-600 hover:bg-green-700 text-white flex items-center gap-2 transition disabled:opacity-50"
              >
                {sending ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
                {sending ? 'Sending...' : 'Send via WhatsApp API'}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

const InvoiceModal = ({ orderId, initialPayload = null, invoiceEndpoint = null, hideWhatsAppApi = false, onClose }) => {
  if (!orderId && !initialPayload) return null;
  return (
    <InvoiceModalBody
      orderId={orderId}
      initialPayload={initialPayload}
      invoiceEndpoint={invoiceEndpoint}
      hideWhatsAppApi={hideWhatsAppApi}
      onClose={onClose}
    />
  );
};

export default InvoiceModal;
