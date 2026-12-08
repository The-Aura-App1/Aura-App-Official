// Game drag: drags a finger round a game's board on a slowed phone (390x844, 3x)
// and reports the frame rate, slow frames and long animation frames meanwhile,
// so scenery or board work that makes aiming lag shows up.
//   1. node scripts/serve-build.mjs build-audit 3124
//   2. node scripts/game-drag.mjs [themes=light,lantern-lake] [pages=/games/m-pool,/games/m-golf] [cpu=4]
//      CSS="..." injects a style sheet first, to try a fix before making it
// The audit build has a match for every game at /games/m-<game>.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const THEMES = (process.argv[2] ?? 'light,lantern-lake').split(',');
const PAGES = (process.argv[3] ?? '/games/m-pool,/games/m-golf').split(',');
const CPU = +(process.argv[4] ?? 4);
const CSS = process.env.CSS ?? '';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const port = 9960 + Math.floor(Math.random() * 9);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'aura-drag-'));
const chrome = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe',
  ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
try {
  let t; for (let i = 0; i < 150 && !t; i++) { await sleep(200); try { t = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(x => x.type === 'page'); } catch {} }
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise(r => ws.addEventListener('open', r, { once: true }));
  let n = 0; const pend = new Map();
  ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
  const send = (method, params = {}) => new Promise(r => { const id = ++n; pend.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
  const ev = async (expression, awaitPromise = false) => { const r = await send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true }); return r.result.exceptionDetails ? 'ERR ' + (r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text) : r.result.result.value; };
  await send('Page.enable'); await send('Page.bringToFront');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  if (CSS) await send('Page.addScriptToEvaluateOnNewDocument', { source: `document.addEventListener('DOMContentLoaded', () => { const s = document.createElement('style'); s.textContent = ${JSON.stringify(CSS)}; document.head.append(s); });` });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__loaf = []; new PerformanceObserver(l => window.__loaf.push(...l.getEntries().map(e => ({ s: e.startTime, d: e.duration, b: e.blockingDuration, r: e.renderStart ? e.startTime + e.duration - e.renderStart : 0 })))).observe({ type: 'long-animation-frame', buffered: true });` });
  for (const theme of THEMES) for (const page of PAGES) {
    await send('Emulation.setCPUThrottlingRate', { rate: 1 });
    await send('Page.navigate', { url: 'http://localhost:3124/favicon.ico' }); await sleep(300);
    const storage = { 'aura.tour.v2.audit-me': 'done', 'aura-audit-signed-out': '0', 'aura-theme-id': theme, 'aura-theme-base': theme === 'light' || theme === 'day' ? 'light' : 'dark' };
    await ev(`localStorage.clear(); Object.entries(${JSON.stringify(storage)}).forEach(([k, v]) => localStorage.setItem(k, v)); true`);
    await send('Page.navigate', { url: 'http://localhost:3124' + page }); await sleep(6000);
    // the board: the biggest svg inside main that takes touches
    const box = JSON.parse(await ev(`JSON.stringify((() => { const svgs = [...document.querySelectorAll('main svg')].filter(s => s.closest('main')); let best = null, area = 0; for (const s of svgs) { const r = s.getBoundingClientRect(); if (r.width * r.height > area) { area = r.width * r.height; best = r; } } best && window.scrollTo(0, scrollY + best.top - 120); const r = best && (svgs.find(s => s.getBoundingClientRect().width * s.getBoundingClientRect().height === area)).getBoundingClientRect(); return r && { x: r.x, y: r.y, w: r.width, h: r.height }; })())`));
    if (!box) { console.log(theme, page, 'no board'); continue; }
    await sleep(800);
    await send('Emulation.setCPUThrottlingRate', { rate: CPU });
    await sleep(1500);
    await ev('window.__loaf.length = 0; window.__t0 = performance.now(); window.__frames = []; (function f(t) { window.__frames.push(t); if (performance.now() - window.__t0 < 6000) requestAnimationFrame(f); })(performance.now()); true');
    const cx = box.x + box.w * 0.5, cy = box.y + Math.min(box.h * 0.35, 300);
    const T = (type, x, y) => send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] });
    const start = Date.now();
    await T('touchStart', cx, cy);
    for (let i = 1; i <= 120; i++) {
      const a = i / 120 * Math.PI * 2;
      await T('touchMove', cx + Math.cos(a) * box.w * 0.3, cy + Math.sin(a) * 60);
      await sleep(16);
    }
    // stay pressed (a pull would shoot on release): cancel instead
    await send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
    const secs = (Date.now() - start) / 1000;
    const res = JSON.parse(await ev(`JSON.stringify((() => { const f = window.__frames; const gaps = f.slice(1).map((t, i) => t - f[i]).filter(g => g < 2000); const dur = (performance.now() - window.__t0); const loaf = window.__loaf; return { fps: +(f.length / (dur / 1000)).toFixed(1), slow: gaps.filter(g => g > 50).length, worst: Math.round(Math.max(0, ...gaps)), loafMs: Math.round(loaf.reduce((a, e) => a + e.d, 0)), loafN: loaf.length, renderMs: Math.round(loaf.reduce((a, e) => a + e.r, 0)) }; })())`));
    console.log(theme.padEnd(13), page.padEnd(17), `drag ${secs.toFixed(1)}s`, JSON.stringify(res));
  }
  ws.close();
} finally { chrome.kill(); await sleep(1000); fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); }
