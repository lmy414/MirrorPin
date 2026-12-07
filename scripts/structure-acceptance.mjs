import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { performance } from 'node:perf_hooks';
import sharp from 'sharp';

const { values } = parseArgs({ options: {
  source: { type: 'string' }, v041: { type: 'string' }, v050: { type: 'string' },
  out: { type: 'string', default: 'output/core-0.6.0-acceptance' },
} });
const require = createRequire(import.meta.url);
const digest = value => createHash('sha256').update(value).digest('hex');
const round = n => Math.round(n * 1e4) / 1e4;
const archiveDir = path.join(values.out, 'baselines');
await mkdir(archiveDir, { recursive: true });
const versions = [
  ['0.4.1', values.v041 ?? path.join(archiveDir, '0.4.1.cjs'), 'af399671aa4772cd6755c468f2d4afe7d51332516ce8803db7a30d1344383011'],
  ['0.5.0', values.v050 ?? path.join(archiveDir, '0.5.0.cjs'), '084ebbc1f7876a64aa270acf7381f64d94563f0b0aabff2e9eed1ba71a221335'],
  ['0.6.0', 'dist/browser.cjs'],
];
const engines = [];
for (const [version, file, expectedHash] of versions) {
  const bytes = await readFile(file), sha256 = digest(bytes);
  if (expectedHash) {
    assert.equal(sha256, expectedHash, version + ' archive');
    const archiveFile = path.join(archiveDir, version + '.cjs');
    if (path.resolve(archiveFile) !== path.resolve(file)) await writeFile(archiveFile, bytes);
  }
  const core = require(path.resolve(file));
  assert.equal(core.ALGORITHM_VERSION, version);
  engines.push({ core, version, sha256 });
}
async function decode(file) {
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8ClampedArray(data), width: info.width, height: info.height };
}
function cleanAttachment(attachment) {
  assert.deepEqual([attachment.width, attachment.height], [300, 300]);
  const mecha = { width: 288, height: 288, data: new Uint8ClampedArray(288 ** 2 * 4) };
  let handles = 0;
  for (let y = 0; y < 288; y++) for (let x = 0; x < 288; x++) {
    const p = (y * 288 + x) * 4, q = ((y + 6) * 300 + x + 6) * 4;
    mecha.data.set(attachment.data.subarray(q, q + 4), p);
    if ((x < 5 || x >= 283) && (y < 5 || y >= 283) &&
        mecha.data[p] === 232 && mecha.data[p + 1] === 93 && mecha.data[p + 2] === 76) {
      mecha.data.fill(255, p, p + 4); handles++;
    }
  }
  assert.equal(handles, 64);
  return mecha;
}
const sourcePath = path.join(values.out, 'mecha-source.png');
const mecha = values.source ? cleanAttachment(await decode(values.source)) : await decode(sourcePath);
assert.equal(digest(mecha.data), '45a5b197271f7bf699e0cfacfede9932e5fd52c127fb2e431d5913ba19a85c3d');
const rgba = im => sharp(Buffer.from(im.data), { raw: { width: im.width, height: im.height, channels: 4 } });
if (values.source) await rgba(mecha).png().toFile(sourcePath);
const q13 = await decode('docs/assets/q13-source.png');
const regions = {
  hair: [91, 98, 158, 142], face: [96, 140, 162, 185], cheek: [126, 164, 144, 177],
  clothing: [93, 214, 184, 283], leftEar: [60, 10, 97, 104], rightEar: [163, 7, 250, 125],
};
// Centerline and eye rectangles in the cleaned 288 px source.
const highlight = [[100, 110], [106, 115], [114, 119], [122, 117], [131, 114], [137, 110], [145, 104]];
const eyes = { left: [111, 159, 116, 164], right: [143, 152, 149, 157] };
const luma = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
function reference(image, n) {
  const out = new Float64Array(n * n), dx = image.width / n, dy = image.height / n;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    for (let j = Math.floor(y * dy); j < Math.min(image.height, (y + 1) * dy); j++) {
      const h = Math.min(j + 1, (y + 1) * dy) - Math.max(j, y * dy);
      for (let i = Math.floor(x * dx); i < Math.min(image.width, (x + 1) * dx); i++) {
        const w = Math.min(i + 1, (x + 1) * dx) - Math.max(i, x * dx);
        const k = (j * image.width + i) * 4, a = image.data[k + 3] / 255;
        out[y * n + x] += w * h * (a * luma(...image.data.subarray(k, k + 3)) + (1 - a) * 255) / (dx * dy);
      }
    }
  }
  return out;
}
// All ROIs and source measurements are fixed across engines. Sample the
// local source distribution independently of segmentation and its labels.
const eyeLandmarks = {
  // Centers of the visible six-pixel iris rims at [111,159] and [143,152].
  mecha: { left: [114, 162], right: [146, 155], halfWidth: 7, halfHeight: 5 },
  q13: { left: [420, 609], right: [555, 567], halfWidth: 33, halfHeight: 29 },
};
function edgeSamples(source, n) {
  const out = new Map(), dx = source.width / n, dy = source.height / n;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const values = [];
    for (let j = -3; j <= 3; j++) for (let i = -3; i <= 3; i++) {
      const u = Math.max(0, Math.min(source.width - 1, Math.floor((x + 0.5 + i / 4) * dx)));
      const v = Math.max(0, Math.min(source.height - 1, Math.floor((y + 0.5 + j / 4) * dy)));
      const k = (v * source.width + u) * 4;
      if (source.data[k + 3] >= 240) values.push(luma(source.data[k], source.data[k + 1], source.data[k + 2]));
    }
    if (values.length !== 49) continue;
    values.sort((u, v) => u - v);
    if (values[43] - values[5] >= 84) out.set(y * n + x, values);
  }
  return out;
}
function metrics(grid, ref, subject, source, edgeRef, core) {
  const n = grid.cols, cells = grid.cells.flat(), count = cells.length;
  const data = new Uint8ClampedArray(count * 4);
  const rgb = cells.map((c, p) => {
    const color = c.external ? [255, 255, 255] : [0, 2, 4].map(i => parseInt(c.hex.slice(i, i + 2), 16));
    data.set([...color, c.external ? 0 : 255], p * 4);
    return luma(...color);
  });
  const neighbors = p => [p % n > 0 ? p - 1 : -1, p % n < n - 1 ? p + 1 : -1, p - n, p + n].filter(q => q >= 0 && q < count);
  const size = new Uint32Array(count), owner = new Int32Array(count).fill(-1);
  for (let p = 0; p < count; p++) {
    if (cells[p].external || owner[p] >= 0) continue;
    const queue = [p]; owner[p] = p;
    for (let i = 0; i < queue.length; i++) for (const q of neighbors(queue[i])) {
      if (owner[q] < 0 && !cells[q].external && cells[q].code === cells[p].code) { owner[q] = p; queue.push(q); }
    }
    for (const q of queue) size[q] = queue.length;
  }
  function area(box) {
    const valid = [], colors = new Map(), groups = new Map();
    let single = 0, small = 0, transitions = 0, edges = 0;
    for (let p = 0; p < count; p++) {
      const x = (p % n + 0.5) * 288 / n, y = (Math.floor(p / n) + 0.5) * 288 / n;
      if (!size[p] || (box && (x < box[0] || x >= box[2] || y < box[1] || y >= box[3]))) continue;
      valid.push(p);
      single += Number(size[p] === 1); small += Number(size[p] <= 2);
      colors.set(cells[p].code, (colors.get(cells[p].code) ?? 0) + 1);
      groups.set(owner[p], (groups.get(owner[p]) ?? 0) + 1);
    }
    const inside = new Set(valid);
    for (const p of valid) for (const q of neighbors(p)) if (q > p && inside.has(q)) {
      edges++; transitions += Number(cells[p].code !== cells[q].code);
    }
    const avg = values => valid.reduce((s, p) => s + values[p], 0) / valid.length;
    const a = avg(ref), b = avg(rgb);
    let ab = 0, aa = 0, bb = 0, error = 0;
    for (const p of valid) { ab += (ref[p] - a) * (rgb[p] - b); aa += (ref[p] - a) ** 2; bb += (rgb[p] - b) ** 2; error += Math.abs(ref[p] - rgb[p]); }
    const tones = [...colors].sort((a, b) => b[1] - a[1]);
    const layered = new Set([...groups].filter(([,v]) => v >= Math.max(3, 0.035 * valid.length)).map(([id]) => cells[id].code));
    return { cells: valid.length, singletonCells: single, singletonCellShare: round(single / valid.length),
      smallComponents: [...groups.keys()].filter(id => size[id] <= 2).length, smallCellShare: round(small / valid.length),
      transitionRate: round(transitions / Math.max(1, edges)), lumaCorrelation: aa * bb > 0 ? round(ab / Math.sqrt(aa * bb)) : null,
      lumaMAE: round(error / valid.length), dominantCode: tones[0]?.[0], dominantShare: round((tones[0]?.[1] ?? 0) / valid.length),
      coherentLayers: layered.size, layerCodes: [...layered] };
  }
  const edgeMap = values => values.map((v, p) => neighbors(p).some(q => Math.abs(v - values[q]) >= 28));
  const refEdge = edgeMap(Array.from(ref)), outEdge = edgeMap(rgb);
  const hit = outEdge.map((v, p) => v || neighbors(p).some(q => outEdge[q]));
  let pairs = 0, matched = 0;
  for (let p = 0; p < count; p++) if (refEdge[p]) for (const q of neighbors(p)) if (q > p && refEdge[q]) {
    pairs++; if (hit[p] && hit[q]) matched++;
  }
  const info = { all: area(), edgeContinuity: round(matched / Math.max(1, pairs)), referenceEdgePairs: pairs };
  let transitionGrayCells = 0;
  for (const [p, values] of edgeRef) {
    const k = p * 4, color = data.subarray(k, k + 3), v = rgb[p];
    if (!cells[p].external && Math.max(...color) - Math.min(...color) <= 30 &&
        v > values[5] + 22 && v < values[43] - 22 &&
        values.filter(t => Math.abs(t - v) <= 15).length < 10) transitionGrayCells++;
  }
  info.transitionGrayCells = transitionGrayCells;
  info.referenceStepCells = edgeRef.size;
  const swatches = new Map(cells.filter(c => !c.external).map(c => [c.code, c.hex]));
  const labs = [...swatches.values()].map(hex => core.srgbToLab(core.hexToRgb(hex)));
  info.nearColorPairs = labs.reduce((n, lab, i) => n + labs.slice(i + 1).filter(b => core.ciede2000(lab, b) < 8).length, 0);
  const eye = eyeLandmarks[subject], step = source.width / n;
  const [lx, ly, rx, ry] = [...eye.left, ...eye.right].map(v => Math.floor(v / step));
  const ex = Math.max(1, Math.round(eye.halfWidth / step)), ey = Math.max(1, Math.round(eye.halfHeight / step));
  let exact = 0, shape = 0, samples = 0;
  for (let j = -ey; j <= ey; j++) for (let i = -ex; i <= ex; i++) {
    const a = (ly + j) * n + lx + i, b = (ry + j) * n + rx - i;
    exact += Number(cells[a].code === cells[b].code);
    shape += Number((rgb[a] >= 128) === (rgb[b] >= 128));
    samples++;
  }
  info.eyeMirror = { exactCodeShare: round(exact / samples), lightDarkShare: round(shape / samples), samples };
  if (subject === 'mecha') {
    for (const [name, box] of Object.entries(regions)) info[name] = area(box);
    const step = 288 / n;
    const points = [];
    for (let i = 1; i < highlight.length; i++) {
      const [ax, ay] = highlight[i - 1], [bx, by] = highlight[i];
      for (let x = ax; x < bx; x++) points.push([x, ay + (by - ay) * (x - ax) / (bx - ax)]);
    }
    const ribbons = new Set(), pointHits = new Map();
    for (let p = 0; p < count; p++) {
      const x = (p % n + 0.5) * step, y = (Math.floor(p / n) + 0.5) * step;
      if (rgb[p] < 79 || rgb[p] > 160) continue;
      const hits = points.map(([px, py], i) => Math.hypot(x - px, y - py) <= step * 0.95 ? i : -1).filter(i => i >= 0);
      if (hits.length) { ribbons.add(p); pointHits.set(p, hits); }
    }
    let longest = 0;
    while (ribbons.size) {
      const queue = [ribbons.values().next().value], covered = new Set();
      ribbons.delete(queue[0]);
      for (let i = 0; i < queue.length; i++) {
        const p = queue[i], px = p % n, py = Math.floor(p / n);
        for (const t of pointHits.get(p)) covered.add(t);
        for (let y = Math.max(0, py - 1); y <= Math.min(n - 1, py + 1); y++)
          for (let x = Math.max(0, px - 1); x <= Math.min(n - 1, px + 1); x++) if (ribbons.delete(y * n + x)) queue.push(y * n + x);
      }
      longest = Math.max(longest, covered.size);
    }
    info.connectedHighlightCoverage = round(longest / points.length);
    info.eyes = {};
    for (const [name, [xl, yt, xr, yb]] of Object.entries(eyes)) {
      let sum = 0, mass = 0, brightest = 0;
      for (let y = Math.floor(yt / step); y < yb / step; y++) for (let x = Math.floor(xl / step); x < xr / step; x++) {
        const w = (Math.min(xr, (x + 1) * step) - Math.max(xl, x * step)) * (Math.min(yb, (y + 1) * step) - Math.max(yt, y * step));
        sum += w * rgb[y * n + x]; mass += w; brightest = Math.max(brightest, rgb[y * n + x]);
      }
      info.eyes[name] = { ringMeanLuma: round(sum / mass), ringPeakLuma: round(brightest) };
    }
    let background = 0, dirty = 0;
    for (let p = 0; p < count; p++) {
      const x = (p % n + 0.5) * 288 / n, y = (Math.floor(p / n) + 0.5) * 288 / n;
      if ((x < 47 || x > 260) && y > 9 && y < 280 && ref[p] >= 253.99) {
        background++; if (cells[p].hex !== 'FFFFFF') dirty++;
      }
    }
    info.whiteBackground = { cells: background, nonwhite: dirty };
  }
  return { info, image: { width: n, height: n, data } };
}

