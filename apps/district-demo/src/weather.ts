// Current weather at a district's location from the US National Weather Service API
// (api.weather.gov: free, no key, public domain data, CORS enabled), mapped to a small set of
// visual parameters. Pure parsing is separate from fetching so it can be tested offline.

export interface Weather {
  /** 0 clear .. 1 overcast */
  cloud: number;
  /** 0..1 */
  rain: number;
  /** 0..1 */
  snow: number;
  /** 0..1 (mist / fog / haze) */
  fog: number;
  /** m/s */
  wind: number;
  /** °C, null when unknown */
  tempC: number | null;
  label: string;
  source: string;
}

export const PRESETS: Record<string, Omit<Weather, 'source' | 'tempC'>> = {
  clear: { cloud: 0, rain: 0, snow: 0, fog: 0, wind: 2, label: 'Ясно' },
  partly: { cloud: 0.45, rain: 0, snow: 0, fog: 0, wind: 4, label: 'Переменная облачность' },
  overcast: { cloud: 1, rain: 0, snow: 0, fog: 0.1, wind: 5, label: 'Пасмурно' },
  rain: { cloud: 1, rain: 0.75, snow: 0, fog: 0.2, wind: 7, label: 'Дождь' },
  snow: { cloud: 1, rain: 0, snow: 0.8, fog: 0.25, wind: 4, label: 'Снег' },
  fog: { cloud: 0.8, rain: 0, snow: 0, fog: 1, wind: 1, label: 'Туман' },
  windy: { cloud: 0.35, rain: 0, snow: 0, fog: 0, wind: 14, label: 'Ветрено' },
};

const COVER: Record<string, number> = { SKC: 0, CLR: 0, FEW: 0.2, SCT: 0.45, BKN: 0.75, OVC: 1, VV: 1 };
const INTENSITY: Record<string, number> = { light: 0.4, heavy: 1 };

interface NwsQuantity {
  value: number | null;
  unitCode?: string;
}
interface NwsObservation {
  properties?: {
    textDescription?: string;
    temperature?: NwsQuantity;
    windSpeed?: NwsQuantity;
    windGust?: NwsQuantity;
    visibility?: NwsQuantity;
    cloudLayers?: Array<{ amount?: string }>;
    presentWeather?: Array<{ intensity?: string | null; weather?: string }>;
  };
}

/** NWS /stations/{id}/observations/latest JSON -> visual weather. */
export function parseNws(json: unknown, station: string): Weather {
  const p = (json as NwsObservation)?.properties ?? {};
  const w: Weather = { cloud: 0, rain: 0, snow: 0, fog: 0, wind: 3, tempC: null, label: p.textDescription || '—', source: `NWS ${station}` };
  for (const l of p.cloudLayers ?? []) w.cloud = Math.max(w.cloud, COVER[l.amount ?? ''] ?? 0);
  for (const pw of p.presentWeather ?? []) {
    const k = (pw.weather ?? '').toLowerCase();
    const i = INTENSITY[pw.intensity ?? ''] ?? 0.7;
    if (/thunder/.test(k)) {
      w.rain = Math.max(w.rain, 1);
      w.cloud = 1;
    }
    if (/rain|drizzle|shower/.test(k)) w.rain = Math.max(w.rain, k.includes('drizzle') ? i * 0.6 : i);
    if (/snow|sleet|ice_pellets|graupel/.test(k)) w.snow = Math.max(w.snow, i);
    if (/fog|mist|haze|smoke/.test(k)) w.fog = Math.max(w.fog, k.includes('fog') ? 0.9 : 0.45);
  }
  // text fallback when presentWeather is empty
  const t = (p.textDescription ?? '').toLowerCase();
  if (/rain|drizzle|shower/.test(t)) w.rain = Math.max(w.rain, /light/.test(t) ? 0.4 : 0.7);
  if (/snow/.test(t)) w.snow = Math.max(w.snow, /light/.test(t) ? 0.4 : 0.7);
  if (/fog/.test(t)) w.fog = Math.max(w.fog, 0.8);
  if (/overcast|cloudy/.test(t)) w.cloud = Math.max(w.cloud, /mostly/.test(t) ? 0.75 : /partly/.test(t) ? 0.45 : 1);
  if (w.rain || w.snow) w.cloud = Math.max(w.cloud, 0.9);
  const vis = p.visibility?.value;
  if (typeof vis === 'number' && vis < 5000) w.fog = Math.max(w.fog, Math.min(1, (5000 - vis) / 4000));
  const kmh = p.windSpeed?.value;
  if (typeof kmh === 'number') w.wind = kmh / 3.6;
  const gust = p.windGust?.value;
  if (typeof gust === 'number') w.wind = Math.max(w.wind, (gust / 3.6) * 0.7);
  const temp = p.temperature?.value;
  if (typeof temp === 'number') w.tempC = temp;
  return w;
}

export async function fetchWeather(station: string): Promise<Weather> {
  const r = await fetch(`https://api.weather.gov/stations/${station}/observations/latest`, {
    headers: { Accept: 'application/geo+json' },
    cache: 'no-cache',
  });
  if (!r.ok) throw new Error(`NWS HTTP ${r.status}`);
  return parseNws(await r.json(), station);
}
