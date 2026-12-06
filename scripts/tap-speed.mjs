// Tap speed: how long the app takes to answer a tap on a slowed phone, per
// theme, so scene work that competes with taps shows up.
//   1. node scripts/serve-build.mjs build-audit 3124
//   2. node scripts/tap-speed.mjs [--themes night,abyss] [--cpu 4] [--rounds 3] [--out tap-speed.json]
//      --typing: instead, types into the sign-in page's email box (the public
//      pages' rotating scenery is behind it) and times each key press
// Opens the feed at 390x844 with the CPU slowed, lets the scene run, then taps
// the phone tab bar (Groups, Notifications, Feed) a few rounds. Reports each
// tap's time to the next paint (the Event Timing API, as INP uses), the median
// and the worst, plus slow frames while idle.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const BASE = arg('url', 'http://localhost:3124');
const THEMES = arg('themes', 'night,light,abyss,lantern-lake,golden-dunes,northern-lights').split(',');
const CPU = Number(arg('cpu', '4'));
const ROUNDS = Number(arg('rounds', '3'));
const OUT = arg('out', 'tap-speed.json');
const TABS = ['/groups', '/notifications', '/'];
const TYPING = process.argv.includes('--typing');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const port = 9950 + Math.floor(Math.random() * 40);

const SETUP = `(() => {
  window.__taps = [];
  new PerformanceObserver(l => { for (const e of l.getEntries()) if (['pointerdown', 'click', 'pointerup', 'keydown', 'keypress', 'keyup', 'input', 'beforeinput'].includes(e.name)) window.__taps.push({ name: e.name, d: e.duration, t: e.startTime }); })
    .observe({ type: 'event', durationThreshold: 16, buffered: true });
})()`;

// Frames over 3 s while nothing happens; a frame longer than 50 ms is slow
const IDLE = `new Promise(done => {
  let frames = 0, slow = 0, last = performance.now();
  const start = last, step = () => {
    const now = performance.now(); frames++; if (now - last > 50) slow++; last = now;
    if (now - start < 3000) requestAnimationFrame(step); else done(JSON.stringify({ frames, slow }));
  };
  requestAnimationFrame(step);
})`;

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'aura-tap-'));
const chrome = spawn(process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
const results = [];
try {
  let t; for (let i = 0; i < 60 && !t; i++) { await sleep(200); try { t = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(x => x.type === 'page'); } catch { /* starting */ } }
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise(r => ws.addEventListener('open', r, { once: true }));
  let n = 0; const pend = new Map();
  ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
  const send = (method, params = {}) => new Promise(r => { const id = ++n; pend.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
  const evaluate = async (expression, awaitPromise = false) => (await send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true })).result.result.value;
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: SETUP });
  for (const theme of THEMES) {
    await send('Emulation.setCPUThrottlingRate', { rate: 1 });
    await send('Page.navigate', { url: `${BASE}/favicon.ico` }); await sleep(300);
    const storage = { 'aura.tour.v2.audit-me': 'done', 'aura-audit-signed-out': TYPING ? '1' : '0', 'aura-theme-id': theme, 'aura-theme-base': theme === 'light' || theme === 'day' ? 'light' : 'dark' };
    await evaluate(`localStorage.clear(); Object.entries(${JSON.stringify(storage)}).forEach(([k, v]) => localStorage.setItem(k, v)); true`);
    await send('Page.navigate', { url: BASE + (TYPING ? '/signin' : '/') });
    await sleep(5000);
    await send('Emulation.setCPUThrottlingRate', { rate: CPU });
    await sleep(1500);
    const idle = JSON.parse(await evaluate(IDLE, true));
    await evaluate('window.__taps = []; true');
    let missed = 0;
    if (TYPING) {
      const ok = await evaluate(`(() => { const i = document.querySelector('input[type=email], input[name=email], input'); if (!i) return false; i.focus(); return true; })()`);
      if (!ok) missed++;
      for (const ch of 'someone.long@example.com'.slice(0, 8 * ROUNDS)) {
        await send('Input.dispatchKeyEvent', { type: 'keyDown', text: ch, key: ch, unmodifiedText: ch });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
        await sleep(350);
      }
    }
    for (let r = 0; r < (TYPING ? 0 : ROUNDS); r++) {
      for (const href of TABS) {
        // The phone tab bar's link (the last visible one, the sidebar is hidden on phones)
        const box = JSON.parse(await evaluate(`JSON.stringify((() => {
          const a = [...document.querySelectorAll('a[href="${href}"]')].filter(x => { const b = x.getBoundingClientRect(); return b.width && b.height && b.bottom <= innerHeight && b.top >= 0; }).pop();
          if (!a) return null; const b = a.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
        })())`));
        if (!box) { missed++; continue; }
        for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 });
        await sleep(2500);
      }
    }
    const taps = JSON.parse(await evaluate('JSON.stringify(window.__taps)'));
    // One interaction = the longest of its pointerdown, pointerup and click
    const byTap = [];
    for (const e of taps.sort((a, b) => a.t - b.t)) {
      const lastTap = byTap.at(-1);
      if (lastTap && e.t - lastTap.t < 300) lastTap.d = Math.max(lastTap.d, e.d); else byTap.push({ t: e.t, d: e.d });
    }
    const ds = byTap.map(x => Math.round(x.d)).sort((a, b) => a - b);
    results.push({ theme, cpu: CPU, taps: ds.length, missed, median: ds[Math.floor(ds.length / 2)] ?? null, worst: ds.at(-1) ?? null, all: ds, idleFrames: idle.frames, idleSlow: idle.slow });
    console.log(JSON.stringify(results.at(-1)));
  }
  ws.close();
} finally {
  chrome.kill();
  // Each run's Chrome profile is 100+ MB; leaving them filled the disk (2026-12-06)
  await sleep(1000);
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
fs.writeFileSync(OUT, JSON.stringify(results, null, 2));
