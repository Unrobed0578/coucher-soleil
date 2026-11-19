// Calcul de la note de coucher de soleil. Partagé par index.html (<script src>) et alerte.js (require).
// Vérification : node score.js
(function (root) {
  const API = 'https://api.open-meteo.com/v1/forecast';
  const AQ = 'https://air-quality-api.open-meteo.com/v1/air-quality';
  const MODELS = ['gem_seamless', 'ecmwf_ifs025', 'gfs_seamless']; // GEM d'abord : le plus précis au Québec
  const HORIZON_KM = [50, 100, 200];
  const HORIZON_W = [0.4, 0.35, 0.25];

  // Courbes [valeur, facteur 0-1]. ponytail: poids choisis à la main ; la calibration (notes réelles) corrige l'ensemble.
  const CANVAS = [[0, 0.3], [0.2, 0.75], [0.35, 1], [0.7, 1], [0.9, 0.65], [1, 0.45]]; // nuages moyens+hauts
  const LOW = [[0, 1], [0.3, 1], [0.7, 0.45], [1, 0.15]];                            // nuages bas locaux
  const HORIZON = [[0, 1], [0.3, 0.9], [0.6, 0.5], [0.9, 0.15], [1, 0.1]];           // horizon bouché
  const RH = [[0, 1], [75, 1], [90, 0.8], [100, 0.6]];                               // humidité %
  const AOD = [[0, 0.9], [0.1, 1], [0.3, 1], [0.6, 0.75], [1, 0.5], [2, 0.3]];       // aérosols

  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const rad = d => d * Math.PI / 180, deg = r => r * 180 / Math.PI;

  // Interpolation linéaire ; valeur absente => facteur neutre (1).
  function curve(pts, x) {
    if (x == null || Number.isNaN(x)) return 1;
    if (x <= pts[0][0]) return pts[0][1];
    for (let i = 1; i < pts.length; i++) {
      const [x1, y1] = pts[i];
      if (x <= x1) { const [x0, y0] = pts[i - 1]; return y0 + (y1 - y0) * (x - x0) / (x1 - x0); }
    }
    return pts[pts.length - 1][1];
  }

  // Azimut du coucher (degrés depuis le nord), précision ~1°.
  function sunsetAzimuth(lat, date) {
    const d = new Date(date + 'T12:00:00Z');
    const n = Math.round((d - Date.UTC(d.getUTCFullYear(), 0, 0)) / 864e5);
    const decl = rad(23.44) * Math.sin(2 * Math.PI * (284 + n) / 365);
    return 360 - deg(Math.acos(clamp(Math.sin(decl) / Math.cos(rad(lat)), -1, 1)));
  }

  // Point à `km` dans la direction `bearing`.
  function destination(lat, lon, bearing, km) {
    const d = km / 6371, b = rad(bearing), p1 = rad(lat), l1 = rad(lon);
    const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
    const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
    return [deg(p2), deg(l2)];
  }

  async function fetchForecast(points, models, days) {
    const r = await fetch(API + '?' + new URLSearchParams({
      latitude: points.map(p => p[0].toFixed(3)).join(','),
      longitude: points.map(p => p[1].toFixed(3)).join(','),
      hourly: 'cloud_cover_low,cloud_cover_mid,cloud_cover_high,relative_humidity_2m,precipitation',
      daily: 'sunset', models: models.join(','), timezone: 'auto', forecast_days: days,
    }));
    if (!r.ok) throw new Error('Open-Meteo ' + r.status + ' : ' + (await r.text()).slice(0, 200));
    const j = await r.json();
    return Array.isArray(j) ? j : [j];
  }

  async function fetchAod(lat, lon, days) {
    try {
      const r = await fetch(AQ + '?' + new URLSearchParams({ latitude: lat, longitude: lon, hourly: 'aerosol_optical_depth', timezone: 'auto', forecast_days: days }));
      const j = await r.json(), m = {};
      j.hourly.time.forEach((t, k) => { m[t] = j.hourly.aerosol_optical_depth[k]; });
      return m;
    } catch { return null; } // aérosols optionnels : facteur neutre si indisponibles
  }

  // Avec plusieurs modèles les variables sont suffixées (_gem_seamless), avec un seul elles ne le sont pas.
  const series = (loc, block, name, model) => loc[block][name + '_' + model] ?? loc[block][name];
  function at(arr, i, frac) {
    const a = arr?.[i], b = arr?.[i + 1];
    if (a == null) return null;
    return b == null ? a : a + (b - a) * frac;
  }

  // locs = [observateur, horizon 50 km, 100 km, 200 km] ; sunset = 'YYYY-MM-DDTHH:MM' heure locale.
  function scoreModel(locs, model, sunset, aod) {
    const o = locs[0], key = sunset.slice(0, 13) + ':00', i = o.hourly.time.indexOf(key);
    if (i < 0) return null;
    const frac = Number(sunset.slice(14, 16)) / 60;
    const g = (loc, name) => at(series(loc, 'hourly', name, model), i, frac);
    const low = g(o, 'cloud_cover_low'), mid = g(o, 'cloud_cover_mid'), high = g(o, 'cloud_cover_high');
    if (low == null || mid == null || high == null) return null; // modèle sans données à cette échéance
    const canvas = 1 - (1 - mid / 100) * (1 - high / 100);
    const block = locs.slice(1).reduce((s, p, k) => {
      const L = (g(p, 'cloud_cover_low') ?? low) / 100, M = (g(p, 'cloud_cover_mid') ?? mid) / 100;
      return s + HORIZON_W[k] * (1 - (1 - L) * (1 - 0.5 * M));
    }, 0);
    const rh = g(o, 'relative_humidity_2m'), pr = g(o, 'precipitation') ?? 0;
    const rainBefore = (series(o, 'hourly', 'precipitation', model) || []).slice(Math.max(0, i - 6), i).reduce((s, v) => s + (v || 0), 0);
    const aodV = aod ? aod[key] ?? null : null;
    const factors = {
      canvas: curve(CANVAS, canvas), low: curve(LOW, low / 100), horizon: curve(HORIZON, block),
      humidity: curve(RH, rh), aod: curve(AOD, aodV), rain: pr > 0.2 ? 0.5 : 1,
    };
    const bonus = rainBefore > 1 && pr < 0.1 && block < 0.5 ? 8 : 0; // air lavé après la pluie
    const score = clamp(Math.round(100 * Object.values(factors).reduce((a, b) => a * b, 1) + bonus), 0, 100);
    return { model, score, factors, raw: { low, canvas: canvas * 100, block: block * 100, rh, pr, aod: aodV, bonus } };
  }

  // ponytail: azimut du jour utilisé pour les 7 jours (dérive < 3°/semaine, ~10 km à 200 km).
  async function forecast(lat, lon, days = 7) {
    const azimuth = sunsetAzimuth(lat, new Date().toISOString().slice(0, 10));
    const pts = [[lat, lon], ...HORIZON_KM.map(km => destination(lat, lon, azimuth, km))];
    const [locs, aod] = await Promise.all([fetchForecast(pts, MODELS, days), fetchAod(lat, lon, days)]);
    const o = locs[0];
    return {
      azimuth, aod,
      days: o.daily.time.map((date, d) => {
        const sunset = series(o, 'daily', 'sunset', MODELS[0])[d];
        const runs = sunset ? MODELS.map(m => scoreModel(locs, m, sunset, aod)).filter(Boolean) : [];
        if (!runs.length) return { date, sunset, runs, score: null };
        const s = runs.map(r => r.score), spread = Math.max(...s) - Math.min(...s);
        return {
          date, sunset, runs, spread,
          score: Math.round(s.reduce((a, b) => a + b) / s.length),
          confidence: clamp(Math.round(92 - 9 * d - 0.6 * spread), 5, 95),
        };
      }),
    };
  }

  // Grille n×n de spots autour du lieu, modèle GEM seul (limite d'appels Open-Meteo).
  async function grid(lat, lon, dayIdx, azimuth, aod, n = 5, stepKm = 25) {
    const half = (n - 1) / 2, centers = [];
    for (let y = -half; y <= half; y++)
      for (let x = -half; x <= half; x++)
        centers.push([lat + y * stepKm / 111.32, lon + x * stepKm / (111.32 * Math.cos(rad(lat)))]);
    const pts = centers.flatMap(c => [c, ...HORIZON_KM.map(km => destination(c[0], c[1], azimuth, km))]);
    const locs = await fetchForecast(pts, ['gem_seamless'], dayIdx + 1);
    return centers.map((c, k) => {
      const group = locs.slice(k * 4, k * 4 + 4), sunset = series(group[0], 'daily', 'sunset', 'gem_seamless')[dayIdx];
      const r = sunset && scoreModel(group, 'gem_seamless', sunset, aod);
      return { lat: c[0], lon: c[1], score: r ? r.score : null };
    });
  }

  // ponytail: correction linéaire globale réel ≈ a·prédit + b ; passer à une régression par facteur après ~30 notes.
  function fitCalibration(hist) {
    if (hist.length < 5) return null;
    const n = hist.length, mx = hist.reduce((s, h) => s + h.pred, 0) / n, my = hist.reduce((s, h) => s + h.real, 0) / n;
    const sxx = hist.reduce((s, h) => s + (h.pred - mx) ** 2, 0), sxy = hist.reduce((s, h) => s + (h.pred - mx) * (h.real - my), 0);
    const a = sxx ? clamp(sxy / sxx, 0.5, 1.5) : 1;
    return { a, b: my - a * mx, n };
  }
  const calibrate = (score, cal) => score == null || !cal ? score : clamp(Math.round(cal.a * score + cal.b), 0, 100);

  const api = { MODELS, curve, sunsetAzimuth, destination, scoreModel, forecast, grid, fitCalibration, calibrate };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Sunset = api;

  if (typeof require !== 'undefined' && require.main === module) {
    const assert = require('assert');
    assert.strictEqual(curve([[0, 0], [1, 10]], 0.5), 5);
    const az = sunsetAzimuth(45.5, '2026-11-18'); assert(az > 238 && az < 245, az);
    const azJ = sunsetAzimuth(45.5, '2026-06-21'); assert(azJ > 300 && azJ < 308, azJ);
    assert(Math.abs(destination(45, -73, 0, 111.2)[0] - 46) < 0.01);
    const mk = (low, mid, high) => ({ hourly: { time: ['2026-11-18T16:00', '2026-11-18T17:00'], cloud_cover_low: [low, low], cloud_cover_mid: [mid, mid], cloud_cover_high: [high, high], relative_humidity_2m: [60, 60], precipitation: [0, 0] } });
    const beau = scoreModel([mk(0, 20, 40), mk(0, 0, 0), mk(0, 0, 0), mk(0, 0, 0)], 'x', '2026-11-18T16:21', null);
    const gris = scoreModel([mk(100, 50, 50), mk(100, 0, 0), mk(100, 0, 0), mk(100, 0, 0)], 'x', '2026-11-18T16:21', null);
    assert(beau.score >= 80, beau.score); assert(gris.score <= 10, gris.score);
    const cal = fitCalibration([10, 30, 50, 70, 90].map(p => ({ pred: p, real: 1.2 * p - 5 })));
    assert(Math.abs(cal.a - 1.2) < 1e-9 && Math.abs(cal.b + 5) < 1e-9);
    console.log('score.js : OK');
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
