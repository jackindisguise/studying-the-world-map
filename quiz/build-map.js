// Writes quiz/map.js: the SVG outline of every country, from the Natural Earth 10m shapes on a north-up Mercator world map, as on the deck's cards.
// Antarctica is left out; other places that are not one of the deck's 197 countries are drawn but never asked. The result is
// committed, so the quiz opens straight from quiz/index.html with no server.
// Usage: npm run quiz:map
import fs from 'node:fs';
import { geoArea, geoMercator, geoPath } from 'd3-geo';
import { topology } from 'topojson-server';
import { feature } from 'topojson-client';
import { COUNTRIES } from '../scripts/geo.js';

const WIDTH = 2000; // map units across the whole world
const TOLERANCE = 0.025; // degrees: how far a simplified outline may stray from the original
const NEAR = 25; // map units: parts of a country this close to its main land are framed with it
const SMALL = 12; // square map units: a country with less land than this also gets a dot

const LANDMARK = 300; // square map units: a piece of land this big helps the player see where they are
// Frame this [west, south, east, north] box instead of the largest part: Kiribati's largest island is far from its capital.
const FOCUS = { Kiribati: [172.5, -0.9, 173.6, 3.4] };
// The region each country is asked under: the same as its sub-deck.
const records = JSON.parse(fs.readFileSync(new URL('../data/records.json', import.meta.url), 'utf8'));
const continents = new Map(records.map((r) => [r.Name, r.Region]));
// What the camera shows for a whole region, as [west, south, east, north].
const VIEWS = {
  Africa: [-26, -36, 60, 38],
  Asia: [26, -11, 148, 56],
  Europe: [-25, 34, 60, 71],
  'North America': [-168, 13, -52, 72],
  'Central America': [-94, 6, -76, 19],
  Caribbean: [-86, 9, -58, 28],
  'South America': [-92, -56, -32, 13],
  Oceania: [112, -47, 190, 19],
};
const ne = JSON.parse(fs.readFileSync(new URL('../data/raw/natural-earth/ne_10m_admin_0_countries.json', import.meta.url), 'utf8'));
const wanted = new Map(COUNTRIES.map((c) => [c.iso === 'XKX' ? 'KOS' : c.iso, c.name]));
const used = new Set();
const places = ne.features
  .filter((f) => f.properties.ADM0_A3 !== 'ATA')
  .map((f) => {
    const p = f.properties;
    const code = [p.ISO_A3_EH, p.ADM0_A3, p.ISO_A3].find((k) => wanted.has(k) && !used.has(k));
    if (code) used.add(code);
    return { type: 'Feature', properties: { name: code ? wanted.get(code) : p.NAME, quiz: Boolean(code) }, geometry: f.geometry };
  });
const missing = [...wanted].filter(([code]) => !used.has(code));
if (missing.length) throw new Error(`No shape for ${missing.map(([, name]) => name).join(', ')}`);

// Douglas-Peucker, in degrees. It runs on the shared arcs, so neighbouring countries keep exactly the same border.
const simplify = (points) => {
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [a, z] = stack.pop();
    const [ax, ay] = points[a];
    const dx = points[z][0] - ax, dy = points[z][1] - ay;
    let far = 0, at = 0;
    for (let i = a + 1; i < z; i++) {
      const px = points[i][0] - ax, py = points[i][1] - ay;
      const t = dx || dy ? Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy))) : 0;
      const d = Math.hypot(px - t * dx, py - t * dy);
      if (d > far) { far = d; at = i; }
    }
    if (far > TOLERANCE) { keep[at] = 1; stack.push([a, at], [at, z]); }
  }
  const out = points.filter((_, i) => keep[i]);
  return out.length < 5 ? points : out; // a tiny island keeps its shape rather than collapsing
};

const topo = topology({ places: { type: 'FeatureCollection', features: places } });
topo.arcs = topo.arcs.map(simplify);

// d3 reads a ring wound the wrong way as everything outside it, so such a polygon is turned round.
const polygons = (g) => (g.type === 'MultiPolygon' ? g.coordinates : [g.coordinates]).map((rings) => (
  geoArea({ type: 'Polygon', coordinates: rings }) > 2 * Math.PI ? rings.map((ring) => [...ring].reverse()) : rings
));

// Rotated so the seam falls in the Bering Strait, which keeps Russia and Fiji in one piece.
const projection = geoMercator().rotate([-11, 0]).fitWidth(WIDTH, { type: 'Sphere' });
const path = geoPath(projection).digits(2);

