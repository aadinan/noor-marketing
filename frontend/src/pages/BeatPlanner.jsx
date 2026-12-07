import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../api/axios';
import { toast } from 'react-toastify';
import {
  ArrowLeft,
  MapPin,
  Navigation,
  CheckCircle2,
  AlertTriangle,
  ShoppingBag,
  IndianRupee,
  RefreshCw,
  Loader2,
  ShieldCheck,
} from 'lucide-react';

const VISIT_OUTCOMES = [
  { value: 'CHECK_IN', label: 'Routine Visit' },
  { value: 'ORDER_BOOKED', label: 'Order Booked' },
  { value: 'PAYMENT_COLLECTED', label: 'Payment Collected' },
  { value: 'FOLLOW_UP', label: 'Follow-Up Needed' },
  { value: 'SHOP_CLOSED', label: 'Shop Closed' },
];

const BeatPlanner = () => {
  const navigate = useNavigate();
  const [beat, setBeat] = useState(null);
  const [loading, setLoading] = useState(true);
  const [coords, setCoords] = useState(null);
  const [locating, setLocating] = useState(false);
  const [activeStopId, setActiveStopId] = useState(null);
  const [visitOutcome, setVisitOutcome] = useState('CHECK_IN');
  const [notes, setNotes] = useState('');
  const [submittingId, setSubmittingId] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let active = true;
    const loadBeat = async () => {
      setLoading(true);
      try {
        const params = coords ? `?lat=${coords.lat}&lng=${coords.lng}` : '';
        const res = await api.get(`/beats/today${params}`);
        if (active) {
          setBeat(res.data);
        }
      } catch {
        if (active) {
          toast.error('Failed to load today’s beat plan');
          setBeat({
            summary: { totalStops: 0, visitedCount: 0, verifiedCount: 0, remainingCount: 0 },
            stops: [],
          });
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    loadBeat();
    return () => { active = false; };
  }, [coords, reloadKey]);

  const requestCurrentLocation = () => {
    if (!navigator.geolocation) {
      toast.warning('GPS geolocation is not supported in this browser.');
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setCoords({
          lat: Number(position.coords.latitude.toFixed(6)),
          lng: Number(position.coords.longitude.toFixed(6)),
        });
        setLocating(false);
        toast.success('GPS location locked — beat route re-optimized.');
      },
      () => {
        setLocating(false);
        toast.warning('Location permission denied. Enable GPS to verify geofenced check-ins.');
      },
      { enableHighAccuracy: true, timeout: 8000 }
    );
  };

  const handleCheckIn = async (stop) => {
    const useCoords = coords || (stop.gpsLocation?.lat !== undefined ? stop.gpsLocation : null);
    if (!useCoords) {
      toast.warning('Tap "Lock GPS" first to capture your current coordinates.');
      return;
    }

    setSubmittingId(stop._id);
    try {
      const res = await api.post('/beats/check-in', {
        retailerId: stop._id,
        lat: useCoords.lat,
        lng: useCoords.lng,
        visitOutcome,
        notes,
      });

      const verified = res.data?.geofence?.verified;
      if (verified) {
        toast.success(res.data?.message || 'Geofenced check-in verified!');
      } else {
        toast.warning(res.data?.message || 'Check-in logged outside geofence.');
      }

      setActiveStopId(null);
      setNotes('');
      setVisitOutcome('CHECK_IN');
      setReloadKey((k) => k + 1);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Check-in failed');
    } finally {
      setSubmittingId(null);
    }
  };

  const summary = beat?.summary || { totalStops: 0, visitedCount: 0, verifiedCount: 0, remainingCount: 0 };
  const stops = beat?.stops || [];

  return (
    <div className="min-h-screen bg-slate-50 pb-16">
      {/* Sticky Header */}
      <div className="bg-slate-900 text-white p-5 sticky top-0 z-20 shadow-lg">
        <div className="max-w-4xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => navigate(-1)}
              className="p-2 bg-slate-800 hover:bg-slate-700 rounded-xl transition"
              aria-label="Go back"
            >
              <ArrowLeft size={20} />
            </button>
            <div>
              <h1 className="text-xl font-black tracking-tight">Daily Beat & Geofence Planner</h1>
              <p className="text-xs text-slate-400">
                {coords
                  ? `GPS Locked: ${coords.lat}, ${coords.lng}`
                  : 'Tap Lock GPS to optimize shortest visit sequence'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={requestCurrentLocation}
              disabled={locating}
              className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold flex items-center gap-1.5 transition disabled:opacity-60"
            >
              {locating ? <Loader2 size={14} className="animate-spin" /> : <Navigation size={14} />}
              {locating ? 'Locating...' : 'Lock GPS'}
            </button>
            <button
              type="button"
              onClick={() => setReloadKey((k) => k + 1)}
              className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 transition"
              aria-label="Refresh beat"
            >
              <RefreshCw size={16} />
            </button>
          </div>
        </div>
      </div>

      <div className="max-w-4xl mx-auto p-4 md:p-6 space-y-6">
        {/* Progress Summary */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs">
            <p className="text-xs font-bold text-slate-400 uppercase">Total Stops</p>
            <p className="text-2xl font-black text-slate-900 mt-1">{summary.totalStops}</p>
          </div>
          <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs">
            <p className="text-xs font-bold text-slate-400 uppercase">Visited Today</p>
            <p className="text-2xl font-black text-blue-600 mt-1">{summary.visitedCount}</p>
          </div>
          <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs">
            <p className="text-xs font-bold text-slate-400 uppercase">GPS Verified</p>
            <p className="text-2xl font-black text-emerald-600 mt-1">{summary.verifiedCount}</p>
          </div>
          <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs">
            <p className="text-xs font-bold text-slate-400 uppercase">Remaining</p>
            <p className="text-2xl font-black text-orange-600 mt-1">{summary.remainingCount}</p>
          </div>
        </div>

        {/* Stop List */}
        {loading ? (
          <div className="py-16 text-center text-slate-500">
            <Loader2 className="animate-spin mx-auto mb-2" size={28} />
            <p className="text-sm font-medium">Calculating optimal route...</p>
          </div>
        ) : stops.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-2xl p-12 text-center text-slate-500">
            <MapPin size={36} className="mx-auto mb-3 text-slate-300" />
            <p className="font-bold text-slate-700">No active retailers found for today’s beat</p>
            <button
              type="button"
              onClick={() => navigate('/retailers/new')}
              className="mt-4 px-5 py-2.5 bg-blue-600 text-white rounded-xl text-sm font-bold"
            >
              + Register Retailer Shop
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            {stops.map((stop) => {
              const isOpen = activeStopId === stop._id;
              const isSubmitting = submittingId === stop._id;
              const distText =
                stop.distanceFromPreviousMeters !== null && stop.distanceFromPreviousMeters !== undefined
                  ? stop.distanceFromPreviousMeters >= 1000
                    ? `${(stop.distanceFromPreviousMeters / 1000).toFixed(1)} km hop`
                    : `${stop.distanceFromPreviousMeters} m hop`
                  : 'GPS not pinned';

              return (
                <div
                  key={stop._id}
                  className={`bg-white rounded-2xl border shadow-xs overflow-hidden transition ${
                    stop.checkedInToday ? 'border-emerald-200' : 'border-slate-200'
                  }`}
                >
                  <div className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-start gap-3">
                      <div
                        className={`w-9 h-9 rounded-full flex items-center justify-center font-black text-sm flex-shrink-0 ${
                          stop.checkedInToday
                            ? 'bg-emerald-100 text-emerald-700'
                            : 'bg-slate-900 text-white'
                        }`}
                      >
                        {stop.stopNumber}
                      </div>
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="font-bold text-slate-900">{stop.shopName}</h3>
                          {stop.checkedInToday && (
                            <span
                              className={`inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full ${
                                stop.todayCheckIn?.geofenceVerified
                                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                  : 'bg-amber-50 text-amber-700 border border-amber-200'
                              }`}
                            >
                              {stop.todayCheckIn?.geofenceVerified ? (
                                <>
                                  <ShieldCheck size={12} /> Verified ({stop.todayCheckIn.distanceMeters}m)
                                </>
                              ) : (
                                <>
                                  <AlertTriangle size={12} /> Logged (Unverified)
                                </>
                              )}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-500 mt-0.5">
                          {stop.ownerName} · {stop.address?.city || 'Area N/A'} ·{' '}
                          <span className="font-mono text-slate-600">{distText}</span>
                        </p>
                        {stop.outstandingBalance > 0 && (
                          <p className="text-xs font-bold text-red-600 mt-1">
                            Outstanding Due: ₹{stop.outstandingBalance.toLocaleString('en-IN')}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => navigate(`/orders/new?retailer=${stop._id}`)}
                        className="px-3 py-2 rounded-xl bg-blue-50 text-blue-700 hover:bg-blue-100 text-xs font-bold flex items-center gap-1"
                      >
                        <ShoppingBag size={14} /> Order
                      </button>
                      <button
                        type="button"
                        onClick={() => navigate(`/collection?retailer=${stop._id}`)}
                        className="px-3 py-2 rounded-xl bg-emerald-50 text-emerald-700 hover:bg-emerald-100 text-xs font-bold flex items-center gap-1"
                      >
                        <IndianRupee size={14} /> Collect
                      </button>
                      <button
                        type="button"
                        onClick={() => setActiveStopId(isOpen ? null : stop._id)}
                        className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1 transition ${
                          stop.checkedInToday
                            ? 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                            : 'bg-slate-900 text-white hover:bg-slate-800'
                        }`}
                      >
                        <CheckCircle2 size={14} /> {stop.checkedInToday ? 'Log Again' : 'Check In'}
                      </button>
                    </div>
                  </div>

                  {isOpen && (
                    <div className="px-4 pb-4 pt-3 bg-slate-50 border-t border-slate-100 space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs font-bold text-slate-500 uppercase mb-1">
                            Visit Outcome
                          </label>
                          <select
                            value={visitOutcome}
                            onChange={(e) => setVisitOutcome(e.target.value)}
                            className="w-full p-2.5 bg-white border border-slate-200 rounded-xl text-sm outline-none focus:border-blue-500"
                          >
                            {VISIT_OUTCOMES.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="block text-xs font-bold text-slate-500 uppercase mb-1">
                            Visit Notes
                          </label>
                          <input
                            type="text"
                            value={notes}
                            onChange={(e) => setNotes(e.target.value)}
                            placeholder="e.g. Owner promised UPI tomorrow"
                            className="w-full p-2.5 bg-white border border-slate-200 rounded-xl text-sm outline-none focus:border-blue-500"
                          />
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs text-slate-500">
                          {coords
                            ? `Checking in from (${coords.lat}, ${coords.lng})`
                            : stop.gpsLocation?.lat !== undefined
                              ? 'GPS not locked yet — tap Lock GPS for live verification.'
                              : 'Shop has no saved GPS pin; check-in will record current GPS.'}
                        </p>
                        <button
                          type="button"
                          disabled={isSubmitting}
                          onClick={() => handleCheckIn(stop)}
                          className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold flex items-center gap-1.5 disabled:opacity-50"
                        >
                          {isSubmitting ? <Loader2 size={14} className="animate-spin" /> : <MapPin size={14} />}
                          Confirm Check-In
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

export default BeatPlanner;
