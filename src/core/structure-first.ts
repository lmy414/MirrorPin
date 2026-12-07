import { srgbToLab } from '../beadpattern/ciede2000';
import type { ForegroundMask } from './background';
import { compactExtrema, shadowTransfer } from './illustration-detail';
import { cleanMaterialEdges, clusterMaterialTones } from './material-tones';
import { alignSourceMotifs } from './pixel-motifs';
import { fitFineStrokes } from './fine-strokes';
import type { GridSamples } from './resample';
import type { RgbaImage, Swatch } from './types';

const linear = Float32Array.from({ length: 256 }, (_, i) => {
  const v = i / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
});

interface Plane {
  image: RgbaImage;
  mask: ForegroundMask;
}

// A reduced axis is an integer multiple of the target axis. Its subpixel
// areas then sum to exactly the original coverage in each output bead.
function analysisPlane(image: RgbaImage, grid: GridSamples, mask?: ForegroundMask): Plane {
  const factor = Math.max(1, Math.min(6, Math.floor(Math.sqrt(420_000 / grid.coverage.length))));
  const width = Math.min(image.width, grid.width * factor);
  const height = Math.min(image.height, grid.height * factor);
  if (width === image.width && height === image.height) {
    return { image, mask: mask ?? { width, height, coverage: Float32Array.from({ length: width * height }, (_, i) => image.data[i * 4 + 3]! / 255) } };
  }
  const data = new Uint8ClampedArray(width * height * 4);
  const coverage = new Float32Array(width * height);
  const dx = image.width / width, dy = image.height / height;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const p = y * width + x;
    let mass = 0, r = 0, g = 0, b = 0;
    for (let j = Math.floor(y * dy); j < Math.min(image.height, (y + 1) * dy); j++) {
      const h = Math.min(j + 1, (y + 1) * dy) - Math.max(j, y * dy);
      for (let i = Math.floor(x * dx); i < Math.min(image.width, (x + 1) * dx); i++) {
        const n = j * image.width + i, offset = n * 4;
        const a = h * (Math.min(i + 1, (x + 1) * dx) - Math.max(i, x * dx))
          * (mask?.coverage[n] ?? image.data[offset + 3]! / 255);
        mass += a;
        r += a * image.data[offset]!; g += a * image.data[offset + 1]!; b += a * image.data[offset + 2]!;
      }
    }
    if (!mass) continue;
    coverage[p] = mass / (dx * dy);
    data.set([r / mass, g / mass, b / mass, coverage[p]! * 255], p * 4);
  }
  return { image: { width, height, data }, mask: { width, height, coverage } };
}

/** Separate coherent shaded ridges from slow illumination. The small guide
 * averages sub-bead texture; the broad bilateral base stops at large steps.
 * The result guides boundaries in shadows and is pooled once per region. */
function shadowRelief(plane: Plane, dx: number, dy: number): Float32Array {
  const { width, height, data } = plane.image;
  const count = width * height;
  const light = new Float32Array(count);
  for (let p = 0; p < count; p++) light[p] = 0.2126 * data[p * 4]! + 0.7152 * data[p * 4 + 1]! + 0.0722 * data[p * 4 + 2]!;
  function filter(input: Float32Array, spread: number, radius: number, sigma: number) {
    const out = new Float32Array(input);
    const offsets: [number, number, number][] = [];
    for (let y = -radius; y <= radius; y++) for (let x = -radius; x <= radius; x++) {
      offsets.push([Math.round(x * dx * spread), Math.round(y * dy * spread), Math.exp(-(x * x + y * y) / (radius * radius))]);
    }
    const range = Float32Array.from({ length: 256 }, (_, d) => Math.exp(-d * d / (2 * sigma * sigma)));
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const p = y * width + x, center = input[p]!;
      if (!plane.mask.coverage[p] || light[p]! > 160) continue;
      let mass = 0, sum = 0;
      for (const [ox, oy, weight] of offsets) {
        const i = x + ox, j = y + oy;
        if (i < 0 || i >= width || j < 0 || j >= height) continue;
        const q = j * width + i, value = input[q]!;
        const w = plane.mask.coverage[q]! * weight * range[Math.round(Math.abs(value - center))]!;
        mass += w; sum += w * value;
      }
      if (mass) out[p] = sum / mass;
    }
    return out;
  }
  const guide = filter(light, 0.26, 2, 15);
  const base = filter(guide, 1.05, 2, 24);
  for (let p = 0; p < count; p++) {
    const r = data[p * 4]!, g = data[p * 4 + 1]!, b = data[p * 4 + 2]!;
    const neutral = Math.max(0, 1 - (Math.max(r, g, b) - Math.min(r, g, b)) / 50);
    guide[p] = (guide[p]! - base[p]!) * neutral;
  }
  return guide;
}

