import React, { useState, useEffect, useCallback } from 'react';
import api from '../api/axios';
import { toast } from 'react-toastify';
import { CheckCircle, XCircle, Package, RefreshCw, FileText, AlertTriangle } from 'lucide-react';
import Navbar from '../components/Navbar';
import LoadingSpinner from '../components/LoadingSpinner';
import ConfirmDialog from '../components/ConfirmDialog';
import InvoiceModal from '../components/InvoiceModal';

const PIPELINE_STAGES = [
  { key: 'Pending', label: 'Booked', icon: '📋', color: 'bg-yellow-500', light: 'bg-yellow-50 border-yellow-200 text-yellow-700' },
  { key: 'Processing', label: 'Credit Approved', icon: '🔍', color: 'bg-blue-500', light: 'bg-blue-50 border-blue-200 text-blue-700' },
  { key: 'Packed', label: 'Packing', icon: '📦', color: 'bg-purple-500', light: 'bg-purple-50 border-purple-200 text-purple-700' },
  { key: 'Out for Delivery', label: 'Delivery', icon: '🚚', color: 'bg-orange-500', light: 'bg-orange-50 border-orange-200 text-orange-700' },
  { key: 'Delivery Failed', label: 'Delivery Failed', icon: '⚠️', color: 'bg-rose-500', light: 'bg-rose-50 border-rose-200 text-rose-700' },
  { key: 'Delivered', label: 'Delivered', icon: '✅', color: 'bg-green-500', light: 'bg-green-50 border-green-200 text-green-700' },
];

const CANCELLABLE_STAGES = ['Pending', 'Processing', 'Packed', 'Out for Delivery', 'Delivery Failed'];

function readStoredUserRole() {
  try {
    const raw = localStorage.getItem('user');
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed?.role || 'Manager';
  } catch {
    return 'Manager';
  }
}

function getPrimaryAction(orderStatus, userRole) {
  if (orderStatus === 'Pending' && ['Boss', 'Manager', 'Admin'].includes(userRole)) {
    return { nextStatus: 'Processing', label: 'Approve Credit', endpointType: 'approve' };
  }
  if (orderStatus === 'Processing' && ['Warehouse', 'Manager', 'Admin'].includes(userRole)) {
    return { nextStatus: 'Packed', label: 'Mark Packed', endpointType: 'status' };
  }
  if (orderStatus === 'Packed' && ['Warehouse', 'Manager', 'Admin'].includes(userRole)) {
    return { nextStatus: 'Out for Delivery', label: 'Dispatch', endpointType: 'status' };
  }
  if (orderStatus === 'Out for Delivery' && ['Salesman', 'Warehouse', 'Manager', 'Boss', 'Admin'].includes(userRole)) {
    return { nextStatus: 'Delivered', label: 'Mark Delivered', endpointType: 'status' };
  }
  if (orderStatus === 'Delivery Failed' && ['Warehouse', 'Manager', 'Admin'].includes(userRole)) {
    return { nextStatus: 'Packed', label: 'Re-dispatch (Packed)', endpointType: 'status' };
  }
  return null;
}

