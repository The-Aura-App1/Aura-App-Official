// Bakes the scenes' static drawings into images (see src/components/scenes/Baked.jsx).
//   1. REACT_APP_PHONE_AUDIT=1 BUILD_PATH=build-audit npx react-scripts build
//   2. node scripts/serve-build.mjs build-audit 3124
//   3. node scripts/bake-scenes.mjs [--url http://localhost:3124] [--themes day,abyss] [--only name1,name2]
// Opens the app with ?bake=1 on each theme, where every <Baked> shows its
// original <svg> marked with data-bake. Each one is copied (without its own
// class and style, which stay on the element in the app) onto a transparent
// stage and photographed twice:
//   - <name>.webp: the whole drawing (its bounding box with room for strokes
//     and filters, kept to its viewBox unless it may spill past it), `px`
//     pixels to the viewBox's width. Used on wide screens.
//   - <name>.tall.webp: only the part portrait phones and tablets can ever
//     show (measured on several of them, through every frame of the
//     animations that move it), at the density they show it. They scale a
//     scene to the screen's height, which on a phone is about 2.5 times the
//     wide image's density: the wide image there looks soft. Skipped for
//     soft drawings (blurred clouds, aurora glow), which look the same either way.
// Both are trimmed to what was drawn; the area each covers, in viewBox
// units, goes in src/components/scenes/bakedImages.json with the themes it
// appears in (so a theme's images can load with its scene). Then rebuild and
// check the scenes look the same (scripts/scene-shot.mjs --compare).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const BASE = arg('url', 'http://localhost:3124');
// Every theme with scenery, so every Baked drawing gets visited
const THEMES = arg('themes', 'day,night,snowy-peaks,duskfall,city-skies,northern-lights,firefly-grove,sky-isles,abyss,golden-dunes,lantern-lake').split(',');
const ONLY = arg('only', '').split(',').filter(Boolean);
const OUT = path.join('public', 'scenes');
const QUALITY = Number(arg('quality', '88'));
const DESK = { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false };
// Screens the tall image must cover: Baked uses it up to this aspect ratio
// (keep in step with TALL in Baked.jsx), so the widest one sits right on it
const TALL_SCREENS = [
  { width: 393, height: 852, deviceScaleFactor: 3, mobile: true }, // iPhone 15 Pro
  { width: 430, height: 932, deviceScaleFactor: 3, mobile: true }, // Pro Max
  { width: 360, height: 780, deviceScaleFactor: 3, mobile: true },
  { width: 820, height: 1180, deviceScaleFactor: 2, mobile: true }, // iPad Air
  { width: 1024, height: 1366, deviceScaleFactor: 2, mobile: true }, // iPad Pro
  { width: 960, height: 1200, deviceScaleFactor: 2, mobile: false }, // aspect 4:5, the limit
];
const TALL_MAX_PIXELS = 8e6; // decoded that's 32 MB; past it, bake a little softer
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---- In the page (sent as source, so these use nothing from out here) ----

