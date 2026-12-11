// node --experimental-strip-types tools/test-sun-weather.ts
import assert from 'node:assert/strict';
import { LOCALES, localToUtc, sunPosition, utcOffsetOn } from '../src/sun.ts';
import { parseNws } from '../src/weather.ts';

const B = LOCALES.boston;
const at = (y: number, m: number, d: number, h: number) => sunPosition(localToUtc(B, y, m, d, h), B.lat, B.lon);
// NOAA solar calculator reference values for Boston
const summer = at(2026, 5, 21, 12 + 41 / 60);
assert.ok(Math.abs(summer.elevation - 71.1) < 0.5 && Math.abs(summer.azimuth - 180) < 5, `summer noon ${JSON.stringify(summer)}`);
const winter = at(2026, 11, 21, 11 + 52 / 60);
assert.ok(Math.abs(winter.elevation - 24.2) < 0.5, `winter noon ${JSON.stringify(winter)}`);
assert.ok(at(2026, 11, 21, 3).elevation < -30, 'night');
assert.equal(utcOffsetOn(B, 2026, 6, 4), -4); // EDT
assert.equal(utcOffsetOn(B, 2026, 11, 11), -5); // EST

const rain = parseNws(
  { properties: { textDescription: 'Light Rain', temperature: { value: 4.4 }, windSpeed: { value: 18 }, visibility: { value: 8000 }, cloudLayers: [{ amount: 'BKN' }, { amount: 'OVC' }], presentWeather: [{ intensity: 'light', weather: 'rain' }] } },
  'KBOS',
);
assert.equal(rain.cloud, 1);
assert.equal(rain.rain, 0.4);
assert.equal(rain.wind, 5);
assert.equal(rain.tempC, 4.4);
const clear = parseNws({ properties: { textDescription: 'Clear', cloudLayers: [{ amount: 'CLR' }], presentWeather: [], windSpeed: { value: null } } }, 'KMIA');
assert.equal(clear.cloud + clear.rain + clear.snow + clear.fog, 0);
const fog = parseNws({ properties: { textDescription: 'Fog/Mist', visibility: { value: 400 }, presentWeather: [{ intensity: null, weather: 'fog_mist' }] } }, 'KBOS');
assert.ok(fog.fog > 0.8);
const snow = parseNws({ properties: { textDescription: 'Heavy Snow', presentWeather: [{ intensity: 'heavy', weather: 'snow' }] } }, 'KBOS');
assert.equal(snow.snow, 1);
console.log('sun + weather: 12 checks PASS');
