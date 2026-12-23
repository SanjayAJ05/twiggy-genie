export interface Coordinates {
  lat: number;
  lng: number;
}

const EARTH_RADIUS_KM = 6371;
const DELIVERY_SPEED_KMPH = 20;

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

export function haversineKm(from: Coordinates, to: Coordinates): number {
  const dLat = toRadians(to.lat - from.lat);
  const dLng = toRadians(to.lng - from.lng);
  const lat1 = toRadians(from.lat);
  const lat2 = toRadians(to.lat);

  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const a = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng;
  const clamped = Math.min(1, Math.max(0, a));
  const c = 2 * Math.asin(Math.sqrt(clamped));

  return EARTH_RADIUS_KM * c;
}

export function travelMinutes(distanceKm: number, speedKmph = DELIVERY_SPEED_KMPH): number {
  if (distanceKm <= 0) {
    return 0;
  }
  return Math.ceil((distanceKm / speedKmph) * 60);
}

export function calculateEtaMinutes(
  prepMinutes: number,
  from: Coordinates,
  to: Coordinates,
): number {
  return prepMinutes + travelMinutes(haversineKm(from, to));
}

export function computeCentroid(points: Coordinates[]): Coordinates | null {
  if (points.length === 0) {
    return null;
  }
  let latSum = 0;
  let lngSum = 0;
  for (const point of points) {
    latSum += point.lat;
    lngSum += point.lng;
  }
  return {
    lat: latSum / points.length,
    lng: lngSum / points.length,
  };
}