const OrderPipeline = () => {
  const userRole = readStoredUserRole();
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [activeStage, setActiveStage] = useState(null);
  const [updating, setUpdating] = useState(null);
  const [dialogState, setDialogState] = useState({
    type: null,
    orderId: null,
    nextStatus: null,
    endpointType: 'status',
  });
  const [invoiceOrderId, setInvoiceOrderId] = useState(null);

  const fetchOrders = useCallback(async () => {
    try {
      const res = await api.get('/orders');
      const data = Array.isArray(res.data) ? res.data : (res.data.data || []);
      setOrders(data);
    } catch {
      toast.error('Failed to load orders');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    api.get('/orders')
      .then((res) => {
        if (!active) return;
        const data = Array.isArray(res.data) ? res.data : (res.data.data || []);
        setOrders(data);
      })
      .catch(() => {
        if (active) toast.error('Failed to load orders');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, []);

  const executeStatusChange = async (orderId, newStatus, endpointType = 'status', reason = '') => {
    setUpdating(orderId);
    try {
      if (endpointType === 'approve') {
        await api.put(`/orders/${orderId}/approve-credit`);
      } else {
        await api.patch(`/orders/${orderId}/status`, {
          status: newStatus,
          ...(reason ? { failureReason: reason } : {}),
        });
      }
      setOrders((prev) =>
        prev.map((o) =>
          o._id === orderId
            ? { ...o, status: newStatus, ...(reason ? { deliveryFailureReason: reason } : {}) }
            : o
        )
      );
      toast.success(`Order moved to ${newStatus}`);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Update failed');
    } finally {
      setUpdating(null);
    }
  };

  const executeCancelOrder = async (orderId, reason) => {
    setUpdating(orderId);
    try {
      await api.post(`/orders/${orderId}/cancel`, { reason });
      setOrders((prev) => prev.map((o) => (o._id === orderId ? { ...o, status: 'Cancelled' } : o)));
      toast.success('Order cancelled');
    } catch (err) {
      toast.error(err.response?.data?.message || 'Cancel failed');
    } finally {
      setUpdating(null);
    }
  };

  const handleDialogConfirm = async (inputValue) => {
    const { type, orderId, nextStatus, endpointType } = dialogState;
    setDialogState({ type: null, orderId: null, nextStatus: null, endpointType: 'status' });
    if (type === 'status' && orderId && nextStatus) {
      await executeStatusChange(orderId, nextStatus, endpointType);
    } else if (type === 'delivery_failed' && orderId) {
      await executeStatusChange(orderId, 'Delivery Failed', 'status', typeof inputValue === 'string' ? inputValue : '');
    } else if (type === 'cancel' && orderId && typeof inputValue === 'string') {
      await executeCancelOrder(orderId, inputValue);
    }
  };

  const filteredOrders = activeStage
    ? orders.filter((o) => o.status === activeStage)
    : orders.filter((o) => o.status !== 'Cancelled');

  const stageCounts = PIPELINE_STAGES.reduce((acc, s) => {
    acc[s.key] = orders.filter((o) => o.status === s.key).length;
    return acc;
  }, {});

  const canCancelRole = ['Boss', 'Manager', 'Admin'].includes(userRole);
  const canMarkFailedRole = ['Salesman', 'Warehouse', 'Manager', 'Admin'].includes(userRole);

  if (loading) return <LoadingSpinner message="Loading order pipeline..." />;

  return (
    <div className="min-h-screen bg-gray-50 flex flex-col">
      <Navbar role={userRole} title="Order Pipeline" />
      <div className="p-4 md:p-6">
        <div className="flex justify-between items-center mb-6">
          <div>
            <h1 className="text-2xl font-black text-slate-800">Order Pipeline</h1>
            <p className="text-gray-500 text-sm">{filteredOrders.length} active orders</p>
          </div>
          <button
            onClick={fetchOrders}
            className="p-2 bg-white rounded-xl shadow-sm border border-gray-200 text-gray-600 hover:text-gray-900 transition"
          >
            <RefreshCw size={18} />
          </button>
        </div>

        <div className="flex gap-2 overflow-x-auto pb-3 mb-6">
          <button
            onClick={() => setActiveStage(null)}
            className={`flex-shrink-0 px-4 py-2 rounded-xl font-bold text-sm transition ${
              !activeStage ? 'bg-slate-900 text-white shadow-lg' : 'bg-white text-gray-600 border border-gray-200'
            }`}
          >
            All ({orders.filter((o) => o.status !== 'Cancelled').length})
          </button>
          {PIPELINE_STAGES.map((stage) => (
            <button
              key={stage.key}
              onClick={() => setActiveStage(activeStage === stage.key ? null : stage.key)}
              className={`flex-shrink-0 px-4 py-2 rounded-xl font-bold text-sm transition flex items-center gap-1.5 ${
                activeStage === stage.key ? `${stage.color} text-white shadow-lg` : 'bg-white text-gray-600 border border-gray-200'
              }`}
            >
              {stage.icon} {stage.label}
              <span className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                activeStage === stage.key ? 'bg-white/30 text-white' : 'bg-gray-100 text-gray-700'
              }`}>
                {stageCounts[stage.key] || 0}
              </span>
            </button>
          ))}
        </div>

        {filteredOrders.length === 0 ? (
          <div className="text-center py-20 text-gray-400">
            <Package size={48} className="mx-auto mb-3 opacity-30" />
            <p className="font-bold">No orders in this stage</p>
          </div>
        ) : (
          <div className="space-y-3">
            {filteredOrders.map((order) => {
              const stage = PIPELINE_STAGES.find((s) => s.key === order.status);
              const primaryAction = getPrimaryAction(order.status, userRole);
              const canCancel = canCancelRole && CANCELLABLE_STAGES.includes(order.status);
              const canMarkFailed = canMarkFailedRole && order.status === 'Out for Delivery';
              const isUpdating = updating === order._id;

              return (
                <div key={order._id} className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
                  {stage && <div className={`h-1 ${stage.color}`} />}

                  <div className="p-4">
                    <div className="flex justify-between items-start mb-3">
                      <div>
                        <p className="font-mono text-blue-600 font-bold text-sm">#{order._id?.slice(-6).toUpperCase()}</p>
                        <p className="font-black text-slate-800 text-lg">{order.retailer?.shopName || 'Unknown Shop'}</p>
                        <p className="text-xs text-gray-400">
                          {new Date(order.createdAt).toLocaleDateString('en-IN')} at {new Date(order.createdAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}
                        </p>
                        {order.deliveryFailureReason && order.status === 'Delivery Failed' && (
                          <p className="text-xs text-rose-600 font-semibold mt-1">
                            Failure reason: {order.deliveryFailureReason}
                          </p>
                        )}
                      </div>
                      <div className="text-right">
                        <p className="text-2xl font-black text-slate-800">₹{order.netPayable?.toLocaleString()}</p>
                        {stage && (
                          <span className={`text-[10px] px-2 py-0.5 rounded-full font-bold border ${stage.light}`}>
                            {stage.icon} {stage.label}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="bg-gray-50 rounded-xl p-3 mb-3">
                      <p className="text-xs text-gray-500 font-bold uppercase mb-1">{order.items?.length || 0} items</p>
                      <div className="space-y-1">
                        {(order.items || []).slice(0, 3).map((item, i) => (
                          <div key={i} className="flex justify-between text-sm">
                            <span className="text-gray-700">{item.product?.name || 'Unknown Product'}</span>
                            <span className="font-bold text-gray-800">x{item.quantity}</span>
                          </div>
                        ))}
                        {(order.items?.length || 0) > 3 && (
                          <p className="text-xs text-gray-400">+{order.items.length - 3} more items</p>
                        )}
                      </div>
                    </div>

                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => setInvoiceOrderId(order._id)}
                        className="bg-blue-50 hover:bg-blue-100 text-blue-700 px-3.5 py-2.5 rounded-xl font-bold text-sm border border-blue-100 flex items-center gap-1.5 transition"
                      >
                        <FileText size={15} /> Invoice
                      </button>
                      {primaryAction && (
                        <button
                          onClick={() =>
                            setDialogState({
                              type: 'status',
                              orderId: order._id,
                              nextStatus: primaryAction.nextStatus,
                              endpointType: primaryAction.endpointType,
                            })
                          }
                          disabled={isUpdating}
                          className="flex-1 bg-green-600 hover:bg-green-700 text-white py-2.5 rounded-xl font-bold text-sm flex items-center justify-center gap-2 transition disabled:opacity-75"
                        >
                          {isUpdating ? <RefreshCw size={14} className="animate-spin" /> : <CheckCircle size={14} />}
                          → {primaryAction.label}
                        </button>
                      )}
                      {canMarkFailed && (
                        <button
                          onClick={() =>
                            setDialogState({
                              type: 'delivery_failed',
                              orderId: order._id,
                              nextStatus: 'Delivery Failed',
                              endpointType: 'status',
                            })
                          }
                          disabled={isUpdating}
                          className="bg-amber-50 hover:bg-amber-100 text-amber-700 px-3.5 py-2.5 rounded-xl font-bold text-sm border border-amber-200 flex items-center gap-1.5 transition disabled:opacity-75"
                          title="Mark delivery failed / refused"
                        >
                          <AlertTriangle size={15} /> Failed
                        </button>
                      )}
                      {canCancel && (
                        <button
                          onClick={() =>
                            setDialogState({
                              type: 'cancel',
                              orderId: order._id,
                              nextStatus: null,
                              endpointType: 'cancel',
                            })
                          }
                          disabled={isUpdating}
                          className="bg-red-50 hover:bg-red-100 text-red-600 px-4 py-2.5 rounded-xl font-bold text-sm border border-red-100 transition disabled:opacity-75"
                          aria-label="Cancel order"
                        >
                          <XCircle size={16} />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <ConfirmDialog
        isOpen={Boolean(dialogState.type)}
        title={
          dialogState.type === 'cancel'
            ? 'Cancel Order'
            : dialogState.type === 'delivery_failed'
              ? 'Mark Delivery Failed'
              : 'Advance Order Stage'
        }
        message={
          dialogState.type === 'cancel'
            ? 'Provide a cancellation reason. Reserved stock and credit balance will be restored automatically.'
            : dialogState.type === 'delivery_failed'
              ? 'Record why delivery failed/was refused. Stock remains reserved for re-dispatch or cancellation.'
              : `Move this order to "${dialogState.nextStatus}"?`
        }
        confirmLabel={
          dialogState.type === 'cancel'
            ? 'Cancel Order'
            : dialogState.type === 'delivery_failed'
              ? 'Mark Failed'
              : 'Confirm Move'
        }
        variant={dialogState.type === 'cancel' || dialogState.type === 'delivery_failed' ? 'danger' : 'primary'}
        requireInput={dialogState.type === 'cancel' || dialogState.type === 'delivery_failed'}
        inputLabel={dialogState.type === 'delivery_failed' ? 'Failure Reason' : 'Cancellation Reason'}
        inputPlaceholder={
          dialogState.type === 'delivery_failed'
            ? 'e.g. Shop closed or customer refused delivery'
            : 'e.g. Retailer requested hold or out of stock'
        }
        onConfirm={handleDialogConfirm}
        onCancel={() => setDialogState({ type: null, orderId: null, nextStatus: null, endpointType: 'status' })}
      />

      <InvoiceModal
        orderId={invoiceOrderId}
        onClose={() => setInvoiceOrderId(null)}
      />
    </div>
  );
};

export default OrderPipeline;