/** Four-connected source graph, processed in order of increasing Lab edge
 * contrast. Size and internal contrast determine when a boundary survives. */
function segment({ image, mask }: Plane, beadArea: number, relief: Float32Array) {
  const { width, height, data } = image;
  const n = width * height;
  const lab = new Float32Array(n * 3);
  const parent = new Int32Array(n);
  const area = new Float32Array(mask.coverage);
  const threshold = new Float32Array(n);
  const scale = 1.8 * Math.max(1, beadArea);
  const ridge = new Int8Array(n);
  const reliefSum = new Float32Array(n);
  const sums = new Float64Array(n * 3);
  let regionCount = 0;
  for (let p = 0; p < n; p++) {
    parent[p] = p;
    if (!area[p]) continue;
    regionCount++;
    ridge[p] = relief[p]! > 3.4 ? 1 : relief[p]! < -4 ? -1 : 0;
    reliefSum[p] = relief[p]! * area[p]!;
    threshold[p] = scale / area[p]!;
    const r = data[p * 4]!, g = data[p * 4 + 1]!, b = data[p * 4 + 2]!;
    const color = srgbToLab({ r, g, b });
    lab[p * 3] = color.L; lab[p * 3 + 1] = color.a; lab[p * 3 + 2] = color.b;
    sums[p * 3] = area[p]! * r; sums[p * 3 + 1] = area[p]! * g; sums[p * 3 + 2] = area[p]! * b;
  }
  function root(p: number): number {
    while (p !== parent[p]) { parent[p] = parent[parent[p]!]!; p = parent[p]!; }
    return p;
  }
  function join(a: number, b: number, cost: number) {
    if (area[a]! < area[b]!) [a, b] = [b, a];
    parent[b] = a; area[a]! += area[b]!;
    for (let c = 0; c < 3; c++) sums[a * 3 + c]! += sums[b * 3 + c]!;
    reliefSum[a]! += reliefSum[b]!;
    threshold[a] = cost + scale / area[a]!;
    regionCount--;
  }
  // Quarter-Delta-E buckets avoid sorting objects and keep memory linear.
  const heads = new Int32Array(1024).fill(-1);
  const next = new Int32Array(2 * n);
  function edge(p: number, q: number, axis: number) {
    if (!area[p] || !area[q]) return;
    const a = p * 3, b = q * 3;
    const distance = Math.sqrt((lab[a]! - lab[b]!) ** 2 + (lab[a + 1]! - lab[b + 1]!) ** 2 + (lab[a + 2]! - lab[b + 2]!) ** 2);
    const bucket = Math.min(heads.length - 1, Math.round((distance + 10 * Math.abs(ridge[p]! - ridge[q]!)) * 4));
    const e = p * 2 + axis;
    next[e] = heads[bucket]!; heads[bucket] = e;
  }
  for (let p = n - 1; p >= 0; p--) {
    if (p % width < width - 1) edge(p, p + 1, 0);
    if (p + width < n) edge(p, p + width, 1);
  }
  // A second pass absorbs sub-bead regions along their cheapest boundary.
  // Larger or high-contrast marks get a lower permitted merge contrast.
  for (let pass = 0; pass < 2; pass++) for (let k = 0; k < heads.length; k++) {
    const cost = k / 4;
    for (let e = heads[k]!; e >= 0; e = next[e]!) {
      const p = e >>> 1, a = root(p), b = root(p + (e % 2 ? width : 1));
      if (a === b) continue;
      if (pass === 0) {
        if (cost > Math.min(threshold[a]!, threshold[b]!)) continue;
        const meanGap = Math.abs(sums[a * 3 + 1]! / area[a]! - sums[b * 3 + 1]! / area[b]!);
        if (meanGap < 13 || Math.min(area[a]!, area[b]!) < 0.35 * beadArea) join(a, b, cost);
      } else {
        const beads = Math.min(area[a]!, area[b]!) / beadArea;
        if (beads > 3) continue;
        const toneA = sums[a * 3 + 1]! / area[a]!, toneB = sums[b * 3 + 1]! / area[b]!;
        const contrast = Math.abs(toneA - toneB);
        const shaded = Math.max(toneA, toneB) < 138;
        const ink = Math.min(toneA, toneB) < 80 && contrast > 48;
        const ridgeGap = Math.abs(reliefSum[a]! / area[a]! - reliefSum[b]! / area[b]!);
        if (beads < 0.12 || (beads < 1.8 && cost < 14 && (beads < 0.35 || (!shaded && !ink) || (contrast < 17 && ridgeGap < 5))) ||
            (cost < 4 && (!shaded || contrast < 11))) join(a, b, cost);
      }
    }
  }
  const rgb = new Uint8ClampedArray(n * 3);
  for (let p = 0; p < n; p++) {
    parent[p] = root(p);
    if (parent[p] !== p || !area[p]) continue;
    reliefSum[p]! /= area[p]!;
    for (let c = 0; c < 3; c++) rgb[p * 3 + c] = sums[p * 3 + c]! / area[p]!;
  }
  return { parent, rgb, area, relief: reliefSum, regionCount };
}