// The pieces of a drawn outline, largest first, each with its corners, box and area. A part cut by the edge of the map is
// already two pieces, one at each side.
const pieces = (d) => d.split('M').filter(Boolean).map((ring) => {
  const points = ring.replace('Z', '').split('L').map((p) => p.split(',').map(Number));
  const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
  const area = Math.abs(points.reduce((sum, [x, y], i) => {
    const [nx, ny] = points[(i + 1) % points.length];
    return sum + x * ny - nx * y;
  }, 0)) / 2;
  return { points, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], area };
}).sort((a, z) => z.area - a.area);

// The box around a country's largest part and everything near it: what the camera frames.
const mainBox = (d) => {
  const boxes = pieces(d).map((p) => p.box);
  const box = boxes.shift();
  const gap = ([x0, y0, x1, y1]) => Math.hypot(Math.max(0, x0 - box[2], box[0] - x1), Math.max(0, y0 - box[3], box[1] - y1));
  for (let i = boxes.findIndex((b) => gap(b) <= NEAR); i >= 0; i = boxes.findIndex((b) => gap(b) <= NEAR)) {
    const [x0, y0, x1, y1] = boxes.splice(i, 1)[0];
    box.splice(0, 4, Math.min(box[0], x0), Math.min(box[1], y0), Math.max(box[2], x1), Math.max(box[3], y1));
  }
  return box;
};

const round = (v) => Math.round(v * 100) / 100;
const bounds = [Infinity, Infinity, -Infinity, -Infinity]; // around everything: left, top, right, bottom
const drawn = feature(topo, topo.objects.places).features.map((f) => {
  const parts = polygons(f.geometry);
  const geometry = { type: 'MultiPolygon', coordinates: parts };
  const [[x0, y0], [x1, y1]] = path.bounds(geometry);
  [x0, y0].forEach((v, i) => { bounds[i] = Math.min(bounds[i], Math.floor(v)); });
  [x1, y1].forEach((v, i) => { bounds[i + 2] = Math.max(bounds[i + 2], Math.ceil(v)); });
  const { name, quiz } = f.properties;
  const d = path(geometry);
  const focus = FOCUS[name];
  const [left, top, right, bottom] = focus
    ? [projection([focus[0], focus[3]]), projection([focus[2], focus[1]])].flat()
    : mainBox(d);
  const center = [round((left + right) / 2), round((top + bottom) / 2)];
  const shape = { name, quiz, d, center, size: [round(right - left), round(bottom - top)] };
  if (quiz) {
    shape.continent = continents.get(name);
    if (!VIEWS[shape.continent]) throw new Error(`No continent for ${name}`);
  }
  // A tiny country gets a dot, on its largest piece (or in the middle of the box it is framed by).
  if (quiz && path.area(geometry) < SMALL) {
    const [x0b, y0b, x1b, y1b] = pieces(d)[0].box;
    shape.dot = focus ? center : [round((x0b + x1b) / 2), round((y0b + y1b) / 2)];
  }
  return shape;
});

// How far each country is from the nearest sizeable land that is not its own, so that an island is never shown in empty sea.
const landmarks = drawn.flatMap((shape) => pieces(shape.d).filter((p) => p.area >= LANDMARK).map((p) => ({ name: shape.name, points: p.points })));
const shapes = drawn.map((shape) => {
  if (!shape.quiz) return shape;
  const [cx, cy] = shape.center;
  let reach = Infinity;
  for (const land of landmarks) {
    if (land.name === shape.name) continue;
    for (const [x, y] of land.points) reach = Math.min(reach, Math.hypot(x - cx, y - cy));
  }
  return { ...shape, reach: Math.round(reach) };
});

const views = Object.fromEntries(Object.entries(VIEWS).map(([name, [west, south, east, north]]) => (
  [name, [projection([west, north]), projection([east, south])].flat().map(round)]
)));

fs.writeFileSync(new URL('map.js', import.meta.url), `// Generated by build-map.js.\nwindow.BOUNDS = ${JSON.stringify(bounds)};\nwindow.VIEWS = ${JSON.stringify(views)};\nwindow.SHAPES = ${JSON.stringify(shapes)};\n`);
const asked = shapes.filter((s) => s.quiz);
console.log('wrote quiz/map.js:', shapes.length, 'shapes,', asked.length, 'asked, bounds', bounds.join(' '));
console.log('widest reach:', [...asked].sort((a, z) => z.reach - a.reach).slice(0, 8).map((s) => `${s.name} ${s.reach}`).join(', '));
console.log('with a dot:', asked.filter((s) => s.dot).map((s) => s.name).join(', '));
