// Solar position for a real place and time (NOAA / Astronomical Almanac low-precision formulas,
// ~0.1° for 1950-2050, enough for lighting). Pure, no three.js.

export interface Locale {
  name: string;
  lat: number; // degrees, north +
  lon: number; // degrees, east +
  /** Standard-time UTC offset in hours (e.g. -5 for US Eastern). */
  utcOffset: number;
  /** Daylight saving rule. */
  dst: 'us' | 'eu' | 'none';
}

export const LOCALES = {
  boston: { name: 'Бостон, 42.36° с.ш.', lat: 42.3601, lon: -71.0589, utcOffset: -5, dst: 'us' },
  miami: { name: 'Майами, 25.76° с.ш.', lat: 25.7617, lon: -80.1918, utcOffset: -5, dst: 'us' },
} as const satisfies Record<string, Locale>;

const RAD = Math.PI / 180;

/** n-th (1-based) weekday (0 = Sunday) of a month, as a day-of-month; n = -1 for the last one. */
function nthWeekday(year: number, month: number, weekday: number, n: number): number {
  if (n > 0) {
    const first = new Date(Date.UTC(year, month, 1)).getUTCDay();
    return 1 + ((weekday - first + 7) % 7) + (n - 1) * 7;
  }
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const last = new Date(Date.UTC(year, month, lastDay)).getUTCDay();
  return lastDay - ((last - weekday + 7) % 7);
}

/** UTC offset (hours) in effect on a local calendar date. */
export function utcOffsetOn(loc: Locale, y: number, m: number, d: number): number {
  const key = m * 100 + d; // month 0-based
  if (loc.dst === 'us') {
    const start = 2 * 100 + nthWeekday(y, 2, 0, 2); // 2nd Sunday of March
    const end = 10 * 100 + nthWeekday(y, 10, 0, 1); // 1st Sunday of November
    return loc.utcOffset + (key >= start && key < end ? 1 : 0);
  }
  if (loc.dst === 'eu') {
    const start = 2 * 100 + nthWeekday(y, 2, 0, -1);
    const end = 9 * 100 + nthWeekday(y, 9, 0, -1);
    return loc.utcOffset + (key >= start && key < end ? 1 : 0);
  }
  return loc.utcOffset;
}

/** UTC instant for a local wall-clock date and time (hours, fractional) at the locale. */
export function localToUtc(loc: Locale, y: number, m: number, d: number, hours: number): Date {
  const off = utcOffsetOn(loc, y, m, d);
  return new Date(Date.UTC(y, m, d) + (hours - off) * 3600e3);
}

export interface SunPos {
  /** Degrees above the horizon. */
  elevation: number;
  /** Degrees clockwise from north. */
  azimuth: number;
}

export function sunPosition(date: Date, lat: number, lon: number): SunPos {
  const n = date.getTime() / 86400e3 + 2440587.5 - 2451545.0; // days since J2000
  const L = (280.46 + 0.9856474 * n) % 360;
  const g = ((357.528 + 0.9856003 * n) % 360) * RAD;
  const lambda = (L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD;
  const eps = (23.439 - 0.0000004 * n) * RAD;
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda));
  const dec = Math.asin(Math.sin(eps) * Math.sin(lambda));
  const gmst = (18.697374558 + 24.06570982441908 * n) % 24; // hours
  const ha = (gmst * 15 + lon) * RAD - ra;
  const phi = lat * RAD;
  const el = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(ha));
  const az = Math.atan2(-Math.sin(ha), Math.tan(dec) * Math.cos(phi) - Math.sin(phi) * Math.cos(ha));
  // atmospheric refraction (small, matters near the horizon)
  const e = el / RAD;
  const refr = e > -1 ? 1.02 / Math.tan((e + 10.3 / (e + 5.11)) * RAD) / 60 : 0;
  return { elevation: e + refr, azimuth: ((az / RAD) % 360 + 360) % 360 };
}

/** Unit vector toward the sun in scene space: +X = east, -Z = north, +Y = up. */
export function sunVector(p: SunPos): [number, number, number] {
  const el = p.elevation * RAD;
  const az = p.azimuth * RAD;
  return [Math.cos(el) * Math.sin(az), Math.sin(el), -Math.cos(el) * Math.cos(az)];
}
