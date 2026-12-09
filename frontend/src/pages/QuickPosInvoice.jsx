import React, { useEffect, useState, useRef, useMemo, useCallback } from 'react';
import { toast } from 'react-toastify';
import {
  Zap,
  Barcode,
  Plus,
  Trash2,
  CreditCard,
  Banknote,
  Smartphone,
  Building2,
  UserRound,
  Receipt,
  Loader2,
  Keyboard,
} from 'lucide-react';
import api from '../api/axios';
import AppLayout from '../components/layout/AppLayout';
import InvoiceModal from '../components/InvoiceModal';
import {
  INDIAN_STATES,
  estimatePosTotals,
  isEwayBillEligible,
} from '../utils/gstPosHelper';
import { generateClientSyncId } from '../utils/offlineSync';

export default function QuickPosInvoice() {
  const [products, setProducts] = useState([]);
  const [retailers, setRetailers] = useState([]);
  const [loadingMaster, setLoadingMaster] = useState(true);

  const [invoiceType, setInvoiceType] = useState('B2C'); // 'B2C' | 'B2B'
  const [retailerId, setRetailerId] = useState('');
  const [walkInName, setWalkInName] = useState('');
  const [walkInPhone, setWalkInPhone] = useState('');
  const [placeOfSupplyStateCode, setPlaceOfSupplyStateCode] = useState('27');
  const [paymentMode, setPaymentMode] = useState('Cash');
  const [referenceNumber, setReferenceNumber] = useState('');
  const [promoCode, setPromoCode] = useState('');

  const [scanInput, setScanInput] = useState('');
  const [cart, setCart] = useState([]);
  const [submitting, setSubmitting] = useState(false);
  const [generatedPayload, setGeneratedPayload] = useState(null);

  const scanRef = useRef(null);

  useEffect(() => {
    let active = true;
    setLoadingMaster(true);
    Promise.all([
      api.get('/products?limit=200').catch(() => ({ data: [] })),
      api.get('/retailers?limit=200').catch(() => ({ data: [] })),
    ])
      .then(([prodRes, retRes]) => {
        if (!active) return;
        const pList = Array.isArray(prodRes.data) ? prodRes.data : prodRes.data?.data || prodRes.data?.products || [];
        const rList = Array.isArray(retRes.data) ? retRes.data : retRes.data?.data || retRes.data?.retailers || [];
        setProducts(pList);
        setRetailers(rList.filter((r) => String(r.tagName || '').toUpperCase() !== 'WALK-IN'));
      })
      .finally(() => {
        if (active) setLoadingMaster(false);
      });
    return () => { active = false; };
  }, []);

  const selectedRetailer = useMemo(
    () => retailers.find((r) => String(r._id) === String(retailerId)) || null,
    [retailers, retailerId]
  );

  // When switching to B2C, disallow Credit payment mode
  useEffect(() => {
    if (invoiceType === 'B2C' && paymentMode === 'Credit') {
      setPaymentMode('Cash');
    }
  }, [invoiceType, paymentMode]);

  const filteredProducts = useMemo(() => {
    const q = scanInput.trim().toLowerCase();
    if (!q) return products.slice(0, 8);
    return products
      .filter((p) => {
        const name = String(p.name || '').toLowerCase();
        const sku = String(p.sku || '').toLowerCase();
        const barcode = String(p.barcode || '').toLowerCase();
        return name.includes(q) || sku.includes(q) || barcode.includes(q);
      })
      .slice(0, 8);
  }, [products, scanInput]);

  const addProductToCart = useCallback((prod) => {
    if (!prod?._id) return;
    const stock = Number(prod.inventory?.stockCount ?? 0);
    if (stock <= 0) {
      toast.warning(`${prod.name} is currently out of stock.`);
      return;
    }
    setCart((prev) => {
      const existing = prev.find((item) => String(item.product) === String(prod._id));
      if (existing) {
        if (existing.quantity + 1 > stock) {
          toast.warning(`Only ${stock} unit(s) available for ${prod.name}.`);
          return prev;
        }
        return prev.map((item) =>
          String(item.product) === String(prod._id)
            ? { ...item, quantity: item.quantity + 1 }
            : item
        );
      }
      return [
        ...prev,
        {
          product: prod._id,
          name: prod.name,
          sku: prod.sku,
          hsnCode: prod.hsnCode || '8544',
          unitPrice: Number(prod.basePrice || prod.mrp || 0),
          quantity: 1,
          stock,
        },
      ];
    });
    setScanInput('');
    scanRef.current?.focus();
  }, []);

  const handleScanEnter = (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const q = scanInput.trim().toLowerCase();
    if (!q) return;

    const exact = products.find(
      (p) =>
        String(p.barcode || '').toLowerCase() === q ||
        String(p.sku || '').toLowerCase() === q
    );
    if (exact) {
      addProductToCart(exact);
      return;
    }
    if (filteredProducts.length > 0) {
      addProductToCart(filteredProducts[0]);
      return;
    }
    toast.error(`No product found matching "${scanInput.trim()}"`);
  };

  const updateCartQty = (productId, nextQty) => {
    const qty = Number(nextQty);
    if (!Number.isFinite(qty) || qty <= 0) {
      setCart((prev) => prev.filter((item) => String(item.product) !== String(productId)));
      return;
    }
    setCart((prev) =>
      prev.map((item) => {
        if (String(item.product) !== String(productId)) return item;
        const clamped = Math.min(qty, item.stock || qty);
        return { ...item, quantity: clamped };
      })
    );
  };

  const totals = useMemo(
    () =>
      estimatePosTotals({
        items: cart,
        invoiceType,
        buyerGstin: selectedRetailer?.gstNumber || '',
        placeOfSupplyStateCode: invoiceType === 'B2C' ? placeOfSupplyStateCode : '',
      }),
    [cart, invoiceType, selectedRetailer, placeOfSupplyStateCode]
  );

  const handleCheckout = useCallback(async () => {
    if (cart.length === 0) {
      toast.warning('Add at least one item before generating the POS invoice.');
      return;
    }
    if (invoiceType === 'B2B' && !retailerId) {
      toast.warning('Select a B2B Retailer or switch to B2C Walk-In mode.');
      return;
    }
    if (invoiceType === 'B2C' && paymentMode === 'Credit') {
      toast.error('Walk-in B2C counter sales require immediate Cash, UPI, or Card settlement.');
      return;
    }

    setSubmitting(true);
    try {
      const clientSyncId = generateClientSyncId();
      const body = {
        invoiceType,
        retailerId: invoiceType === 'B2B' ? retailerId : null,
        walkInCustomer: invoiceType === 'B2C' ? { name: walkInName, phone: walkInPhone } : undefined,
        placeOfSupplyStateCode: invoiceType === 'B2C' ? placeOfSupplyStateCode : undefined,
        paymentMode,
        referenceNumber,
        promoCode: promoCode.trim() || undefined,
        clientSyncId,
        items: cart.map((it) => ({
          product: it.product,
          quantity: it.quantity,
        })),
      };

      const res = await api.post('/orders/quick-pos', body, {
        headers: { 'Idempotency-Key': clientSyncId },
      });

      toast.success(`POS Invoice ${res.data?.invoice?.invoiceNumber || ''} generated!`);
      if (Array.isArray(res.data?.warnings) && res.data.warnings.length > 0) {
        res.data.warnings.forEach((w) => toast.info(w));
      }

      setGeneratedPayload(res.data);
      setCart([]);
      setWalkInName('');
      setWalkInPhone('');
      setReferenceNumber('');
      setPromoCode('');

      // Refresh local stock counts
      api.get('/products?limit=200')
        .then((pRes) => {
          const list = Array.isArray(pRes.data) ? pRes.data : pRes.data?.data || pRes.data?.products || [];
          setProducts(list);
        })
        .catch(() => {});
    } catch (err) {
      toast.error(err.response?.data?.message || 'Quick POS checkout failed');
    } finally {
      setSubmitting(false);
    }
  }, [cart, invoiceType, retailerId, walkInName, walkInPhone, placeOfSupplyStateCode, paymentMode, referenceNumber, promoCode]);

  // Keyboard shortcuts: F2 focus SKU/barcode, F9 submit checkout
  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'F2') {
        e.preventDefault();
        scanRef.current?.focus();
      } else if (e.key === 'F9') {
        e.preventDefault();
        if (!submitting) handleCheckout();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleCheckout, submitting]);

  const ewayFlag = isEwayBillEligible(totals.grossTotal);

  return (
    <AppLayout title="Quick POS Counter" breadcrumb={['Sales', 'Quick POS']}>
      <div className="p-6 max-w-7xl mx-auto space-y-6">
        {/* Header Banner */}
        <div className="flex flex-wrap items-center justify-between gap-4 bg-white p-5 rounded-2xl border border-slate-200 shadow-xs">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-xl bg-blue-600 text-white flex items-center justify-center">
              <Zap size={22} />
            </div>
            <div>
              <h1 className="text-xl font-black text-slate-900">Quick Invoice &amp; Counter POS</h1>
              <p className="text-xs text-slate-500">
                Instant B2C Walk-In or B2B Counter billing with live GST split, FEFO stock deduction &amp; dynamic UPI QR.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs text-slate-500 bg-slate-50 px-3 py-2 rounded-xl border border-slate-200">
            <Keyboard size={14} className="text-slate-400" />
            <span><kbd className="font-mono font-bold px-1.5 py-0.5 bg-white border rounded">F2</kbd> Scan SKU</span>
            <span className="text-slate-300">|</span>
            <span><kbd className="font-mono font-bold px-1.5 py-0.5 bg-white border rounded">Enter</kbd> Add</span>
            <span className="text-slate-300">|</span>
            <span><kbd className="font-mono font-bold px-1.5 py-0.5 bg-white border rounded">F9</kbd> Bill &amp; Print</span>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Left: Product Scanner + Cart */}
          <div className="lg:col-span-7 space-y-4">
            <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs space-y-4">
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-500">
                Scan Barcode / Type SKU or Product Name (F2)
              </label>
              <div className="relative">
                <Barcode size={18} className="absolute left-3.5 top-3 text-slate-400" />
                <input
                  ref={scanRef}
                  type="text"
                  value={scanInput}
                  onChange={(e) => setScanInput(e.target.value)}
                  onKeyDown={handleScanEnter}
                  placeholder="Scan barcode, enter SKU (e.g. FIN-15), or search product name..."
                  className="w-full pl-10 pr-4 py-2.5 text-sm rounded-xl border border-slate-300 focus:border-blue-500 focus:ring-2 focus:ring-blue-100 outline-none"
                  autoFocus
                />
              </div>

              {loadingMaster ? (
                <div className="py-6 flex items-center justify-center text-xs text-slate-400 gap-2">
                  <Loader2 size={16} className="animate-spin" /> Loading catalog...
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {filteredProducts.map((p) => (
                    <button
                      key={p._id}
                      type="button"
                      onClick={() => addProductToCart(p)}
                      className="flex items-center justify-between p-3 text-left rounded-xl border border-slate-200 hover:border-blue-400 hover:bg-blue-50/40 transition"
                    >
                      <div className="min-w-0 pr-2">
                        <p className="text-xs font-bold text-slate-900 truncate">{p.name}</p>
                        <p className="text-[11px] font-mono text-slate-500">
                          {p.sku} · Stock: {p.inventory?.stockCount ?? 0}
                        </p>
                      </div>
                      <div className="text-right shrink-0">
                        <p className="text-xs font-bold text-slate-900">₹{Number(p.basePrice || 0).toFixed(0)}</p>
                        <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-blue-600">
                          <Plus size={11} /> Add
                        </span>
                      </div>
                    </button>
                  ))}
                  {filteredProducts.length === 0 && (
                    <p className="col-span-2 text-center py-4 text-xs text-slate-400">
                      No matching active products found.
                    </p>
                  )}
                </div>
              )}
            </div>

            {/* Cart Table */}
            <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
                <h2 className="text-sm font-bold text-slate-900">POS Cart ({cart.length} item{cart.length === 1 ? '' : 's'})</h2>
                {cart.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setCart([])}
                    className="text-xs font-semibold text-red-600 hover:underline"
                  >
                    Clear Cart
                  </button>
                )}
              </div>
              {cart.length === 0 ? (
                <div className="p-10 text-center text-xs text-slate-400">
                  Scan a barcode or click a product above to begin billing.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 text-slate-500 uppercase font-bold">
                      <tr>
                        <th className="px-4 py-2.5">Item</th>
                        <th className="px-4 py-2.5 text-right">Rate</th>
                        <th className="px-4 py-2.5 text-center">Qty</th>
                        <th className="px-4 py-2.5 text-right">Total</th>
                        <th className="px-4 py-2.5 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {cart.map((item) => (
                        <tr key={item.product}>
                          <td className="px-4 py-3">
                            <p className="font-bold text-slate-800">{item.name}</p>
                            <p className="text-[10px] font-mono text-slate-400">{item.sku} · HSN {item.hsnCode}</p>
                          </td>
                          <td className="px-4 py-3 text-right font-mono">₹{item.unitPrice.toFixed(2)}</td>
                          <td className="px-4 py-3 text-center">
                            <input
                              type="number"
                              min="1"
                              max={item.stock}
                              value={item.quantity}
                              onChange={(e) => updateCartQty(item.product, e.target.value)}
                              className="w-16 text-center font-mono font-bold py-1 border border-slate-300 rounded-lg"
                            />
                          </td>
                          <td className="px-4 py-3 text-right font-mono font-bold text-slate-900">
                            ₹{(item.unitPrice * item.quantity).toFixed(2)}
                          </td>
                          <td className="px-4 py-3 text-right">
                            <button
                              type="button"
                              onClick={() => updateCartQty(item.product, 0)}
                              className="p-1.5 text-slate-400 hover:text-red-600 rounded-lg"
                              aria-label={`Remove ${item.name}`}
                            >
                              <Trash2 size={14} />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          {/* Right: Customer Mode, Payment & Tax Summary */}
          <div className="lg:col-span-5 space-y-4">
            <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs space-y-4">
              {/* Invoice Mode Toggle */}
              <div className="grid grid-cols-2 gap-2 p-1 bg-slate-100 rounded-xl">
                <button
                  type="button"
                  onClick={() => setInvoiceType('B2C')}
                  className={`py-2 px-3 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition ${
                    invoiceType === 'B2C' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500'
                  }`}
                >
                  <UserRound size={14} /> B2C Walk-In
                </button>
                <button
                  type="button"
                  onClick={() => setInvoiceType('B2B')}
                  className={`py-2 px-3 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition ${
                    invoiceType === 'B2B' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500'
                  }`}
                >
                  <Building2 size={14} /> B2B Retailer
                </button>
              </div>

              {invoiceType === 'B2C' ? (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-500 mb-1">Customer Name (Optional)</label>
                      <input
                        type="text"
                        value={walkInName}
                        onChange={(e) => setWalkInName(e.target.value)}
                        placeholder="Walk-in Customer"
                        className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-500 mb-1">Phone (Optional)</label>
                      <input
                        type="text"
                        value={walkInPhone}
                        onChange={(e) => setWalkInPhone(e.target.value)}
                        placeholder="10-digit mobile"
                        className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-500 mb-1">Place of Supply (State)</label>
                    <select
                      value={placeOfSupplyStateCode}
                      onChange={(e) => setPlaceOfSupplyStateCode(e.target.value)}
                      className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 bg-white"
                    >
                      {INDIAN_STATES.map((st) => (
                        <option key={st.code} value={st.code}>
                          {st.code} — {st.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              ) : (
                <div className="space-y-2">
                  <label className="block text-[11px] font-bold text-slate-500">Select B2B Retailer</label>
                  <select
                    value={retailerId}
                    onChange={(e) => setRetailerId(e.target.value)}
                    className="w-full px-3 py-2.5 text-xs rounded-xl border border-slate-300 bg-white"
                  >
                    <option value="">-- Choose Registered Shop --</option>
                    {retailers.map((r) => (
                      <option key={r._id} value={r._id}>
                        {r.shopName} ({r.gstNumber || 'Unregistered'})
                      </option>
                    ))}
                  </select>
                  {selectedRetailer && (
                    <p className="text-[11px] text-slate-500">
                      Tier: <span className="font-bold text-slate-700">{selectedRetailer.pricingTier || 'Retailer'}</span> ·
                      GSTIN: <span className="font-mono">{selectedRetailer.gstNumber || 'URP'}</span>
                    </p>
                  )}
                </div>
              )}

              {/* Payment Mode */}
              <div className="space-y-2">
                <label className="block text-[11px] font-bold text-slate-500">Settlement Mode</label>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {[
                    { id: 'Cash', icon: Banknote },
                    { id: 'UPI', icon: Smartphone },
                    { id: 'Card', icon: CreditCard },
                    { id: 'Credit', icon: Receipt, disabled: invoiceType === 'B2C' },
                  ].map((mode) => {
                    const Icon = mode.icon;
                    return (
                      <button
                        key={mode.id}
                        type="button"
                        disabled={mode.disabled}
                        onClick={() => setPaymentMode(mode.id)}
                        className={`py-2 px-2 rounded-xl border text-xs font-bold flex items-center justify-center gap-1 transition ${
                          paymentMode === mode.id
                            ? 'bg-blue-600 text-white border-blue-600'
                            : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                        } disabled:opacity-40 disabled:cursor-not-allowed`}
                      >
                        <Icon size={13} /> {mode.id}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-500 mb-1">UTR / Ref No. (Optional)</label>
                  <input
                    type="text"
                    value={referenceNumber}
                    onChange={(e) => setReferenceNumber(e.target.value)}
                    placeholder="UPI ref / Card slip"
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-500 mb-1">Promo Code (Optional)</label>
                  <input
                    type="text"
                    value={promoCode}
                    onChange={(e) => setPromoCode(e.target.value.toUpperCase())}
                    placeholder="FESTIVE10"
                    className="w-full px-3 py-2 text-xs font-mono uppercase rounded-xl border border-slate-300"
                  />
                </div>
              </div>

              {/* Live GST Breakdown */}
              <div className="bg-slate-50 p-4 rounded-xl border border-slate-200 space-y-1.5 text-xs">
                <div className="flex justify-between text-slate-600">
                  <span>Taxable Value</span>
                  <span className="font-mono">₹{totals.taxableValue.toFixed(2)}</span>
                </div>
                {totals.taxType === 'INTER_STATE' ? (
                  <div className="flex justify-between text-indigo-700 font-semibold">
                    <span>IGST (18% · Inter-State POS {totals.placeOfSupplyStateCode})</span>
                    <span className="font-mono">₹{totals.igst.toFixed(2)}</span>
                  </div>
                ) : (
                  <>
                    <div className="flex justify-between text-slate-600">
                      <span>CGST (9%)</span>
                      <span className="font-mono">₹{totals.cgst.toFixed(2)}</span>
                    </div>
                    <div className="flex justify-between text-slate-600">
                      <span>SGST (9%)</span>
                      <span className="font-mono">₹{totals.sgst.toFixed(2)}</span>
                    </div>
                  </>
                )}
                <div className="flex justify-between text-base font-black text-slate-900 pt-2 border-t border-slate-300">
                  <span>Est. Bill Total</span>
                  <span className="font-mono">₹{totals.grossTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                </div>
                {ewayFlag && (
                  <p className="text-[11px] font-semibold text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5 mt-2">
                    Invoice &ge; ₹50,000 — eligible for NIC E-Way Bill export under GST Filing Console.
                  </p>
                )}
              </div>

              <button
                type="button"
                onClick={handleCheckout}
                disabled={submitting || cart.length === 0}
                className="w-full py-3.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-sm flex items-center justify-center gap-2 shadow-sm transition disabled:opacity-50"
              >
                {submitting ? <Loader2 size={16} className="animate-spin" /> : <Receipt size={16} />}
                {submitting ? 'Generating Invoice...' : 'Complete Sale & Print Invoice (F9)'}
              </button>
            </div>
          </div>
        </div>
      </div>

      <InvoiceModal
        orderId={generatedPayload?.order?._id}
        initialPayload={generatedPayload}
        onClose={() => setGeneratedPayload(null)}
      />
    </AppLayout>
  );
}
