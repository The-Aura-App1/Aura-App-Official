import { capPath } from './PoolTable';

// The stripe's white caps (2026-11-20, "hard to tell that they are stripes"):
// the drawn outline must cover exactly the part of each cap that faces the
// viewer, at every angle the ball can roll to.
const BAND = 0.72;

function polygon(d) {
  return [...d.matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g)].map(m => [Number(m[1]), Number(m[2])]);
}

function inside([x, y], poly) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

// a fixed sequence, so the test always checks the same angles
function* directions(count) {
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (let k = 0; k < count; k++) {
    const v = [rand(), rand(), rand()];
    const l = Math.hypot(...v);
    if (l > 0.05) yield v.map(x => x / l);
  }
  yield [0, 0, 1]; yield [0, 0, -1]; yield [1, 0, 0]; yield [0, 0.6, 0.8];
}

test('each cap outline matches the cap seen from the front', () => {
  let checked = 0, wrong = 0;
  for (const a of directions(200)) {
    const poly = polygon(capPath(a, 1));
    for (let gx = -0.95; gx <= 0.95; gx += 0.1) {
      for (let gy = -0.95; gy <= 0.95; gy += 0.1) {
        const z2 = 1 - gx * gx - gy * gy;
        if (z2 < 0.02) continue;
        const truth = gx * a[0] + gy * a[1] + Math.sqrt(z2) * a[2] > BAND;
        // points right on the cap's edge can fall either side of the polygon
        const nearEdge = Math.abs(gx * a[0] + gy * a[1] + Math.sqrt(z2) * a[2] - BAND) < 0.03;
        if (nearEdge) continue;
        checked++;
        if ((poly.length > 2 && inside([gx, gy], poly)) !== truth) wrong++;
      }
    }
  }
  expect(checked).toBeGreaterThan(10000);
  expect(wrong).toBe(0);
});

test('a cap round the back draws nothing, and one facing the viewer is a full circle', () => {
  expect(capPath([0, 0, -1], 1)).toBe('');
  const facing = polygon(capPath([0, 0, 1], 1));
  for (const [x, y] of facing) expect(Math.hypot(x, y)).toBeCloseTo(Math.sqrt(1 - BAND * BAND), 1);
});