// For each marked drawing: its bounding box, and the part of it that's on
// screen (in viewBox units) and how many device pixels a unit takes, over
// every frame of the page's animations
function measurePage(names) {
  const ALIGN = { xMin: 0, xMid: 0.5, xMax: 1, YMin: 0, YMid: 0.5, YMax: 1 };
  const out = {};
  const els = names.map(n => document.querySelector(`[data-bake="${n}"]`));
  els.forEach((svg, i) => {
    if (!svg) return;
    const b = svg.getBBox();
    out[names[i]] = { bbox: [b.x, b.y, b.width, b.height], vis: null, density: [0, 0] };
  });
  const anims = document.getAnimations();
  const STEPS = 32;
  for (let k = 0; k <= STEPS; k++) {
    for (const a of anims) {
      const t = a.effect?.getComputedTiming?.();
      if (!t) continue;
      const d = Number(t.duration) || 0;
      a.pause();
      // two durations covers alternate-direction animations
      a.currentTime = Math.max(0, Number(a.effect.getTiming().delay) || 0) + (k / STEPS) * d * 2;
    }
    els.forEach((svg, i) => {
      if (!svg) return;
      const r = svg.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const [bx, by, bw, bh] = svg.getAttribute('viewBox').split(/[\s,]+/).map(Number);
      const par = svg.getAttribute('preserveAspectRatio') || 'xMidYMid meet';
      let sx, sy, ox, oy;
      if (par === 'none') { sx = r.width / bw; sy = r.height / bh; ox = r.left; oy = r.top; } else {
        const [align, fit = 'meet'] = par.split(' ');
        const s = (fit === 'slice' ? Math.max : Math.min)(r.width / bw, r.height / bh);
        sx = sy = s;
        ox = r.left + (r.width - bw * s) * (ALIGN[align.slice(0, 4)] ?? 0.5);
        oy = r.top + (r.height - bh * s) * (ALIGN[align.slice(4)] ?? 0.5);
      }
      const spills = svg.dataset.bakeSpills === '1';
      const cx0 = spills ? 0 : Math.max(0, r.left), cy0 = spills ? 0 : Math.max(0, r.top);
      const cx1 = spills ? innerWidth : Math.min(innerWidth, r.right), cy1 = spills ? innerHeight : Math.min(innerHeight, r.bottom);
      if (cx1 <= cx0 || cy1 <= cy0) return;
      const v = [bx + (cx0 - ox) / sx, by + (cy0 - oy) / sy, bx + (cx1 - ox) / sx, by + (cy1 - oy) / sy];
      const o = out[names[i]];
      o.vis = o.vis ? [Math.min(o.vis[0], v[0]), Math.min(o.vis[1], v[1]), Math.max(o.vis[2], v[2]), Math.max(o.vis[3], v[3])] : v;
      o.density = [Math.max(o.density[0], sx * devicePixelRatio), Math.max(o.density[1], sy * devicePixelRatio)];
    });
  }
  return JSON.stringify(out);
}

