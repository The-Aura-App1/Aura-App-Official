// Scene shots: screenshots of a theme's scenery with every animation frozen at
// the same moments, so a rework can be checked to look exactly the same.
//   1. node scripts/serve-build.mjs build-audit 3124
//   2. node scripts/scene-shot.mjs --theme lantern-lake --out shots/before [--times 0,2.7,9.3] [--page /]
//   3. (after the change, rebuild and serve) ... --out shots/after
//   4. node scripts/scene-shot.mjs --compare shots/before shots/after
// The app's own content is hidden so only the scenery shows. Compare reports,
// per pair of shots, how many pixels differ and by how much.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

if (process.argv.includes('--compare')) {
  const [a, b] = process.argv.slice(process.argv.indexOf('--compare') + 1);
  let worst = 0;
  for (const f of fs.readdirSync(a).filter(x => x.endsWith('.png'))) {
    const A = PNG.sync.read(fs.readFileSync(path.join(a, f)));
    const B = PNG.sync.read(fs.readFileSync(path.join(b, f)));
    if (A.width !== B.width || A.height !== B.height) { console.log(f, 'different sizes'); worst = 1; continue; }
    let diff = 0, big = 0, max = 0;
    const out = new PNG({ width: A.width, height: A.height });
    for (let i = 0; i < A.data.length; i += 4) {
      const d = Math.max(Math.abs(A.data[i] - B.data[i]), Math.abs(A.data[i + 1] - B.data[i + 1]), Math.abs(A.data[i + 2] - B.data[i + 2]));
      if (d > 2) diff++;
      if (d > 24) big++;
      max = Math.max(max, d);
      // the diff image: differences in red over a faded copy
      out.data[i] = d > 2 ? 255 : A.data[i] * 0.25; out.data[i + 1] = d > 2 ? 0 : A.data[i + 1] * 0.25; out.data[i + 2] = d > 2 ? 0 : A.data[i + 2] * 0.25; out.data[i + 3] = 255;
    }
    const n = A.width * A.height;
    fs.writeFileSync(path.join(b, f.replace('.png', '.diff.png')), PNG.sync.write(out));
    console.log(`${f}: ${(diff / n * 100).toFixed(3)}% of pixels differ (>2/255), ${(big / n * 100).toFixed(3)}% clearly (>24/255), largest ${max}`);
    worst = Math.max(worst, big / n);
  }
  process.exit(0);
}

const BASE = arg('url', 'http://localhost:3124');
const THEME = arg('theme', 'lantern-lake');
const OUT = arg('out', 'scene-shots');
const PAGE = arg('page', '/');
// --signed-out: the public pages, paused on THEME (they draw some scenes bigger)
const OUTSIDE = process.argv.includes('--signed-out');
const TIMES = arg('times', '0,2.7,9.3,31.4').split(',').map(Number);
const SIZES = [{ name: 'phone', width: 390, height: 844, scale: 3, mobile: true }, { name: 'desktop', width: 1440, height: 900, scale: 1, mobile: false }];
// Hide the app so only the scenery shows
// (the public pages draw their scenery inside main, so there only the content goes)
const HIDE = (OUTSIDE ? '.aura-heaven, .aura-tour' : 'main, header, nav, aside, .aura-tour') + ' { visibility: hidden !important; }' + arg('css', '');
// Freeze every CSS animation at the same moment, with the same delays
// (waits until the GPU has the frozen frames too: animations it runs are paused separately)
const FREEZE = t => `(async () => { const all = document.getAnimations(); for (const a of all) { a.pause(); a.currentTime = ${t * 1000}; } document.querySelectorAll('svg').forEach(s => { if (s.pauseAnimations) { s.pauseAnimations(); s.setCurrentTime(${t}); } }); await Promise.all(all.map(a => a.ready)); for (let i = 0; i < 3; i++) await new Promise(r => requestAnimationFrame(r)); return all.length; })()`;

fs.mkdirSync(OUT, { recursive: true });
const port = 9990 + Math.floor(Math.random() * 9);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'aura-shot-'));
const chrome = spawn(process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
try {
  let t; for (let i = 0; i < 60 && !t; i++) { await sleep(200); try { t = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(x => x.type === 'page'); } catch { /* starting */ } }
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise(r => ws.addEventListener('open', r, { once: true }));
  let n = 0; const pend = new Map();
  ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
  const send = (method, params = {}) => new Promise(r => { const id = ++n; pend.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
  const evaluate = async (expression, awaitPromise = false) => (await send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true })).result.result.value;
  await send('Page.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `document.addEventListener('DOMContentLoaded', () => { const s = document.createElement('style'); s.textContent = ${JSON.stringify(HIDE)}; document.head.append(s); });` });
  for (const size of SIZES) {
    await send('Emulation.setDeviceMetricsOverride', { width: size.width, height: size.height, deviceScaleFactor: size.scale, mobile: size.mobile });
    await send('Page.navigate', { url: `${BASE}/favicon.ico` }); await sleep(300);
    const storage = { 'aura.tour.v2.audit-me': 'done', 'aura-audit-signed-out': OUTSIDE ? '1' : '0', ...(OUTSIDE ? { 'aura-scenery-paused': THEME } : null), 'aura-theme-id': THEME, 'aura-theme-base': THEME === 'light' || THEME === 'day' ? 'light' : 'dark' };
    await evaluate(`localStorage.clear(); Object.entries(${JSON.stringify(storage)}).forEach(([k, v]) => localStorage.setItem(k, v)); true`);
    await send('Page.navigate', { url: BASE + PAGE });
    await sleep(5000);
    for (const time of TIMES) {
      const count = await evaluate(FREEZE(time), true);
      await sleep(400);
      const shot = await send('Page.captureScreenshot', { format: 'png' });
      const file = path.join(OUT, `${THEME}${OUTSIDE ? '-out' : ''}-${size.name}-${time}.png`);
      fs.writeFileSync(file, Buffer.from(shot.result.data, 'base64'));
      console.log(file, `${count} animations frozen`);
    }
  }
  ws.close();
} finally {
  chrome.kill();
  await sleep(1000);
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