/** Assign geometry and a flat representative to each footprint. */
function projectRegions(plane: Plane, grid: GridSamples, regions: ReturnType<typeof segment>, field: Float32Array) {
  const { width, height, data } = plane.image;
  const dx = width / grid.width, dy = height / grid.height, beadArea = dx * dy;
  const { parent, rgb, relief: reliefSum } = regions;
  const ridgeSupport = new Float32Array(grid.coverage.length);
  const ridgeMean = new Float32Array(grid.coverage.length);
  const tensor = new Float32Array(grid.coverage.length * 3);
  const ids = new Int32Array(grid.coverage.length).fill(-1);
  const light = new Float32Array(ids.length);
  const regionColors = new Float32Array(3 * ids.length);
  const confidence = new Float32Array(ids.length);
  const darkShare = new Float32Array(ids.length);
  const ink = new Int32Array(ids.length).fill(-1);
  let hardEdgeCells = 0;
  const votes = new Float32Array(parent.length);
  const touched: number[] = [];
  for (let y = 0; y < grid.height; y++) for (let x = 0; x < grid.width; x++) {
    const p = y * grid.width + x;
    const top = y * dy, bottom = Math.min(height, (y + 1) * dy);
    const left = x * dx, right = Math.min(width, (x + 1) * dx);
    let mass = 0, sum = 0, second = 0;
    for (let j = Math.floor(top); j < bottom; j++) {
      const y0 = Math.max(top, j), y1 = Math.min(bottom, j + 1);
      for (let i = Math.floor(left); i < right; i++) {
        const q = j * width + i;
        const x0 = Math.max(left, i), x1 = Math.min(right, i + 1);
        const w = (y1 - y0) * (x1 - x0) * plane.mask.coverage[q]!;
        if (!w) continue;
        ridgeMean[p]! += w * field[q]!;
        if (i > 0 && i + 1 < width && j > 0 && j + 1 < height) {
          const gx = dx * (field[q + 1]! - field[q - 1]!);
          const gy = dy * (field[q + width]! - field[q - width]!);
          tensor[p * 3]! += w * gx * gx;
          tensor[p * 3 + 1]! += w * gx * gy;
          tensor[p * 3 + 2]! += w * gy * gy;
        }
        const id = parent[q]!;
        if (!votes[id]) touched.push(id);
        const cx = (x0 + x1 - left - right) / dx, cy = (y0 + y1 - top - bottom) / dy;
        votes[id]! += w * (1 - 0.65 * cx * cx) * (1 - 0.65 * cy * cy);
        const v = 0.2126 * data[q * 4]! + 0.7152 * data[q * 4 + 1]! + 0.0722 * data[q * 4 + 2]!;
        mass += w; sum += v * w; second += v * v * w;
      }
    }
    if (!mass) continue;
    let ridgeMass = 0, totalVote = 0, ridgeWinner = -1;
    for (const id of touched) {
      totalVote += votes[id]!;
      if (reliefSum[id]! < 3.4) continue;
      ridgeMass += votes[id]!;
      if (ridgeWinner < 0 || votes[id]! > votes[ridgeWinner]!) ridgeWinner = id;
    }
    ridgeSupport[p] = ridgeMass / totalVote;
    ridgeMean[p]! /= mass;
    let winner = touched[0]!;
    for (const id of touched) if (votes[id]! > votes[winner]!) winner = id;

    if (ridgeSupport[p]! > 0.32 && ridgeWinner >= 0 && reliefSum[winner]! > -2 &&
        Math.abs(rgb[ridgeWinner * 3 + 1]! - sum / mass) < 18) winner = ridgeWinner;
    grid.coverage[p] = Math.min(1, mass / beadArea);
    light[p] = sum / mass;
    grid.variance[p] = Math.max(0, second / mass - light[p]! ** 2) / (255 * 255);
    if (touched.length > 1 && grid.variance[p]! > 0.009) {
      // Pool votes for each *side* of a step. An antialiased ramp can
      // otherwise split one side into several losing source regions.
      const luma = (id: number) => 0.2126 * rgb[id * 3]! + 0.7152 * rgb[id * 3 + 1]! + 0.0722 * rgb[id * 3 + 2]!;
      let lo = 255, hi = 0;
      for (const id of touched) if (votes[id]! >= totalVote * 0.025) {
        lo = Math.min(lo, luma(id)); hi = Math.max(hi, luma(id));
      }
      if (hi - lo >= 62) {
        let dark = -1, bright = -1, lowMass = 0, highMass = 0;
        for (const id of touched) {
          const t = (luma(id) - lo) / (hi - lo);
          if (t <= 0.32) {
            lowMass += votes[id]!;
            if (dark < 0 || votes[id]! > votes[dark]!) dark = id;
          } else if (t >= 0.68) {
            highMass += votes[id]!;
            if (bright < 0 || votes[id]! > votes[bright]!) bright = id;
          }
        }
        if (dark >= 0 && bright >= 0 && Math.min(highMass, lowMass) >= totalVote * 0.085 &&
            (highMass + lowMass >= totalVote * 0.70 || regions.area[winner]! < beadArea)) {
          darkShare[p] = lowMass / (highMass + lowMass);
          ink[p] = dark;
          winner = darkShare[p]! >= 0.47 ? dark : bright;
          hardEdgeCells++;
        }
      }
    }
    ids[p] = winner;
    confidence[p] = votes[winner]! / totalVote;
    for (const id of touched) votes[id] = 0;
    touched.length = 0;
  }

  // A thin line crossing a grid seam gets one row of beads. Its ink
  // support must peak across the line and continue in both directions.
  const w = grid.width;
  for (let y = 1; y < grid.height - 1; y++) for (let x = 1; x < w - 1; x++) {
    const p = y * w + x, share = darkShare[p]!, dark = ink[p]!;
    if (dark < 0 || share < 0.17 || share >= 0.47) continue;
    const support = (q: number) => {
      if (ids[q]! < 0) return 0;
      const target = ink[q]! >= 0 ? ink[q]! : ids[q]!;
      if (Math.abs(rgb[target * 3 + 1]! - rgb[dark * 3 + 1]!) > 36) return 0;
      return ink[q]! >= 0 ? darkShare[q]! : 1;
    };
    for (const [along, across] of [[1, w], [w, 1], [w + 1, 1], [w - 1, 1]] as const) {
      if (support(p - along) >= 0.16 && support(p + along) >= 0.16 &&
          share > support(p - across) + 0.001 && share >= support(p + across) - 0.001) {
        ids[p] = dark; break;
      }
    }
  }
  for (let p = 0; p < ids.length; p++) if (ids[p]! >= 0) {
    for (let c = 0; c < 3; c++) regionColors[p * 3 + c] = rgb[ids[p]! * 3 + c]!;
  }
  return { ids, regionColors, light, ridgeSupport, ridgeMean, tensor, confidence, hardEdgeCells };
}

