// Pure sunrise/sunset maths (NOAA solar calculator formulas, no network). No DOM.
// Contract: docs/phases/PHASE-4.md, "Resolving the theme".

const RAD = Math.PI / 180;
const ZENITH = 90.833; // official sunrise/sunset: refraction + the sun's radius
const sin = (deg) => Math.sin(deg * RAD);
const cos = (deg) => Math.cos(deg * RAD);
const tan = (deg) => Math.tan(deg * RAD);

/** Equation of time (minutes) and solar declination (degrees) at Julian day `jd`. */
function solar(jd) {
  const t = (jd - 2451545) / 36525; // Julian centuries since J2000.0
  const L0 = (280.46646 + t * (36000.76983 + t * 0.0003032)) % 360;
  const M = 357.52911 + t * (35999.05029 - 0.0001537 * t);
  const e = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
  const C = sin(M) * (1.914602 - t * (0.004817 + 0.000014 * t))
    + sin(2 * M) * (0.019993 - 0.000101 * t)
    + sin(3 * M) * 0.000289;
  const omega = 125.04 - 1934.136 * t;
  const lambda = L0 + C - 0.00569 - 0.00478 * sin(omega);
  const eps0 = 23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60;
  const eps = eps0 + 0.00256 * cos(omega);
  const decl = Math.asin(sin(eps) * sin(lambda)) / RAD;
  const y = tan(eps / 2) ** 2;
  const eqTime = 4 / RAD * (
    y * sin(2 * L0)
    - 2 * e * sin(M)
    + 4 * e * y * sin(M) * cos(2 * L0)
    - 0.5 * y * y * sin(4 * L0)
    - 1.25 * e * e * sin(2 * M)
  );
  return { eqTime, decl };
}

/** cos of the sunrise hour angle; > 1 means the sun never rises, < -1 never sets. */
function cosHourAngle(lat, decl) {
  return (cos(ZENITH) - sin(lat) * sin(decl)) / (cos(lat) * cos(decl));
}

/**
 * Sunrise and sunset for one calendar day at a place.
 *
 * `date` is a calendar day `{ y, m, d }` (m = 1..12) at the place, e.g. the Pacific date from
 * theme.js laDate(). The day is the one whose local solar noon falls on that date, so for the
 * Bay Area the sunset is on the same Pacific date even though it is the next day in UTC.
 * `lon` is east-positive (San Francisco is about -122.4).
 *
 * @param {{ y: number, m: number, d: number }} date
 * @param {number} lat degrees, north-positive
 * @param {number} lon degrees, east-positive
 * @returns {{ sunrise: Date|null, sunset: Date|null, polar: 'day'|'night'|null }}
 *   polar 'day': the sun never sets that day; 'night': it never rises (both times null).
 */
export function sunTimes(date, lat, lon) {
  const day0 = Date.UTC(date.y, date.m - 1, date.d); // 0h UTC of that calendar date
  const jd0 = day0 / 86_400_000 + 2440587.5;

  // At solar noon first, to detect polar day/night.
  const noonMin = 720 - 4 * lon;
  const atNoon = solar(jd0 + noonMin / 1440);
  const c = cosHourAngle(lat, atNoon.decl);
  if (c > 1) return { sunrise: null, sunset: null, polar: 'night' };
  if (c < -1) return { sunrise: null, sunset: null, polar: 'day' };

  // Each event: start from noon, then refine twice with the sun's position at the event time.
  const event = (sign) => {
    let min = noonMin;
    for (let i = 0; i < 3; i++) {
      const s = solar(jd0 + min / 1440);
      const ch = Math.min(1, Math.max(-1, cosHourAngle(lat, s.decl)));
      const ha = Math.acos(ch) / RAD;
      min = 720 - 4 * (lon + sign * ha) - s.eqTime;
    }
    return new Date(day0 + Math.round(min * 60_000));
  };
  return { sunrise: event(1), sunset: event(-1), polar: null };
}
