import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../api/axios';
import { Truck, ArrowLeft } from 'lucide-react';
import { toast } from 'react-toastify';

const SupplierManager = () => {
  const navigate = useNavigate();
  const [products, setProducts] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    const loadData = async () => {
      try {
        const [prodRes, supRes] = await Promise.all([
          api.get('/products').catch(() => ({ data: [] })),
          api.get('/suppliers').catch(() => ({ data: [] })),
        ]);
        if (!active) return;
        setProducts(prodRes.data?.products || prodRes.data?.data || (Array.isArray(prodRes.data) ? prodRes.data : []));
        setSuppliers(Array.isArray(supRes.data) ? supRes.data : (supRes.data?.data || []));
      } catch {
        if (active) toast.error('Failed to load supplier & price data');
      } finally {
        if (active) setLoading(false);
      }
    };
    loadData();
    return () => { active = false; };
  }, []);

  const calculateMargin = (cost, price) => {
    if (!price || !cost) return 0;
    const margin = ((price - cost) / price) * 100;
    return Number(margin.toFixed(1));
  };

  return (
    <div className="p-6 bg-gray-50 min-h-screen">
      <div className="flex flex-wrap justify-between items-center gap-4 mb-6">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => navigate(-1)}
            className="p-2 bg-white border border-gray-200 rounded-lg text-gray-600 hover:text-gray-900"
            aria-label="Go back"
          >
            <ArrowLeft size={18} />
          </button>
          <div>
            <h1 className="text-2xl font-bold text-gray-800">Supplier & Price Manager</h1>
            <p className="text-xs text-gray-500">{suppliers.length} registered suppliers · {products.length} SKUs tracked</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => navigate('/purchase-orders/new')}
          className="bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-lg font-bold flex items-center gap-2 transition"
        >
          <Truck size={20} /> Create Purchase Order
        </button>
      </div>

      {/* MARGIN ANALYZER TABLE */}
      <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-x-auto">
        <div className="p-4 border-b border-gray-100 bg-gray-50 flex justify-between">
          <h3 className="font-bold text-gray-700">Price & Margin Monitor</h3>
          <span className="text-xs text-gray-500">Live Profitability Check</span>
        </div>

        {loading ? (
          <div className="p-8 text-center text-gray-400 text-sm">Loading catalog margins...</div>
        ) : (
          <table className="w-full text-sm text-left">
            <thead className="bg-white text-gray-500 font-bold border-b">
              <tr>
                <th className="p-4">Product Name</th>
                <th className="p-4">Stock</th>
                <th className="p-4 text-right bg-red-50 text-red-800">Your Cost (CP)</th>
                <th className="p-4 text-right bg-green-50 text-green-800">Selling Price (SP)</th>
                <th className="p-4 text-center">Margin %</th>
                <th className="p-4 text-center">Profit / Unit</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {products.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-8 text-center text-gray-400">No products found.</td>
                </tr>
              ) : (
                products.map(p => {
                  const basePrice = p.basePrice || 0;
                  const sellingPrice = p.price || p.mrp || 0;
                  const margin = calculateMargin(basePrice, sellingPrice);
                  const profit = (sellingPrice - basePrice).toFixed(0);

                  return (
                    <tr key={p._id} className="hover:bg-gray-50">
                      <td className="p-4 font-medium">
                        {p.name}
                        <div className="text-xs text-gray-400">{p.sku}</div>
                      </td>
                      <td className="p-4">{p.inventory?.stockCount || p.stockCount || 0}</td>
                      <td className="p-4 text-right font-mono">₹{basePrice}</td>
                      <td className="p-4 text-right font-mono font-bold">₹{sellingPrice}</td>
                      <td className="p-4 text-center">
                        <span className={`px-2 py-1 rounded text-xs font-bold ${
                          margin < 15 ? 'bg-red-100 text-red-600' :
                          margin > 30 ? 'bg-green-100 text-green-600' : 'bg-yellow-100 text-yellow-700'
                        }`}>
                          {margin}%
                        </span>
                      </td>
                      <td className="p-4 text-center text-green-600 font-bold">
                        ₹{profit}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
};

export default SupplierManager;