async function plate(subject, n, palette, source, versions) {
  const width = 1528, tile = 360;
  const parts = [], texts = [];
  function text(x, y, value, size, weight = 400) {
    texts.push('<text x="' + x + '" y="' + y + '" font-size="' + size + '" font-weight="' + weight + '">' + value + '</text>');
  }
  text(20, 32, (subject === 'mecha' ? '黑发机甲立绘' : '蓝发 Q13 贴纸') + '　' + n + ' × ' + n + '　MARD ' + palette.slice(4), 24, 700);
  const crops = subject === 'mecha' ? [
    ['头部与发顶', [72, 92, 195, 189]], ['双眼与眼睑', [98, 145, 159, 172]],
    ['机甲耳与细线', [56, 4, 254, 123]],
  ] : [
    ['头部与发顶', [285, 252, 763, 730]], ['双眼与眼睑', [359, 522, 621, 654]],
    ['发饰与轮廓', [510, 345, 866, 508]],
  ];
  let top = 444;
  const rows = crops.map(([label, rect]) => {
    text(20, top + 21, label, 17);
    const h = Math.round(tile * (rect[3] - rect[1]) / (rect[2] - rect[0]));
    const y = top + 30; top = y + h + 8;
    return { rect, h, y };
  });
  const height = top + 3;
  for (const [column, item] of [{ image: source }, ...versions].entries()) {
    const x = 20 + column * 376, filter = column ? sharp.kernel.nearest : sharp.kernel.lanczos3;
    text(x, 66, column ? item.version + '　' + item.colors + ' 色' : '原图', 21, column === 3 ? 700 : 400);
    parts.push({ input: await rgba(item.image).flatten({ background: '#ffffff' }).resize(tile, tile, { kernel: filter }).png().toBuffer(), left: x, top: 77 });
    const atSource = await rgba(item.image).flatten({ background: '#ffffff' }).resize(source.width, source.height, { kernel: sharp.kernel.nearest }).png().toBuffer();
    for (const { rect, h, y } of rows) {
      parts.push({ input: await sharp(atSource).extract({ left: rect[0], top: rect[1], width: rect[2] - rect[0], height: rect[3] - rect[1] })
        .resize(tile, h, { kernel: filter }).png().toBuffer(), left: x, top: y });
    }
  }
  const svg = '<svg width="' + width + '" height="' + height + '"><g font-family="Microsoft YaHei, sans-serif" fill="#202b36">' + texts.join('') + '</g></svg>';
  parts.push({ input: Buffer.from(svg), left: 0, top: 0 });
  await sharp({ create: { width, height, channels: 3, background: '#f1f3f5' } }).composite(parts).png().toFile(path.join(values.out, subject + '-' + n + '-' + palette + '.png'));
}