// Put one marked drawing alone on a transparent stage, showing `region` (in
// viewBox units) at `density` ([across, down]) pixels a unit, with any
// gradients or filters it borrows from elsewhere
function stagePage(name, region, density) {
  const src = document.querySelector(`[data-bake="${name}"]`);
  if (!src) return null;
  const [x, y, w, h] = region;
  const pxW = Math.round(w * density[0]), pxH = Math.round(h * density[1]);
  const svg = src.cloneNode(true);
  for (const a of ['class', 'style', 'data-bake', 'data-bake-px', 'data-bake-spills', 'data-bake-soft', 'data-bake-margin']) svg.removeAttribute(a);
  svg.setAttribute('viewBox', `${x} ${y} ${w} ${h}`);
  svg.setAttribute('width', pxW); svg.setAttribute('height', pxH);
  svg.setAttribute('preserveAspectRatio', 'none');
  const missing = [...new Set([...svg.outerHTML.matchAll(/url\(#([^)]+)\)/g)].map(m => m[1]))]
    .filter(id => !svg.querySelector('#' + CSS.escape(id)));
  if (missing.length) {
    const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
    for (const id of missing) { const d = document.getElementById(id); if (d) defs.appendChild(d.cloneNode(true)); }
    svg.prepend(defs);
  }
  // Give the copy's gradients, clip paths, masks and filters ids of their
  // own. Otherwise url(#...) finds the original's first, inside the page we
  // hide below, and a hidden clip path or mask clips everything away.
  let markup = svg.outerHTML;
  for (const el of svg.querySelectorAll('[id]')) {
    const id = el.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    markup = markup.replace(new RegExp(`(id="|url\\(#|href="#)${id}(?=[")])`, 'g'), `$1aura-bake-${el.id}`);
  }
  document.getElementById('aura-bake-stage')?.remove();
  const stage = document.createElement('div');
  stage.id = 'aura-bake-stage';
  stage.style.cssText = `position:fixed;left:0;top:0;z-index:2147483647;visibility:visible;background:transparent;width:${pxW}px;height:${pxH}px;`;
  stage.innerHTML = markup;
  document.documentElement.style.background = 'transparent';
  document.body.style.background = 'transparent';
  document.body.style.visibility = 'hidden';
  document.body.appendChild(stage);
  const moving = stage.getAnimations({ subtree: true }).length;
  return JSON.stringify({ pxW, pxH, missing: missing.length, moving });
}

const call = (fn, ...args) => `(${fn.toString()})(...${JSON.stringify(args)})`;

// ---- Out here ----

// The drawn part of a transparent PNG: its bounding box with a pixel to
// spare, and which sides of the picture the drawing ran into
async function trimmed(png) {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let x0 = info.width, y0 = info.height, x1 = -1, y1 = -1;
  for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) {
    if (data[(y * info.width + x) * 4 + 3] > 0) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  if (x1 < 0) return null;
  const hits = { l: x0 === 0, t: y0 === 0, r: x1 === info.width - 1, b: y1 === info.height - 1 };
  x0 = Math.max(0, x0 - 1); y0 = Math.max(0, y0 - 1); x1 = Math.min(info.width - 1, x1 + 1); y1 = Math.min(info.height - 1, y1 + 1);
  return { left: x0, top: y0, width: x1 - x0 + 1, height: y1 - y0 + 1, full: [info.width, info.height], hits };
}

const rect = ([x0, y0, x1, y1]) => [x0, y0, x1 - x0, y1 - y0];
const corners = ([x, y, w, h]) => [x, y, x + w, y + h];
const meet = (a, b) => { const p = corners(a), q = corners(b); return rect([Math.max(p[0], q[0]), Math.max(p[1], q[1]), Math.min(p[2], q[2]), Math.min(p[3], q[3])]); };
const grow = ([x, y, w, h], m) => [x - m[0], y - m[1], w + m[0] + m[2], h + m[1] + m[3]];
const r3 = v => Math.round(v * 1000) / 1000;

fs.mkdirSync(OUT, { recursive: true });
const port = 9900 + Math.floor(Math.random() * 80);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'aura-bake-'));
const chrome = spawn(process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
const done = new Set();
const MANIFEST_FILE = path.join('src', 'components', 'scenes', 'bakedImages.json');
const manifest = fs.existsSync(MANIFEST_FILE) ? JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf8')) : {};
const save = () => fs.writeFileSync(MANIFEST_FILE, `${JSON.stringify(manifest, null, 1)}\n`);

try {
  let t; for (let i = 0; i < 150 && !t; i++) { await sleep(200); try { t = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(x => x.type === 'page'); } catch { /* starting */ } }
  if (!t) throw new Error('Chrome did not start');
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise(r => ws.addEventListener('open', r, { once: true }));
  let n = 0; const pend = new Map();
  ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
  const send = (method, params = {}) => new Promise(r => { const id = ++n; pend.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
  const evaluate = async expression => {
    const res = (await send('Runtime.evaluate', { expression, returnByValue: true })).result;
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
    return res.result.value;
  };
  const open = async (screen, wait = 3500, page = '/') => {
    await send('Emulation.setDeviceMetricsOverride', screen);
    await send('Page.navigate', { url: `${BASE}${page}?bake=1` }); await sleep(wait);
  };
  // Draw `region` of a drawing at `density`, trim it and save it as `file`
  const bake = async (name, region, density, file) => {
    await open(DESK, 2500);
    const info = JSON.parse(await evaluate(call(stagePage, name, region, density)) ?? 'null');
    if (!info) return null;
    if (info.moving) console.log(`  warning: ${name} has ${info.moving} animations inside; a Baked drawing must be still`);
    await send('Emulation.setDeviceMetricsOverride', { width: info.pxW, height: info.pxH, deviceScaleFactor: 1, mobile: false });
    await sleep(600);
    const shot = await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: info.pxW, height: info.pxH, scale: 1 }, captureBeyondViewport: true });
    const png = Buffer.from(shot.result.data, 'base64');
    const cut = await trimmed(png);
    if (!cut) return { empty: true };
    await sharp(png).extract({ left: cut.left, top: cut.top, width: cut.width, height: cut.height })
      .webp({ quality: QUALITY, alphaQuality: 90, effort: 6 }).toFile(file);
    const ux = region[2] / cut.full[0], uy = region[3] / cut.full[1];
    return { cut, info, region: [r3(region[0] + cut.left * ux), r3(region[1] + cut.top * uy), r3(cut.width * ux), r3(cut.height * uy)], px: [cut.width, cut.height] };
  };

  await send('Page.enable');
  await send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
  for (const theme of THEMES) {
    await send('Emulation.setDeviceMetricsOverride', DESK);
    await send('Page.navigate', { url: `${BASE}/favicon.ico` }); await sleep(300);
    const storage = { 'aura.tour.v2.audit-me': 'done', 'aura-audit-signed-out': '0', 'aura-theme-id': theme, 'aura-theme-base': ['day', 'light', 'snowy-peaks', 'sky-isles', 'golden-dunes'].includes(theme) ? 'light' : 'dark' };
    await evaluate(`localStorage.clear(); Object.entries(${JSON.stringify(storage)}).forEach(([k, v]) => localStorage.setItem(k, v)); true`);
    await open(DESK, 4000);
    const marks = JSON.parse(await evaluate(`JSON.stringify([...document.querySelectorAll('[data-bake]')].map(e => ({ name: e.dataset.bake, px: Number(e.dataset.bakePx), spills: e.dataset.bakeSpills === '1', soft: e.dataset.bakeSoft === '1', margin: Number(e.dataset.bakeMargin) || 0, viewBox: e.getAttribute('viewBox').split(/[\\s,]+/).map(Number) })))`));
    const all = [...new Map(marks.map(m => [m.name, m])).values()];
    // drawings already baked from an earlier theme also load with this one
    for (const m of all) if (done.has(m.name) && !manifest[m.name].themes.includes(theme)) manifest[m.name].themes.push(theme);
    const todo = all.filter(m => !done.has(m.name) && (!ONLY.length || ONLY.includes(m.name)));
    if (!todo.length) { save(); continue; }
    const names = todo.map(m => m.name);
    const desk = JSON.parse(await evaluate(call(measurePage, names)));
    // where each one shows on tall screens, and how sharp it needs to be
    // (in the app, and on the signed-out pages, which rotate through every
    // scene and draw some bigger: measured on sign-in, short enough that the
    // landscape is on screen, where the landing page has it far below)
    const tall = {};
    const views = [[storage, '/'], [{ ...storage, 'aura-audit-signed-out': '1', 'aura-scenery-paused': theme }, '/signin']];
    for (const [[view, page], screen] of views.flatMap(v => TALL_SCREENS.map(sc => [v, sc]))) {
      await evaluate(`localStorage.clear(); Object.entries(${JSON.stringify(view)}).forEach(([k, v]) => localStorage.setItem(k, v)); true`);
      await open(screen, 3500, page);
      const got = JSON.parse(await evaluate(call(measurePage, names)));
      for (const [name, g] of Object.entries(got)) {
        if (!g.vis) continue;
        const prev = tall[name];
        tall[name] = prev ? { vis: [Math.min(prev.vis[0], g.vis[0]), Math.min(prev.vis[1], g.vis[1]), Math.max(prev.vis[2], g.vis[2]), Math.max(prev.vis[3], g.vis[3])], density: [Math.max(prev.density[0], g.density[0]), Math.max(prev.density[1], g.density[1])] } : g;
      }
    }
    await evaluate(`localStorage.clear(); Object.entries(${JSON.stringify(storage)}).forEach(([k, v]) => localStorage.setItem(k, v)); true`);

    for (const m of todo) {
      const { name, spills } = m;
      // what the svg shows, plus `margin` for a drawing that drifts within it
      const viewBox = grow(m.viewBox, [m.margin, m.margin, m.margin, m.margin]);
      const bb = desk[name]?.bbox;
      if (!bb) { console.log(name, 'not found'); continue; }
      const density = m.px / m.viewBox[2];
      // The whole drawing: its box plus room for strokes and filters (widened
      // and drawn again if it still runs into the edge), kept to the viewBox
      // when the svg clips there
      let pad = [0, 1, 2, 3].map(() => Math.max(0.12 * Math.max(bb[2], bb[3]), 24));
      let wide;
      for (let tries = 0; tries < 4; tries++) {
        const want = grow(bb, pad);
        const region = spills ? want : meet(want, viewBox);
        if (region[2] <= 0 || region[3] <= 0) break;
        wide = await bake(name, region, [density, density], path.join(OUT, `${name}.webp`));
        if (!wide || wide.empty) break;
        // a side only counts when our margin cut it off, not the viewBox
        const rg = corners(region), wa = corners(want);
        const cut = [wide.cut.hits.l && rg[0] === wa[0], wide.cut.hits.t && rg[1] === wa[1], wide.cut.hits.r && rg[2] === wa[2], wide.cut.hits.b && rg[3] === wa[3]];
        if (!cut.some(Boolean)) break;
        if (tries === 3) { console.log(`  warning: ${name} still reaches the edge of its bake`); break; }
        pad = pad.map((p, i) => (cut[i] ? p * 3 : p));
      }
      if (!wide || wide.empty) { console.log(name, 'drew nothing'); continue; }
      // keep the themes an earlier run found it in (a run may visit only some)
      const entry = { region: wide.region, px: wide.px, themes: [...new Set([...(manifest[name]?.themes ?? []), theme])] };
      let note = '';
      // The tall screens' part, sharper, when that's worth a second image
      const tallFile = path.join(OUT, `${name}.tall.webp`);
      const tl = tall[name];
      if (tl && !m.soft) {
        const v = grow(rect(tl.vis), [m.margin, m.margin, m.margin, m.margin]);
        // a little room for what the sampled frames fell between
        const region = meet(grow(v, [0, 1, 2, 3].map(i => 0.03 * v[2 + (i % 2)])), wide.region);
        // stretched drawings (preserveAspectRatio none) need different
        // densities across and down; the rest have the same both ways
        let d = tl.density;
        const pixels = region[2] * region[3] * d[0] * d[1];
        if (pixels > TALL_MAX_PIXELS) d = d.map(v => v * Math.sqrt(TALL_MAX_PIXELS / pixels));
        if (region[2] > 0 && region[3] > 0 && Math.max(...d) > density * 1.25) {
          const got = await bake(name, region, d, tallFile);
          if (got && !got.empty) {
            entry.tall = { region: got.region, px: got.px };
            note = `, tall ${got.px[0]}x${got.px[1]} ${Math.round(fs.statSync(tallFile).size / 1024)} KB (x${(Math.max(...d) / density).toFixed(1)})`;
          }
        }
      }
      if (!entry.tall && fs.existsSync(tallFile)) fs.rmSync(tallFile);
      manifest[name] = entry;
      save();
      done.add(name);
      console.log(`${name}: ${wide.px[0]}x${wide.px[1]} ${Math.round(fs.statSync(path.join(OUT, `${name}.webp`)).size / 1024)} KB${note}${wide.info.missing ? `, ${wide.info.missing} shared defs copied in` : ''} (from ${theme})`);
    }
  }
  ws.close();
} finally {
  chrome.kill();
  await sleep(1000);
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