function assignTones(plane: Plane, grid: GridSamples, projected: ReturnType<typeof projectRegions>,
  reliefSum: Float32Array, palette?: readonly Swatch[]) {
  const { ids, regionColors, light } = projected;
  const { data } = plane.image;
  // Small *closed* level sets can survive at their centroid even when no
  // footprint has a majority. A single noisy source pixel cannot vote.
  const peaks = compactExtrema(plane.image, grid, light, plane.mask);
  const transfer = shadowTransfer(regionColors, light, grid, palette);
  let accents = 0;
  const representatives = new Map<number, number>();
  for (let p = 0; p < ids.length; p++) {
    if (ids[p]! < 0) continue;
    const peak = peaks[p]!;
    if (peak >= 0) {
      const v = 0.2126 * data[peak * 4]! + 0.7152 * data[peak * 4 + 1]! + 0.0722 * data[peak * 4 + 2]!;
      if ((v > 122 && light[p]! < 125 && v - light[p]! > 40) || Math.abs(v - light[p]!) > 68 || (light[p]! > 175 && Math.abs(v - light[p]!) < 32)) {
        ids[p] = reliefSum.length + peak;
        for (let c = 0; c < 3; c++) regionColors[p * 3 + c] = data[peak * 4 + c]!;
        accents++;
      }
    }
    const seed = representatives.get(ids[p]!);
    if (seed !== undefined) {
      grid.linearRgb.copyWithin(p * 3, seed * 3, seed * 3 + 3);
      continue;
    }
    representatives.set(ids[p]!, p);
    const i = p * 3, r = regionColors[i]!, g = regionColors[i + 1]!, b = regionColors[i + 2]!;
    const v = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
    const tint = Math.max(r, g, b) - Math.min(r, g, b);
    const relief = ids[p]! < reliefSum.length ? reliefSum[ids[p]!]! : 0;
    const tone = (transfer[v]! * (v > 75 ? 0.76 : 1.05) + Math.min(12, Math.max(-16, 0.95 * relief))) * Math.max(0, 1 - tint / 45);
    for (let c = 0; c < 3; c++) {
      grid.linearRgb[i + c] = linear[Math.max(0, Math.min(255, Math.round(regionColors[i + c]! + tone)))]!;
    }
  }
  return accents;
}