const report = {
  engines: engines.map(({ version, sha256 }) => ({ version, sha256 })),
  sourcePreparation: 'Crop 6 px per side from the 300 px attachment. Replace the 64 attachment-red pixels inside the four 5 px corner squares with white. Q13 uses the original RGBA.',
  params: { scene: 'illustration', composition: { mode: 'contain' }, quality: 'standard', removeBg: false },
  sourceRects: { ...regions, ...eyes }, highlightCenterline: highlight, eyeLandmarks,
  definitions: {
    transitionGrayCells: 'On an opaque 7x7 source stencil spanning 1.5 beads, P90-P10 >= 84. Output chroma range <= 30, luma lies >22 from both endpoints, and fewer than 10 of 49 observations support its tone within 15. Counts source-unsupported neutral transitions.',
    nearColorPairs: 'Unordered pairs of used output codes with CIEDE2000 < 8.',
    eyeMirror: 'Fixed source landmark windows snapped to bead centers. Compare opposing horizontal offsets with identical y offsets; report exact code and agreement above/below luma 128. Includes the asymmetric surrounding eyelids.',
    smallCellShare: 'Cells in four-connected equal-code components of size 1 or 2 / valid beads. Components are measured on the whole board before ROI clipping.',
    coherentLayers: 'Distinct codes each having one connected component covering at least max(3 cells, 3.5% of valid ROI beads) within the ROI.',
    reference: 'Unsharpened area-mean Rec.709 sRGB luma, alpha composited on white. Pearson correlation over valid cell centers. Constant fields return null.',
    connectedHighlightCoverage: 'Fraction of the annotated source highlight centerline within 0.95 beads of one eight-connected light band (sRGB luma 79..160). Samples at one source-pixel x intervals.',
    eyes: 'Mean luma weighted by source-rectangle/footprint overlap and the brightest overlapping cell. Neither is a recognition score.',
    edgeContinuity: 'Matched adjacent reference-edge pairs / all such pairs, using a 28/255 luma step and one cell of Manhattan tolerance. This measures recall, not recognition.',
    whiteBackground: 'Near-white (reference >=253.99) side background of the mecha artwork, checked against exact white MARD output.',
    nodeMs: 'One wall clock measurement of generateForBoard, excluding decode, file IO and rendering.',
  }, cases: [],
};
for (const [subject, source] of [['mecha', mecha], ['q13', q13]]) {
  for (const n of subject === 'mecha' ? [52, 78, 104] : [78]) for (const palette of ['mard221', 'mard291']) {
    const results = [], ref = reference(source, n), edgeRef = edgeSamples(source, n);
    for (const { core, version } of engines) {
      const at = performance.now();
      const { grid, diagnostics } = core.generateForBoard(source, { ...report.params, board: n + 'x' + n, palette });
      const nodeMs = round(performance.now() - at);
      const { info, image } = metrics(grid, ref, subject, source, edgeRef, core);
      results.push({ version, image, colors: grid.colorCount, gridSha256: digest(JSON.stringify(grid)), nodeMs, ...info, structure: diagnostics?.structure });
    }
    await plate(subject, n, palette, source, results);
    const [old, prior, current] = results;
    console.log(subject, n, palette, results.map(r =>
      [r.version, r.colors, r.all.singletonCells, r.all.smallCellShare, r.transitionGrayCells, r.eyeMirror.exactCodeShare].join('/')).join('  '));
    report.cases.push({ subject, size: n, palette, inputRGBASha256: digest(source.data), versions: results.map(({ image, ...r }) => r) });
    if (subject === 'q13') {
      assert.equal(current.gridSha256, prior.gridSha256);
      assert.equal(current.gridSha256, old.gridSha256);
    }
    else {
      assert(current.all.singletonCells < prior.all.singletonCells * 0.80);
      assert(current.all.smallCellShare < prior.all.smallCellShare * 0.84);
      assert(current.transitionGrayCells < prior.transitionGrayCells * 0.72);
      assert(current.colors < prior.colors && current.nearColorPairs <= prior.nearColorPairs);
      assert(current.connectedHighlightCoverage >= 0.98 && current.hair.coherentLayers >= 2);
      assert(current.edgeContinuity > 0.96 && current.all.lumaCorrelation > 0.90);
      assert.equal(current.cheek.singletonCells, 0);
      assert.equal(current.whiteBackground.nonwhite, 0);
      assert(current.eyes.left.ringPeakLuma > 150 && current.eyes.right.ringPeakLuma > 150);
      assert(current.eyeMirror.exactCodeShare > prior.eyeMirror.exactCodeShare);
      assert(current.eyeMirror.lightDarkShare >= prior.eyeMirror.lightDarkShare);
      const eyePair = current.structure?.motifs.find(m => ['left', 'right'].every(key => {
        const [x, y] = eyeLandmarks.mecha[key];
        return m.instances.some(a => Math.hypot(x - a.x, y - a.y) < 2);
      }));
      assert(eyePair, 'Both annotated eyes must participate in one verified source group');
    }
  }
}
// Exercise the bounded analysis path on a 1152 px source as well as the
// real 288 px attachment. These cases measure cost, not artwork quality.
const large = { width: mecha.width * 4, height: mecha.height * 4, data: new Uint8ClampedArray(mecha.data.length * 16) };
for (let y = 0; y < large.height; y++) for (let x = 0; x < large.width; x++) {
  const from = ((y >>> 2) * mecha.width + (x >>> 2)) * 4;
  large.data.set(mecha.data.subarray(from, from + 4), (y * large.width + x) * 4);
}
report.stress = [];
for (const [subject, input, size] of [['mecha-4x', large, 78], ['mecha-4x', large, 104],
  ['mecha', mecha, 116], ['mecha', mecha, 145]]) {
  const { core, version } = engines[2], palette = 'mard291';
  const start = performance.now();
  const { grid, diagnostics } = core.generateForBoard(input, { ...report.params, palette, board: size + 'x' + size });
  const nodeMs = round(performance.now() - start);
  report.stress.push({ subject, size, palette, inputRGBASha256: digest(input.data), versions: [
    { version, gridSha256: digest(JSON.stringify(grid)), nodeMs, structure: diagnostics.structure },
  ] });
}
await writeFile(path.join(values.out, 'metrics.json'), JSON.stringify(report, null, 2) + '\n');
