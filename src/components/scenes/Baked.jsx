import React, { useSyncExternalStore } from 'react';
import MANIFEST from './bakedImages.json';

// Scenery that never changes shape, drawn once into an image ("baked") and
// shown as that image.
//
// Why: the scenes' textures (noise warped by a displacement map, big blurs)
// are SVG filters, which Safari works out on the main processor at 3x pixel
// density whenever that part of the screen is drawn again. That competes
// with typing and taps on iPhones (2026-12-06). An image costs almost nothing.
//
// How: wrap the original <svg> in <Baked name="...">. The app shows
// /scenes/<name>.webp in the svg's place: same className and style (so its
// position, size, animation, opacity, masks and Night styling still apply),
// scaled and placed the way the svg's viewBox and preserveAspectRatio placed
// the drawing. The drawing stays here as the source: run
// `node scripts/bake-scenes.mjs` against an audit build after changing one.
// It opens the app with ?bake=1 (which shows the svgs again), draws each one
// whole, trims the empty edges and records the area the image covers in
// bakedImages.json (not baked.json: on Windows './Baked' would import that
// instead of this file).
//
// Portrait phones and tablets scale a scene to the screen's height, so they
// show a small part of it big: they get <name>.tall.webp, just the part they
// can show, at their density. `soft` drawings (blurred clouds, glows) look the
// same enlarged and skip it.
//
// `px` is how many pixels wide the viewBox's width is baked at for wide screens.
// Only for drawings with nothing animated inside them; animating the whole
// svg (by its className/style) is fine. A drawing that moved inside its svg
// (a path drifting in viewBox units) moves as `boxClass`/`boxStyle` instead:
// they go on a box exactly the viewBox's size, so a translateX of 1% is 1% of
// the viewBox's width, and `margin` (viewBox units) bakes that much past each
// side so nothing runs out at the edges. Moving images get their own GPU
// layer by themselves; still ones are drawn once, without one, which saves
// the phone's memory.

export const BAKING = process.env.REACT_APP_PHONE_AUDIT === '1'
  && typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('bake');

// Screens up to this shape use the tall images (scripts/bake-scenes.mjs
// measures the screens up to it)
const TALL = '(max-aspect-ratio: 4/5)';
const tallQuery = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(TALL) : null;
const isTall = () => !!tallQuery?.matches;
const onTallChange = cb => { tallQuery?.addEventListener?.('change', cb); return () => tallQuery?.removeEventListener?.('change', cb); };

// The image a drawing shows on this screen, and the area it covers
function pick(name, tall) {
  const m = MANIFEST[name];
  if (!m) return null;
  return tall && m.tall ? { src: `/scenes/${name}.tall.webp`, region: m.tall.region } : { src: `/scenes/${name}.webp`, region: m.region };
}

// Fetch and decode the images of the given themes, so a theme can wait for
// its scenery before it shows (see loadScene in AuthBackdrop)
const loaded = new Map();
export function preloadBaked(themeIds) {
  const tall = isTall();
  const srcs = Object.entries(MANIFEST).filter(([, m]) => m.themes?.some(t => themeIds.includes(t))).map(([name]) => pick(name, tall).src);
  return Promise.all(srcs.map(src => {
    if (!loaded.has(src)) {
      const img = new Image();
      img.decoding = 'async';
      img.src = src;
      loaded.set(src, (img.decode ? img.decode() : Promise.resolve()).catch(() => {}).then(() => img));
    }
    return loaded.get(src);
  }));
}

const ALIGN = { xMin: 0, xMid: 0.5, xMax: 1, YMin: 0, YMid: 0.5, YMax: 1 };
const pct = (v, total) => `${((v / total) * 100).toFixed(4)}%`;

export default function Baked({ name, px = 2048, soft = false, margin = 0, boxClass = '', boxStyle, children }) {
  const tall = useSyncExternalStore(onTallChange, isTall, () => false);
  const svg = React.Children.only(children);
  const { className = '', style, viewBox, preserveAspectRatio = 'xMidYMid meet' } = svg.props;
  const box = viewBox.split(/[\s,]+/).map(Number);
  const spills = /(^|\s)overflow-visible(\s|$)/.test(className);
  if (BAKING) return React.cloneElement(svg, { 'data-bake': name, 'data-bake-px': px, 'data-bake-spills': spills ? '1' : '0', 'data-bake-soft': soft ? '1' : '0', 'data-bake-margin': margin });
  const shown = pick(name, tall);
  if (!shown) return svg; // not baked yet

  const area = shown.region;
  // 'none' stretches the drawing to the element, like object-fit: fill
  const stretch = preserveAspectRatio === 'none';
  const [align, fit = 'meet'] = stretch ? ['xMinYMin', 'none'] : preserveAspectRatio.split(' ');
  const ax = ALIGN[align.slice(0, 4)] ?? 0.5;
  const ay = ALIGN[align.slice(4)] ?? 0.5;
  // the image goes inside the wrapper, so the wrapper must be positioned
  const positioned = /(^|\s)(absolute|fixed|relative|sticky)(\s|$)/.test(className);
  // Without a height of its own an svg takes its viewBox's shape; keep that
  const sized = style?.height || /(^|\s)(h-(?!auto(\s|$))|inset-0|inset-y-)/.test(className);
  const wrapStyle = { ...(sized ? null : { aspectRatio: `${box[2]} / ${box[3]}` }), ...style, overflow: spills ? 'visible' : 'hidden' };
  const wrapClass = `${positioned ? '' : 'relative '}${className}`;

  // Lay out the viewBox's box as the svg did (container units; the wrapper is
  // a size container), then place the image over it by percentages
  const ratio = box[2] / box[3];
  const most = fit === 'slice' ? 'max' : 'min';
  const w = stretch ? '100cqw' : `${most}(100cqw, 100cqh * ${ratio})`;
  const h = stretch ? '100cqh' : `${most}(100cqh, 100cqw / ${ratio})`;
  return (
    <div className={wrapClass} style={{ ...wrapStyle, containerType: 'size' }} aria-hidden="true">
      <div className={`absolute ${boxClass}`} style={{ ...boxStyle, width: w, height: h, left: `calc((100cqw - ${w}) * ${ax})`, top: `calc((100cqh - ${h}) * ${ay})` }}>
        <img src={shown.src} alt="" draggable={false} decoding="async" className="absolute max-w-none select-none pointer-events-none"
          style={{ left: pct(area[0] - box[0], box[2]), top: pct(area[1] - box[1], box[3]), width: pct(area[2], box[2]), height: pct(area[3], box[3]) }} />
      </div>
    </div>
  );
}