export function integrateStructure(image: RgbaImage, grid: GridSamples, mask?: ForegroundMask, palette?: readonly Swatch[]): void {
  const plane = analysisPlane(image, grid, mask);
  const { width, height } = plane.image;
  const dx = width / grid.width, dy = height / grid.height;
  const field = shadowRelief(plane, dx, dy);
  const regions = segment(plane, dx * dy, field);
  const projected = projectRegions(plane, grid, regions, field);
  const accents = assignTones(plane, grid, projected, regions.relief, palette);
  bridgeRidges(grid, projected, regions.relief);
  grid.regionIds = projected.ids;
  const protectedCells = Uint8Array.from(projected.ids, (id, p) =>
    Number(id >= regions.parent.length || (id >= 0 && regions.relief[id]! >= 4 && projected.ridgeSupport[p]! > 0.33)));
  const fittedStrokeCells = fitFineStrokes(plane.image, plane.mask.coverage, grid, protectedCells);
  const tones = clusterMaterialTones(grid, protectedCells);
  const cleanedCells = cleanMaterialEdges(grid, projected.confidence, protectedCells);
  const motifs = alignSourceMotifs(plane.image, plane.mask.coverage, grid);
  grid.structure = { analysisWidth: width, analysisHeight: height, sourceRegions: regions.regionCount, accentCells: accents,
    hardEdgeCells: projected.hardEdgeCells, fittedStrokeCells, ...tones, cleanedCells, ...motifs };
  grid.integrationPasses = width === image.width && height === image.height ? 1 : 2;
}

