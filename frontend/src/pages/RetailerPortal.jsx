import React, { useEffect, useState, useMemo, useCallback } from 'react';
import { toast } from 'react-toastify';
import {
  Store,
  ShoppingBag,
  Gift,
  Award,
  Wallet,
  Search,
  Plus,
  Trash2,
  Receipt,
  Loader2,
  PackageCheck,
} from 'lucide-react';
import api from '../api/axios';
import AppLayout from '../components/layout/AppLayout';
import InvoiceModal from '../components/InvoiceModal';
import ConfirmDialog from '../components/ConfirmDialog';
import { generateClientSyncId } from '../utils/offlineSync';
import { getLoyaltyTypeBadge } from '../utils/portalLoyaltyHelper';

export default function RetailerPortal() {
  const [activeTab, setActiveTab] = useState('catalog'); // 'catalog' | 'orders' | 'ledger'
  const [loading, setLoading] = useState(true);
  const [dashboard, setDashboard] = useState(null);
  const [catalog, setCatalog] = useState([]);
  const [schemes, setSchemes] = useState([]);
  const [orders, setOrders] = useState([]);
  const [ledger, setLedger] = useState({ collections: [], loyaltyEntries: [] });

  const [keyword, setKeyword] = useState('');
  const [cart, setCart] = useState([]);
  const [paymentTerms, setPaymentTerms] = useState('Credit');
  const [promoCode, setPromoCode] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submittingOrder, setSubmittingOrder] = useState(false);
  const [selectedInvoiceOrderId, setSelectedInvoiceOrderId] = useState(null);

  const loadPortalData = useCallback(async () => {
    setLoading(true);
    try {
      const [dashRes, catRes, schRes, ordRes, ledRes] = await Promise.all([
        api.get('/portal/dashboard'),
        api.get('/portal/catalog?limit=200'),
        api.get('/portal/schemes'),
        api.get('/portal/orders?limit=100'),
        api.get('/portal/ledger?limit=100'),
      ]);
      setDashboard(dashRes.data);
      setCatalog(Array.isArray(catRes.data?.data) ? catRes.data.data : []);
      setSchemes(Array.isArray(schRes.data?.data) ? schRes.data.data : []);
      setOrders(Array.isArray(ordRes.data?.data) ? ordRes.data.data : []);
      setLedger({
        collections: Array.isArray(ledRes.data?.collections) ? ledRes.data.collections : [],
        loyaltyEntries: Array.isArray(ledRes.data?.loyaltyEntries) ? ledRes.data.loyaltyEntries : [],
      });
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to load B2B Portal');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadPortalData();
  }, [loadPortalData]);

  const filteredCatalog = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    if (!q) return catalog;
    return catalog.filter(
      (p) =>
        String(p.name || '').toLowerCase().includes(q) ||
        String(p.sku || '').toLowerCase().includes(q) ||
        String(p.brand || '').toLowerCase().includes(q)
    );
  }, [catalog, keyword]);

  const addToCart = (prod) => {
    if (!prod.inStock) {
      toast.warning(`${prod.name} is out of stock.`);
      return;
    }
    setCart((prev) => {
      const existing = prev.find((item) => String(item.product) === String(prod._id));
      if (existing) {
        return prev.map((item) =>
          String(item.product) === String(prod._id)
            ? { ...item, quantity: Math.min(item.quantity + 1, prod.stockCount || item.quantity + 1) }
            : item
        );
      }
      return [
        ...prev,
        {
          product: prod._id,
          name: prod.name,
          sku: prod.sku,
          unitPrice: Number(prod.effectivePrice || prod.basePrice || 0),
          quantity: 1,
          stockCount: prod.stockCount || 100,
        },
      ];
    });
  };

  const updateCartQty = (productId, nextQty) => {
    const qty = Number(nextQty);
    if (!Number.isFinite(qty) || qty <= 0) {
      setCart((prev) => prev.filter((item) => String(item.product) !== String(productId)));
      return;
    }
    setCart((prev) =>
      prev.map((item) =>
        String(item.product) === String(productId)
          ? { ...item, quantity: Math.min(qty, item.stockCount || qty) }
          : item
      )
    );
  };

  const estimatedSubtotal = useMemo(
    () => cart.reduce((sum, it) => sum + it.unitPrice * it.quantity, 0),
    [cart]
  );

  const submitPortalOrder = async () => {
    setConfirmOpen(false);
    if (cart.length === 0) return;

    setSubmittingOrder(true);
    try {
      const clientSyncId = generateClientSyncId();
      const res = await api.post(
        '/portal/orders',
        {
          items: cart.map((c) => ({ product: c.product, quantity: c.quantity })),
          paymentTerms,
          promoCode: promoCode.trim() || undefined,
          clientSyncId,
        },
        { headers: { 'Idempotency-Key': clientSyncId } }
      );
      toast.success(res.data?.message || 'Portal order placed!');
      if (Array.isArray(res.data?.warnings)) {
        res.data.warnings.forEach((w) => toast.info(w));
      }
      setCart([]);
      setPromoCode('');
      setActiveTab('orders');
      loadPortalData();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to submit order');
    } finally {
      setSubmittingOrder(false);
    }
  };

  const summary = dashboard?.summary || {};
  const retailer = dashboard?.retailer || {};

  return (
    <AppLayout title="B2B Retailer Self-Service Portal" breadcrumb={['Portal', 'My Store']}>
      <div className="max-w-7xl mx-auto space-y-6">
        {/* Account Banner */}
        <div className="bg-white p-5 rounded-2xl border border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-xl bg-indigo-600 text-white flex items-center justify-center">
              <Store size={22} />
            </div>
            <div>
              <h1 className="text-xl font-black text-slate-900">
                {retailer.shopName || 'Retailer B2B Portal'}
              </h1>
              <p className="text-xs text-slate-500">
                Tier: <span className="font-bold text-slate-700">{retailer.pricingTier || 'Retailer'}</span> ·
                GSTIN: <span className="font-mono">{retailer.gstNumber || 'Unregistered'}</span>
              </p>
            </div>
          </div>

          <div className="flex gap-2">
            {[
              { id: 'catalog', label: 'Catalog & Order', icon: ShoppingBag },
              { id: 'orders', label: `Orders (${orders.length})`, icon: PackageCheck },
              { id: 'ledger', label: 'Ledger & Loyalty', icon: Wallet },
            ].map((tab) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition ${
                    activeTab === tab.id
                      ? 'bg-indigo-600 text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  <Icon size={14} /> {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* KPI Cards */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white p-4 rounded-2xl border border-slate-200">
            <p className="text-[11px] font-bold uppercase text-slate-400">Outstanding Balance</p>
            <p className="text-2xl font-black text-slate-900 mt-1">
              ₹{Number(summary.outstandingBalance || 0).toLocaleString('en-IN')}
            </p>
          </div>
          <div className="bg-white p-4 rounded-2xl border border-slate-200">
            <p className="text-[11px] font-bold uppercase text-slate-400">Available Credit</p>
            <p className="text-2xl font-black text-emerald-700 mt-1">
              ₹{Number(summary.availableCredit || 0).toLocaleString('en-IN')}
            </p>
            <p className="text-[10px] text-slate-400">Limit ₹{Number(summary.creditLimit || 0).toLocaleString('en-IN')}</p>
          </div>
          <div className="bg-white p-4 rounded-2xl border border-slate-200">
            <p className="text-[11px] font-bold uppercase text-slate-400 flex items-center gap-1">
              <Award size={12} className="text-amber-500" /> Loyalty Points
            </p>
            <p className="text-2xl font-black text-amber-600 mt-1">
              {Number(summary.loyaltyPoints || 0).toLocaleString('en-IN')} pts
            </p>
          </div>
          <div className="bg-white p-4 rounded-2xl border border-slate-200">
            <p className="text-[11px] font-bold uppercase text-slate-400">Orders Status</p>
            <p className="text-xl font-black text-blue-700 mt-1">
              {summary.pendingOrders || 0} Pending · {summary.deliveredOrders || 0} Delivered
            </p>
          </div>
        </div>

        {loading ? (
          <div className="py-16 flex items-center justify-center text-slate-500 text-sm gap-2">
            <Loader2 size={18} className="animate-spin" /> Loading portal data...
          </div>
        ) : activeTab === 'catalog' ? (
          <div className="space-y-5">
            {/* Active Schemes Strip */}
            {schemes.length > 0 && (
              <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 space-y-2">
                <div className="flex items-center gap-2 text-xs font-bold uppercase text-amber-800">
                  <Gift size={14} /> Active Trade Schemes For Your Tier
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                  {schemes.slice(0, 6).map((s) => (
                    <div key={s._id} className="bg-white p-3 rounded-xl border border-amber-100 text-xs">
                      <p className="font-bold text-slate-900">{s.name}</p>
                      <p className="text-[11px] text-slate-500">
                        {s.type} {s.code ? `· Code: ${s.code}` : ''}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              {/* Catalog List */}
              <div className="lg:col-span-7 bg-white p-5 rounded-2xl border border-slate-200 space-y-4">
                <div className="relative">
                  <Search size={16} className="absolute left-3.5 top-3 text-slate-400" />
                  <input
                    type="text"
                    value={keyword}
                    onChange={(e) => setKeyword(e.target.value)}
                    placeholder="Search catalog by name, SKU, or brand..."
                    className="w-full pl-10 pr-4 py-2.5 text-xs rounded-xl border border-slate-300"
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-h-[520px] overflow-y-auto pr-1">
                  {filteredCatalog.map((prod) => (
                    <div
                      key={prod._id}
                      className="p-3.5 rounded-xl border border-slate-200 flex flex-col justify-between gap-2"
                    >
                      <div>
                        <p className="text-xs font-bold text-slate-900">{prod.name}</p>
                        <p className="text-[11px] font-mono text-slate-500">
                          {prod.sku} · {prod.brand}
                        </p>
                      </div>
                      <div className="flex items-center justify-between pt-2 border-t border-slate-100">
                        <div>
                          <p className="text-sm font-black text-slate-900">
                            ₹{Number(prod.effectivePrice || 0).toFixed(2)}
                          </p>
                          {prod.effectivePrice < prod.basePrice && (
                            <p className="text-[10px] text-emerald-600 font-bold">
                              Tier rate (MRP ₹{prod.mrp})
                            </p>
                          )}
                        </div>
                        <button
                          type="button"
                          disabled={!prod.inStock}
                          onClick={() => addToCart(prod)}
                          className="px-3 py-1.5 rounded-lg text-xs font-bold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-40 flex items-center gap-1"
                        >
                          <Plus size={12} /> {prod.inStock ? 'Add' : 'Out'}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Order Cart */}
              <div className="lg:col-span-5 bg-white p-5 rounded-2xl border border-slate-200 space-y-4 h-fit">
                <h2 className="text-sm font-bold text-slate-900">Self-Service Order Cart</h2>
                {cart.length === 0 ? (
                  <p className="py-8 text-center text-xs text-slate-400">Add items from your catalog to place a B2B order.</p>
                ) : (
                  <div className="space-y-2 max-h-72 overflow-y-auto">
                    {cart.map((it) => (
                      <div key={it.product} className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-50 text-xs">
                        <div className="min-w-0">
                          <p className="font-bold text-slate-800 truncate">{it.name}</p>
                          <p className="text-[10px] text-slate-500">₹{it.unitPrice.toFixed(2)} / unit</p>
                        </div>
                        <div className="flex items-center gap-2">
                          <input
                            type="number"
                            min="1"
                            max={it.stockCount}
                            value={it.quantity}
                            onChange={(e) => updateCartQty(it.product, e.target.value)}
                            className="w-14 text-center py-1 border border-slate-300 rounded-lg font-mono font-bold"
                          />
                          <button
                            type="button"
                            onClick={() => updateCartQty(it.product, 0)}
                            className="p-1 text-slate-400 hover:text-red-600"
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3 pt-2 border-t border-slate-100">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-500 mb-1">Payment Terms</label>
                    <select
                      value={paymentTerms}
                      onChange={(e) => setPaymentTerms(e.target.value)}
                      className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 bg-white"
                    >
                      <option value="Credit">Credit Terms</option>
                      <option value="Ready Cash">Ready Cash (2% off)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-500 mb-1">Promo Code</label>
                    <input
                      type="text"
                      value={promoCode}
                      onChange={(e) => setPromoCode(e.target.value.toUpperCase())}
                      placeholder="Optional code"
                      className="w-full px-3 py-2 text-xs font-mono uppercase rounded-xl border border-slate-300"
                    />
                  </div>
                </div>

                <div className="flex justify-between items-center text-sm font-black text-slate-900 pt-2">
                  <span>Estimated Total</span>
                  <span>₹{estimatedSubtotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                </div>

                <button
                  type="button"
                  disabled={cart.length === 0 || submittingOrder}
                  onClick={() => setConfirmOpen(true)}
                  className="w-full py-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs disabled:opacity-50"
                >
                  {submittingOrder ? 'Placing Order...' : 'Place B2B Order'}
                </button>
              </div>
            </div>
          </div>
        ) : activeTab === 'orders' ? (
          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 text-slate-500 uppercase font-bold">
                  <tr>
                    <th className="px-4 py-3">Order Date</th>
                    <th className="px-4 py-3">Items</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Net Payable</th>
                    <th className="px-4 py-3 text-right">Invoice &amp; UPI QR</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {orders.map((o) => (
                    <tr key={o._id}>
                      <td className="px-4 py-3 text-slate-600">
                        {new Date(o.createdAt).toLocaleDateString('en-IN')}
                      </td>
                      <td className="px-4 py-3 font-medium text-slate-800">
                        {(o.items || []).map((i) => `${i.product?.name || 'SKU'} x${i.quantity}`).join(', ')}
                      </td>
                      <td className="px-4 py-3">
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-200">
                          {o.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-bold">
                        ₹{Number(o.netPayable || 0).toLocaleString('en-IN')}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => setSelectedInvoiceOrderId(o._id)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-900 text-white hover:bg-slate-700 font-bold text-[11px]"
                        >
                          <Receipt size={12} /> Invoice / QR
                        </button>
                      </td>
                    </tr>
                  ))}
                  {orders.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-4 py-8 text-center text-slate-400">No orders placed yet.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 font-bold text-sm text-slate-900">
                Payment Collections Ledger
              </div>
              <div className="divide-y divide-slate-100 max-h-96 overflow-y-auto">
                {ledger.collections.map((c) => (
                  <div key={c._id} className="px-5 py-3 flex justify-between items-center text-xs">
                    <div>
                      <p className="font-bold text-slate-800">{c.paymentMode}</p>
                      <p className="text-[11px] text-slate-400">{new Date(c.createdAt).toLocaleDateString('en-IN')}</p>
                    </div>
                    <span className="font-mono font-bold text-emerald-700">
                      ₹{Number(c.amountCollected || 0).toLocaleString('en-IN')}
                    </span>
                  </div>
                ))}
                {ledger.collections.length === 0 && (
                  <p className="p-6 text-center text-xs text-slate-400">No payment receipts recorded yet.</p>
                )}
              </div>
            </div>

            <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 font-bold text-sm text-slate-900">
                Loyalty Points History
              </div>
              <div className="divide-y divide-slate-100 max-h-96 overflow-y-auto">
                {ledger.loyaltyEntries.map((entry) => {
                  const badge = getLoyaltyTypeBadge(entry.type);
                  return (
                    <div key={entry._id} className="px-5 py-3 flex justify-between items-center text-xs">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${badge.className}`}>
                            {badge.label}
                          </span>
                          <span className="font-medium text-slate-700">{entry.description}</span>
                        </div>
                        <p className="text-[11px] text-slate-400 mt-0.5">
                          Bal: {entry.balanceAfter} pts · {new Date(entry.createdAt).toLocaleDateString('en-IN')}
                        </p>
                      </div>
                      <span className={`font-mono font-bold ${entry.points >= 0 ? 'text-emerald-700' : 'text-blue-700'}`}>
                        {entry.points >= 0 ? `+${entry.points}` : entry.points}
                      </span>
                    </div>
                  );
                })}
                {ledger.loyaltyEntries.length === 0 && (
                  <p className="p-6 text-center text-xs text-slate-400">No loyalty point activity yet.</p>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      <ConfirmDialog
        isOpen={confirmOpen}
        title="Confirm B2B Portal Order"
        message={`Submit ${cart.length} line item(s) with estimated subtotal ₹${estimatedSubtotal.toFixed(2)} under ${paymentTerms} terms?`}
        confirmLabel="Place Order"
        onConfirm={submitPortalOrder}
        onCancel={() => setConfirmOpen(false)}
      />

      <InvoiceModal
        orderId={selectedInvoiceOrderId}
        invoiceEndpoint={selectedInvoiceOrderId ? `/portal/orders/${selectedInvoiceOrderId}/invoice` : null}
        hideWhatsAppApi
        onClose={() => setSelectedInvoiceOrderId(null)}
      />
    </AppLayout>
  );
}
