// Tests du thème (Auto/Système/Clair/Sombre) : `node tests/theme.spec.mjs` (nécessite playwright).
import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); }
catch { ({ chromium } = require(path.join(process.env.NODE_PATH || '/opt/node22/lib/node_modules', 'playwright'))); }

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };
const server = http.createServer((req, res) => {
  const f = path.join(root, req.url.split('?')[0] === '/' ? 'index.html' : req.url.split('?')[0]);
  if (!f.startsWith(root) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' });
  res.end(fs.readFileSync(f));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;

// Faux Leaflet : juste l'API utilisée par la page.
const LEAFLET_STUB = `window.__themeAtLeaflet = document.documentElement.dataset.theme; window.L = (() => {
  const chain = o => new Proxy(o, { get: (t, k) => k in t ? t[k] : () => chain({ getBounds: () => ({ pad: () => ({}) }) }) });
  return {
    Browser: { mobile: false },
    map: () => chain({ on() {}, getPane: () => document.createElement('div') }),
    tileLayer: (u, o) => { const c = document.createElement('div'); c.className = o.className || ''; const t = { getContainer: () => c, addTo: () => t }; return t; },
    polyline: () => chain({ addTo() { return this; }, setLatLngs() {}, getBounds: () => ({ pad: () => ({}) }) }),
    circleMarker: () => chain({ addTo() { return this; }, setLatLng() {} }),
  };
})();`;

function forecast(url) {
  const lat = new URL(url).searchParams.get('latitude').split(',');
  const models = ['gem_seamless', 'ecmwf_ifs025', 'gfs_seamless'];
  const times = []; const days = [];
  for (let d = 0; d < 7; d++) {
    const day = new Date(Date.UTC(2026, 10, 26 + d)).toISOString().slice(0, 10);
    days.push(day + 'T16:30');
    for (let h = 0; h < 24; h++) times.push(`${day}T${String(h).padStart(2, '0')}:00`);
  }
  const mk = () => {
    const hourly = { time: times }, daily = { time: days.map(s => s.slice(0, 10)) };
    for (const m of models) {
      for (const v of ['cloud_cover_low', 'cloud_cover_mid', 'cloud_cover_high', 'relative_humidity_2m', 'precipitation'])
        hourly[v + '_' + m] = times.map(() => v === 'cloud_cover_high' ? 50 : v === 'relative_humidity_2m' ? 60 : v === 'precipitation' ? 0 : 20);
      daily['sunset_' + m] = days;
    }
    return { hourly, daily };
  };
  return lat.map(mk);
}

const browser = await chromium.launch();
const results = [];
async function open({ time, mode, blockStorage, rawTheme, colorScheme, viewport } = {}) {
  const ctx = await browser.newContext({ colorScheme: colorScheme || 'light', viewport: viewport || { width: 900, height: 900 } });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', e => page.errors.push(String(e)));
  page.on('console', m => { if (m.type() === 'error') page.errors.push(m.text()); });
  await page.route('**/*', route => {
    const u = route.request().url();
    if (u.startsWith(base)) return route.continue();
    if (/leaflet.*\.js/.test(u)) return route.fulfill({ contentType: 'text/javascript', body: LEAFLET_STUB });
    if (/\.css|fonts\.googleapis/.test(u)) return route.fulfill({ contentType: 'text/css', body: '' });
    if (/air-quality/.test(u)) return route.fulfill({ contentType: 'application/json', body: '{"error":true}' });
    if (/open-meteo/.test(u) && /forecast/.test(u)) return route.fulfill({ contentType: 'application/json', body: JSON.stringify(forecast(u)) });
    return route.fulfill({ contentType: 'application/json', body: '{}' });
  });
  if (blockStorage) await page.addInitScript(() => { Object.defineProperty(window, 'localStorage', { get() { throw new Error('denied'); } }); });
  else {
    await page.addInitScript(([m, raw]) => {
      if (raw != null) localStorage.setItem('cs-theme', raw);
      else if (m) localStorage.setItem('cs-theme', JSON.stringify(m));
    }, [mode, rawTheme]);
  }
  if (time) await page.clock.install({ time: new Date(time) });
  await page.goto(base);
  await page.waitForFunction(() => window.Lueur, null, { timeout: 3000 }).catch(() => {});
  return page;
}
const theme = p => p.evaluate(() => document.documentElement.dataset.theme);

async function test(name, fn) {
  try { await fn(); results.push([name, true]); console.log('PASS', name); }
  catch (e) { results.push([name, false]); console.log('FAIL', name, '-', e.message.split('\n')[0]); }
}
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || ''} attendu ${b}, reçu ${a}`); };

await test('altitudeNoon', async () => {
  const p = await open({ time: '2026-11-26T17:00:00Z' });
  const alt = await p.evaluate(() => Lueur.sunAltitude(45.5017, -73.5673, new Date('2026-11-26T17:00:00Z')));
  if (!(alt >= 21 && alt <= 25)) throw new Error('altitude ' + alt);
  await p.context().close();
});

await test('autoAtNight', async () => {
  let p = await open({ time: '2026-11-26T23:30:00Z' });
  eq(await theme(p), 'dark', 'nuit');
  await p.context().close();
  p = await open({ time: '2026-11-26T17:00:00Z' });
  eq(await theme(p), 'light', 'jour');
  const bg = await p.evaluate(() => getComputedStyle(document.documentElement).backgroundImage + getComputedStyle(document.body).backgroundImage);
  if (!/linear-gradient/.test(bg)) throw new Error('pas de dégradé : ' + bg);
  await p.context().close();
});

await test('privateMode', async () => {
  let p = await open({ time: '2026-11-26T17:00:00Z', blockStorage: true });
  eq(await theme(p), 'light', 'stockage bloqué');
  eq(await p.$eval('#theme', e => e.value), 'auto', 'sélecteur');
  eq(p.errors.length, 0, 'erreurs console ' + p.errors.join('|'));
  await p.selectOption('#theme', 'dark');
  eq(await theme(p), 'dark', 'choix sans stockage');
  await p.context().close();
  p = await open({ time: '2026-11-26T23:30:00Z', rawTheme: 'FOO' });
  eq(await p.$eval('#theme', e => e.value), 'auto', 'valeur inconnue');
  eq(await theme(p), 'dark', 'auto la nuit');
  eq(p.errors.length, 0, 'erreurs console ' + p.errors.join('|'));
  await p.context().close();
});

await test('followsPlace', async () => {
  const p = await open({ time: '2026-11-26T23:30:00Z' });
  eq(await theme(p), 'dark', 'départ');
  const t = await p.evaluate(() => { setLoc({ name: 'Tokyo', lat: 35.68, lon: 139.69 }); return document.documentElement.dataset.theme; });
  eq(t, 'light', 'Tokyo');
  await p.context().close();
});

await test('systemLive', async () => {
  const p = await open({ time: '2026-11-26T17:00:00Z', mode: 'system', colorScheme: 'light' });
  eq(await theme(p), 'light', 'système clair');
  await p.emulateMedia({ colorScheme: 'dark' });
  await p.waitForFunction(() => document.documentElement.dataset.theme === 'dark', null, { timeout: 2000 });
  await p.emulateMedia({ colorScheme: 'light' });
  await p.waitForFunction(() => document.documentElement.dataset.theme === 'light', null, { timeout: 2000 });
  await p.context().close();
});

await test('gradientClamp', async () => {
  const p = await open({ time: '2026-11-26T17:00:00Z' });
  const [a, b] = await p.evaluate(() => [Lueur.skyGradient(45, false)[0], Lueur.skyGradient(-40, true)[0]]);
  eq(a, '#9fc3e9', 'clair haut'); eq(b, '#05081c', 'sombre bas');
  await p.context().close();
});

await test('noFlash', async () => {
  const p = await open({ time: '2026-11-26T23:30:00Z', mode: 'light' });
  eq(await p.evaluate(() => window.__themeAtLeaflet), 'light', 'thème avant Leaflet');
  await p.context().close();
});

await test('resolveDark', async () => {
  const p = await open({ time: '2026-11-26T17:00:00Z' });
  const r = await p.evaluate(() => [Lueur.resolveDark('auto', -6, false), Lueur.resolveDark('auto', -6.1, false), Lueur.resolveDark('system', 50, true), Lueur.resolveDark('light', -50, true), Lueur.resolveDark('dark', 50, false)]);
  eq(JSON.stringify(r), '[false,true,true,false,true]');
  await p.context().close();
});

await test('mobileNoOverflow', async () => {
  const p = await open({ time: '2026-11-26T17:00:00Z', viewport: { width: 390, height: 844 } });
  const o = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  eq(o <= 0, true, 'débordement ' + o);
  await p.context().close();
});

if (process.env.SHOTS) {
  for (const [n, t, m] of [['noon-light', '2026-11-26T17:00:00Z'], ['golden-hour', '2026-11-26T21:15:00Z'], ['night-dark', '2026-11-27T00:30:00Z']]) {
    const p = await open({ time: t, viewport: { width: 390, height: 844 } });
    await p.waitForTimeout(400);
    await p.screenshot({ path: path.join(process.env.SHOTS, `task2-${n}.png`) });
    await p.context().close();
  }
}

await browser.close(); server.close();
const bad = results.filter(r => !r[1]).length;
console.log(`${results.length - bad}/${results.length} réussis`);
process.exit(bad ? 1 : 0);
