/**
 * Pure Geofencing (Haversine), Daily Beat Route Optimizer (Nearest-Neighbor),
 * and Asia/Kolkata (IST) EOD day-range utilities.
 */

const EARTH_RADIUS_METERS = 6371000;
const DEFAULT_GEOFENCE_RADIUS_METERS = 200;
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

function toRadians(deg) {
  return (deg * Math.PI) / 180;
}

function isValidCoordinate(coord) {
  if (!coord || typeof coord !== 'object') return false;
  if (coord.lat === null || coord.lat === undefined || coord.lat === '') return false;
  if (coord.lng === null || coord.lng === undefined || coord.lng === '') return false;
  const lat = Number(coord.lat);
  const lng = Number(coord.lng);
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

/**
 * Calculates great-circle distance in meters between two { lat, lng } points.
 * Clamps Haversine intermediate `h` to [0, 1] to prevent antipodal NaN.
 */
function haversineDistanceMeters(a, b) {
  if (!isValidCoordinate(a) || !isValidCoordinate(b)) {
    return null;
  }

  const dLat = toRadians(Number(b.lat) - Number(a.lat));
  const dLng = toRadians(Number(b.lng) - Number(a.lng));
  const lat1 = toRadians(Number(a.lat));
  const lat2 = toRadians(Number(b.lat));

  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const rawH = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng;
  const h = Math.min(1, Math.max(0, rawH));
  const c = 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));

  return Math.round(EARTH_RADIUS_METERS * c);
}

/**
 * Evaluates whether a salesman check-in coordinate falls within a retailer's geofence.
 */
function evaluateGeofence(shopCoord, userCoord, radiusMeters = DEFAULT_GEOFENCE_RADIUS_METERS) {
  if (!isValidCoordinate(userCoord)) {
    return {
      verified: false,
      distanceMeters: null,
      radiusMeters,
      reason: 'Invalid salesman GPS coordinates',
    };
  }

  if (!isValidCoordinate(shopCoord)) {
    return {
      verified: false,
      distanceMeters: null,
      radiusMeters,
      reason: 'Retailer GPS coordinates not registered',
    };
  }

  const distanceMeters = haversineDistanceMeters(shopCoord, userCoord);
  const verified = distanceMeters <= radiusMeters;

  return {
    verified,
    distanceMeters,
    radiusMeters,
    reason: verified
      ? `Verified within ${radiusMeters}m geofence (${distanceMeters}m away)`
      : `Outside ${radiusMeters}m geofence (${distanceMeters}m away)`,
  };
}

/**
 * Computes the UTC start/end timestamps corresponding to 00:00:00.000 - 23:59:59.999
 * in Asia/Kolkata (IST, UTC+05:30) for the given reference instant.
 */
function getIstDayRange(referenceDate = new Date()) {
  const refMs = referenceDate instanceof Date ? referenceDate.getTime() : new Date(referenceDate).getTime();
  const safeMs = Number.isFinite(refMs) ? refMs : Date.now();
  const istShifted = new Date(safeMs + IST_OFFSET_MS);
  const year = istShifted.getUTCFullYear();
  const month = istShifted.getUTCMonth();
  const day = istShifted.getUTCDate();

  const startUtcMs = Date.UTC(year, month, day, 0, 0, 0, 0) - IST_OFFSET_MS;
  const endUtcMs = startUtcMs + MS_PER_DAY - 1;

  const istDateKey = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

  return {
    startUtc: new Date(startUtcMs),
    endUtc: new Date(endUtcMs),
    istDateKey,
  };
}

/**
 * Greedy Nearest-Neighbor beat route ordering.
 * Retailers with valid gpsLocation are ordered by shortest hop from originCoord;
 * retailers without GPS coordinates are appended at the end sorted by outstandingBalance desc.
 */
function optimizeBeatRoute(retailers = [], originCoord = null) {
  const withGps = [];
  const withoutGps = [];

  for (const r of retailers) {
    if (isValidCoordinate(r.gpsLocation)) {
      withGps.push(r);
    } else {
      withoutGps.push(r);
    }
  }

  const ordered = [];
  let remaining = [...withGps];
  let current = isValidCoordinate(originCoord) ? originCoord : null;

  if (!current && remaining.length > 0) {
    remaining.sort((a, b) => (Number(b.outstandingBalance) || 0) - (Number(a.outstandingBalance) || 0));
    const first = remaining.shift();
    ordered.push({ ...first, distanceFromPreviousMeters: 0 });
    current = first.gpsLocation;
  }

  while (remaining.length > 0) {
    let bestIndex = 0;
    let bestDist = Infinity;

    for (let i = 0; i < remaining.length; i++) {
      const dist = haversineDistanceMeters(current, remaining[i].gpsLocation);
      if (dist !== null && dist < bestDist) {
        bestDist = dist;
        bestIndex = i;
      }
    }

    const [nextStop] = remaining.splice(bestIndex, 1);
    ordered.push({
      ...nextStop,
      distanceFromPreviousMeters: Number.isFinite(bestDist) ? bestDist : null,
    });
    current = nextStop.gpsLocation;
  }

  withoutGps.sort((a, b) => (Number(b.outstandingBalance) || 0) - (Number(a.outstandingBalance) || 0));
  for (const r of withoutGps) {
    ordered.push({ ...r, distanceFromPreviousMeters: null });
  }

  return ordered.map((stop, index) => ({
    ...stop,
    stopNumber: index + 1,
  }));
}

module.exports = {
  DEFAULT_GEOFENCE_RADIUS_METERS,
  isValidCoordinate,
  haversineDistanceMeters,
  evaluateGeofence,
  getIstDayRange,
  optimizeBeatRoute,
};