/** Flat illustrations use the existing contour pipeline. Only near-identical
 * full patches can introduce tied variables on this path. */
export function alignContourMotifs(image: RgbaImage, grid: GridSamples, mask?: ForegroundMask) {
  if (Math.min(image.width / grid.width, image.height / grid.height) < 1.5) return;
  const plane = analysisPlane(image, grid, mask);
  const motifs = alignSourceMotifs(plane.image, plane.mask.coverage, grid, true);
  if (motifs.canonicalGroups) grid.structure = { analysisWidth: plane.image.width, analysisHeight: plane.image.height,
    sourceRegions: 0, accentCells: 0, ...motifs };
}

/** Round short sections of a curved ridge as a path. Both tips must
 * already project from raised source regions, and intervening footprints
 * must contain compatible source shading. Only tips vote (one pass). */
function bridgeRidges(grid: GridSamples, projected: ReturnType<typeof projectRegions>, relief: Float32Array) {
  const { ids, light, ridgeSupport: support, tensor, ridgeMean } = projected;
  // Directional derivative energy is small along the tangent. Across two
  // parallel ridges it is large, even if both tips have the same color.
  function across(p: number, vx: number, vy: number) {
    const i = p * 3, xx = tensor[i]!, xy = tensor[i + 1]!, yy = tensor[i + 2]!;
    return (vx * vx * xx + 2 * vx * vy * xy + vy * vy * yy) / ((xx + yy + 1e-6) * (vx * vx + vy * vy));
  }
  const w = grid.width, h = grid.height;
  const parent = Int32Array.from({ length: ids.length }, (_, p) => p);
  const gaps = new Map<number, { end: number; cost: number }>();
  const links = new Map<number, { p: number; q: number; end: number; path: number[]; cost: number }>();
  function root(p: number): number {
    while (parent[p] !== p) { parent[p] = parent[parent[p]!]!; p = parent[p]!; }
    return p;
  }
  function tip(p: number) {
    return ids[p]! >= 0 && ids[p]! < relief.length && relief[ids[p]!]! >= 4 &&
      light[p]! < 145 && support[p]! > 0.33;
  }
  // Never fill the inside of an already connected curve. Adjacent ridge
  // tips form sections; each pair of sections receives at most one bridge.
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x;
    if (!tip(p)) continue;
    for (let j = Math.max(0, y - 1); j <= y; j++) for (let i = Math.max(0, x - 1); i <= Math.min(w - 1, x + 1); i++) {
      const q = j * w + i;
      if (q < p && tip(q) && Math.abs(light[p]! - light[q]!) <= 15) parent[root(p)] = root(q);
    }
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x;
    if (!tip(p)) continue;
    for (let oy = 0; oy <= 3; oy++) for (let ox = oy ? -3 : 2; ox <= 3; ox++) {
      const distance = Math.max(Math.abs(ox), oy);
      if (distance < 2 || x + ox < 0 || x + ox >= w || y + oy >= h) continue;
      const q = (y + oy) * w + x + ox;
      if (!tip(q) || Math.abs(light[q]! - light[p]!) > 15) continue;
      const crossEnergy = (across(p, ox, oy) + across(q, ox, oy)) / 2;
      const a = root(p), b = root(q);
      if ((a === b && distance > 2) || crossEnergy > 0.79) continue;
      // A broad raised band can cross a narrow dark strand. Round that
      // crossing only across a single footprint bracketed by strong,
      // similarly colored source regions. Longer paths need source relief.
      const crossing = distance === 2 && (ox === 0 || oy === 0) &&
        support[p]! > 0.75 && support[q]! > 0.75 &&
        Math.abs(grid.linearRgb[p * 3 + 1]! - grid.linearRgb[q * 3 + 1]!) < 0.045;
      // A weaker endpoint keeps the bridge in the same tonal band.
      const end = grid.linearRgb[p * 3 + 1]! < grid.linearRgb[q * 3 + 1]! ? p : q;
      const path: number[] = [];
      for (let step = 1; step < distance; step++) {
        const fx = x + ox * step / distance, fy = y + oy * step / distance;
        let best = -1, bestScore = -Infinity;
        for (let j = Math.floor(fy); j <= Math.ceil(fy); j++) for (let i = Math.floor(fx); i <= Math.ceil(fx); i++) {
          const k = j * w + i;
          if (grid.coverage[k]! < 0.5 || ids[k]! < 0 || ids[k]! >= relief.length ||
              light[k]! < Math.min(light[p]!, light[q]!) - (crossing && ridgeMean[k]! > -2 ? 18 : 9) ||
              light[k]! > Math.max(light[p]!, light[q]!) + 12) continue;
          const score = support[k]! - 0.8 * ((i - fx) ** 2 + (j - fy) ** 2);
          if (score > bestScore) { best = k; bestScore = score; }
        }
        if (best < 0) break;
        path.push(best);
      }
      if (path.length !== distance - 1) continue;
      const key = Math.min(a, b) * ids.length + Math.max(a, b);
      const weak = path.reduce((sum, k) => sum + Math.max(0, 4 - ridgeMean[k]!), 0) / path.length;
      const cost = crossEnergy * 12 + weak + distance - support[p]! - support[q]!;
      // A closed one-bead hole may be filled even within a section, but
      // only with positive source relief and compatible edge tangents.
      if (distance === 2 && ((crossEnergy < 0.57 && ridgeMean[path[0]!]! > 0) || (crossing && ridgeMean[path[0]!]! > -2))) {
        const k = path[0]!;
        if (!gaps.has(k) || cost < gaps.get(k)!.cost) gaps.set(k, { end, cost });
      }
      if (a === b) continue;
      if (!links.has(key) || cost < links.get(key)!.cost) links.set(key, { p, q, end, path, cost });
    }
  }
  for (const [k, { end }] of gaps) {
    if (tip(k) || grid.linearRgb[k * 3 + 1]! >= grid.linearRgb[end * 3 + 1]!) continue;
    ids[k] = ids[end]!;
    grid.linearRgb.copyWithin(k * 3, end * 3, end * 3 + 3);
  }
  for (const link of [...links.values()].sort((a, b) => a.cost - b.cost)) {
    const a = root(link.p), b = root(link.q);
    if (a === b) continue;
    parent[a] = b;
    for (const k of link.path) {
      if (tip(k) || grid.linearRgb[k * 3 + 1]! >= grid.linearRgb[link.end * 3 + 1]!) continue;
      ids[k] = ids[link.end]!;
      grid.linearRgb.copyWithin(k * 3, link.end * 3, link.end * 3 + 3);
    }
  }
}
