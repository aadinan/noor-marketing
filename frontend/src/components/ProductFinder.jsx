import { useState } from 'react';
import api from '../api/axios';
import { Search, MapPin, Box } from 'lucide-react';

const ProductFinder = () => {
  const [query, setQuery] = useState('');
  const [result, setResult] = useState(null);
  const [notFound, setNotFound] = useState(false);

  const handleSearch = async (e) => {
    e.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) return;
    try {
      const res = await api.get('/products', { params: { keyword: trimmed, limit: 10 } });
      const list = Array.isArray(res.data)
        ? res.data
        : (res.data?.products || res.data?.data || []);
      setResult(list[0] || null);
      setNotFound(list.length === 0);
    } catch {
      setResult(null);
      setNotFound(true);
    }
  };

  return (
    <div className="bg-white p-4 rounded-xl shadow-sm border border-gray-100 mb-6">
      <form onSubmit={handleSearch} className="flex gap-2">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-2.5 text-gray-400" size={18} />
          <input
            className="w-full pl-10 pr-4 py-2 bg-gray-50 border rounded-lg focus:ring-2 focus:ring-blue-500 outline-none"
            placeholder="Search SKU or Product Name (e.g. WP-LED-9W)..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <button className="bg-blue-600 text-white px-6 py-2 rounded-lg font-bold">Find</button>
      </form>

      {notFound && !result && (
        <p className="mt-3 text-sm text-gray-500">No matching product found for &ldquo;{query.trim()}&rdquo;.</p>
      )}

      {result && (
        <div className="mt-4 p-4 bg-blue-50 rounded-lg animate-in slide-in-from-top-2">
          <div className="flex justify-between items-start">
            <div>
              <h4 className="font-bold text-gray-800">{result.name}</h4>
              <p className="text-xs text-gray-500 font-mono">{result.sku}</p>
            </div>
            <span className={`px-2 py-1 rounded text-[10px] font-bold ${result.inventory?.restockStatus === 'OK' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
              {result.inventory?.restockStatus || 'OK'}
            </span>
          </div>

          <div className="mt-3 flex items-center gap-3 text-sm">
            <div className="flex items-center gap-1 text-blue-700 bg-white px-3 py-1 rounded shadow-sm">
              <MapPin size={14} /> <strong>{result.inventory?.physicalPath || 'Unassigned'}</strong>
            </div>
            <div className="flex items-center gap-1 text-gray-700">
              <Box size={14} /> Stock: <strong>{result.inventory?.stockCount ?? 0}</strong>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default ProductFinder;
