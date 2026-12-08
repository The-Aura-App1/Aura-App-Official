// Scene cost: how much work a theme's animated scenery makes while the page
// sits still, which the load-time numbers in phone-speed.mjs can't show.
//   1. node scripts/serve-build.mjs build-audit 3124
//   2. node scripts/scene-cost.mjs [--themes night,northern-lights,abyss] [--pages /,/games/m-pool] [--secs 5] [--css "extra CSS"] [--out scene-cost.json]
// Opens the feed at 390x844 (3x) with each theme, waits for it to settle, then
// records a Chrome trace for a few seconds with no input. Reports busy
// milliseconds per second on the page's main thread, the compositor, raster
// threads and the GPU process. Headless Chrome draws the GPU work in software,
// so GPU ms is a stand-in for how hard a phone's GPU works (blurs, blends,
// full-screen layers), and is the number to compare between themes or fixes.
// --css injects a style sheet first, to try a fix before making it; --js runs
// a script 4 s after load (e.g. to pause SVG <animate> elements).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const BASE = arg('url', 'http://localhost:3124');
const THEMES = arg('themes', 'night,light,northern-lights,abyss').split(',');
const SECS = Number(arg('secs', '5'));
const CSS = arg('css', '');
const JS = arg('js', '');
const OUT = arg('out', 'scene-cost.json');
// --pages: measure other pages instead of the feed (e.g. /games/m-pool,/games/m-chess)
const PAGES = arg('pages', '/').split(',');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const port = 9800 + Math.floor(Math.random() * 150);

function connect(url) {
  const ws = new WebSocket(url);
  let n = 0; const pend = new Map(); const listeners = [];
  ws.addEventListener('message', e => {
    const m = JSON.parse(e.data);
    if (pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } else listeners.forEach(f => f(m));
  });
  return new Promise(r => ws.addEventListener('open', () => r({
    ws, on: f => listeners.push(f),
    send: (method, params = {}) => new Promise(res => { const id = ++n; pend.set(id, res); ws.send(JSON.stringify({ id, method, params })); }),
  }), { once: true }));
}

const WORK = new Set(['Paint', 'UpdateAnimations', 'Animation', 'Document::updateStyleAndLayoutTree', 'ProxyMain::BeginMainFrame', 'BeginMainThreadFrame', 'LocalFrameView::RunPostLifecycleSteps', 'ScriptedAnimationController::serviceScriptedAnimations', 'PageAnimator::serviceScriptedAnimations', 'DocumentAnimations::UpdateAnimationTimingForAnimationFrame', 'Commit', 'BlinkGC', 'PrePaint', 'Layout', 'UpdateLayoutTree', 'Layerize', 'FunctionCall', 'FireAnimationFrame', 'TimerFire', 'Animation', 'UpdateLayer', 'Commit', 'PaintImage', 'Decode Image', 'HitTest']);
const TOP = new Set(['ThreadControllerImpl::RunTask', 'RunTask', 'ThreadPool_RunTask']);

function summarize(events) {
  const procs = {}, threads = {};
  for (const e of events) {
    if (e.ph !== 'M') continue;
    if (e.name === 'process_name') procs[e.pid] = e.args.name;
    if (e.name === 'thread_name') threads[`${e.pid}:${e.tid}`] = e.args.name;
  }
  const busy = { main: 0, compositor: 0, raster: 0, gpu: 0 };
  // Only top-level tasks, and not nested ones, so time isn't counted twice
  const open = {};
  for (const e of events.filter(x => x.ph === 'X' && TOP.has(x.name) && x.dur).sort((a, b) => a.ts - b.ts)) {
    const key = `${e.pid}:${e.tid}`;
    if (open[key] && e.ts < open[key]) continue;
    open[key] = e.ts + e.dur;
    const proc = procs[e.pid] ?? '', thread = threads[key] ?? '';
    let bucket = null;
    if (/GPU/i.test(proc) || /Viz/i.test(thread)) bucket = 'gpu';
    else if (/Renderer/i.test(proc) && thread === 'CrRendererMain') bucket = 'main';
    else if (/Renderer/i.test(proc) && /Compositor$/.test(thread)) bucket = 'compositor';
    else if (/Renderer/i.test(proc) && /Raster|CompositorTileWorker/i.test(thread)) bucket = 'raster';
    if (bucket) busy[bucket] += e.dur / 1000;
  }
  const out = {};
  for (const [k, v] of Object.entries(busy)) out[k] = Math.round(v / SECS);
  out.total = out.main + out.compositor + out.raster + out.gpu;
  // What the main thread spends its time on (ms per second, nested events overlap)
  // the page's main thread: the renderer main thread with the most top-level work
  const work = {};
  for (const e of events) if (e.ph === 'X' && TOP.has(e.name) && e.dur) work[`${e.pid}:${e.tid}`] = (work[`${e.pid}:${e.tid}`] ?? 0) + e.dur;
  const mainKey = Object.entries(threads).filter(([k, n]) => n === 'CrRendererMain' && /Renderer/.test(procs[k.split(':')[0]] ?? '')).sort((a, b) => (work[b[0]] ?? 0) - (work[a[0]] ?? 0))[0]?.[0];
  const parts = {};
  for (const e of events) {
    if (e.ph !== 'X' || !e.dur || `${e.pid}:${e.tid}` !== mainKey || !WORK.has(e.name)) continue;
    parts[e.name] = (parts[e.name] ?? 0) + e.dur / 1000;
  }
  // Chrome's own reasons an animation stayed on the main thread (bit flags,
  // see FailureReason in Blink's compositor_animations.h), by animation name
  const failed = {};
  for (const e of events) {
    const d = e.args?.data;
    if (e.name !== 'Animation' || !d || !d.compositeFailed) continue;
    const key = `${d.name ?? d.id ?? '?'} reasons=${d.compositeFailed}${d.unsupportedProperties?.length ? ' props=' + d.unsupportedProperties.join('+') : ''}`;
    failed[key] = (failed[key] ?? 0) + 1;
  }
  out.notOnGpu = failed;
  out.mainParts = Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, Math.round(v / SECS)]).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]));
  return out;
}

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'aura-scene-'));
const chrome = spawn(process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
const results = [];
try {
  let t, v;
  for (let i = 0; i < 60 && !t; i++) {
    await sleep(200);
    try { t = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(x => x.type === 'page'); v = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); } catch { /* starting */ }
  }
  const page = await connect(t.webSocketDebuggerUrl);
  const browser = await connect(v.webSocketDebuggerUrl);
  const evaluate = async (expression, awaitPromise = false) => (await page.send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true })).result.result.value;
  await page.send('Page.enable');
  await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  await page.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  if (JS) await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.addEventListener('load', () => setTimeout(() => { ${JS} }, 4000));` });
  if (CSS) await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `document.addEventListener('DOMContentLoaded', () => { const s = document.createElement('style'); s.textContent = ${JSON.stringify(CSS)}; document.head.append(s); });` });
  for (const theme of THEMES) for (const where of PAGES) {
    await page.send('Page.navigate', { url: `${BASE}/favicon.ico` }); await sleep(300);
    const storage = { 'aura.tour.v2.audit-me': 'done', 'aura-audit-signed-out': '0', 'aura-theme-id': theme, 'aura-theme-base': theme === 'light' || theme === 'day' ? 'light' : 'dark' };
    await evaluate(`localStorage.clear(); Object.entries(${JSON.stringify(storage)}).forEach(([k, v]) => localStorage.setItem(k, v)); true`);
    await page.send('Page.navigate', { url: BASE + where });
    await sleep(6000);
    const events = [];
    const done = new Promise(r => browser.on(m => {
      if (m.method === 'Tracing.dataCollected') events.push(...m.params.value);
      if (m.method === 'Tracing.tracingComplete') r();
    }));
    await browser.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['toplevel', '__metadata', 'devtools.timeline', 'blink', 'cc', 'animation'], recordMode: 'recordAsMuchAsPossible' } });
    await sleep(SECS * 1000);
    await browser.send('Tracing.end');
    await done;
    const applied = await evaluate('document.documentElement.className');
    // Running animations the compositor can't take over: those on shapes
    // inside an SVG, and any that change something other than transform or opacity
    const anims = JSON.parse(await evaluate(`JSON.stringify((() => {
      const all = document.getAnimations().filter(a => a.playState === 'running');
      const props = a => [...new Set(a.effect.getKeyframes().flatMap(k => Object.keys(k)).filter(k => !['offset', 'easing', 'composite', 'computedOffset'].includes(k)))];
      const inSvg = a => a.effect.target instanceof SVGElement && !(a.effect.target instanceof SVGSVGElement);
      const slow = all.filter(a => inSvg(a) || props(a).some(p => p !== 'transform' && p !== 'opacity'));
      const names = {};
      for (const a of slow) { const k = (a.animationName || 'js') + (inSvg(a) ? ' [svg]' : '') + ' ' + props(a).join('+'); names[k] = (names[k] ?? 0) + 1; }
      return { running: all.length, mainThread: slow.length, names };
    })())`));
    Object.assign(anims, {});
    const sum = summarize(events);
    // Frames counted from the trace, not with requestAnimationFrame: a rAF loop
    // makes Chrome run a main-thread frame every time, and then it updates even
    // the GPU's animations on the main thread, which hides the difference.
    // drawn: frames the compositor drew; mainFrames: those that needed the
    // page's main thread (any main-thread animation forces one every frame).
    const count = name => events.filter(e => e.name === name && (e.ph === 'X' || e.ph === 'B' || e.ph === 'I' || e.ph === 'i')).length;
    const drawn = count('ProxyImpl::ScheduledActionDraw') || count('LayerTreeHostImpl::PrepareToDraw');
    const mainFrames = count('ProxyMain::BeginMainFrame');
    results.push({ theme, page: where, drawnPerSec: Math.round(drawn / SECS), mainFramesPerSec: Math.round(mainFrames / SECS), mainPerFrame: drawn ? +(sum.main * SECS / drawn).toFixed(2) : null, ...sum, anims, html: applied });
    const { html, ...shown } = results.at(-1); console.log(JSON.stringify(shown));
  }
  page.ws.close(); browser.ws.close();
} finally {
  chrome.kill();
  // Each run's Chrome profile is 100+ MB; leaving them filled the disk (2026-12-06)
  await sleep(1000);
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
fs.writeFileSync(OUT, JSON.stringify(results, null, 2));
