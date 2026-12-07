import type { ForegroundMask } from './background';
import type { GridSamples } from './resample';
import type { RgbaImage, Swatch } from './types';
import { hexToRgb } from './color';
import { ciede2000, srgbToLab } from '../beadpattern/ciede2000';

function luma(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Estimate the prevalence of continuous shading. A two-tone outline can
 * have a large range but very few samples between its two endpoints. */
export function illustrationSampler(image: RgbaImage, mask: ForegroundMask): 'detail' | 'contour' {
  const { width, height, data } = image;
  const radius = Math.max(1, Math.round(Math.min(width, height) / 160));
  const step = Math.max(1, Math.ceil(Math.max(width, height) / 150));
  const light = new Float32Array(9);
  let total = 0, shaded = 0, flat = 0;
  for (let y = radius; y < height - radius; y += step) for (let x = radius; x < width - radius; x += step) {
    const center = (y * width + x) * 4;
    if (Math.min(data[center]!, data[center + 1]!, data[center + 2]!) >= 235) continue;
    let n = 0, lo = 255, hi = 0;
    for (let dy = -radius; dy <= radius; dy += radius) for (let dx = -radius; dx <= radius; dx += radius) {
      const pixel = (y + dy) * width + x + dx, i = pixel * 4;
      if (mask.coverage[pixel]! < 0.5) continue;
      const v = luma(data[i]!, data[i + 1]!, data[i + 2]!);
      light[n++] = v;
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
    if (n < 9) continue;
    total++;
    const range = hi - lo;
    if (range < 10) { flat++; continue; }
    if (range > 80) continue;
    let intermediate = 0;
    for (const v of light) if (v > lo + range * 0.18 && v < hi - range * 0.18) intermediate++;
    if (intermediate >= 3) shaded++;
  }
  return shaded >= 12 && shaded > 0.17 * total && shaded > 1.2 * flat ? 'detail' : 'contour';
}

/** Expand a crowded, near-neutral shadow band towards the actual material
 * levels on either side. A dense neutral palette needs little expansion. */
export function shadowTransfer(rgb: Float32Array, light: Float32Array, grid: GridSamples, palette?: readonly Swatch[]): Float32Array {
  const table = new Float32Array(256);
  if (!palette?.length) return table;
  const hist = new Uint32Array(256);
  let mass = 0, redOffset = 0, greenOffset = 0, blueOffset = 0;
  for (let p = 0; p < light.length; p++) {
    const v = Math.round(light[p]!), i = p * 3;
    if (grid.coverage[p]! < 0.5 || v < 20 || v > 145) continue;
    if (Math.max(rgb[i]!, rgb[i + 1]!, rgb[i + 2]!) - Math.min(rgb[i]!, rgb[i + 1]!, rgb[i + 2]!) > 23) continue;
    hist[v]!++; mass++;
    redOffset += rgb[i]! - light[p]!; greenOffset += rgb[i + 1]! - light[p]!; blueOffset += rgb[i + 2]! - light[p]!;
  }
  if (mass < 16) return table;
  let median = 0, cumulative = 0;
  while (median < 255 && cumulative + hist[median]! < mass / 2) cumulative += hist[median++]!;
  if (hist[median]! >= 0.9 * mass) return table;
  // A warm gray may fill a lightness gap on paper but never win ΔE00 for
  // cool hair. Trace the material staircase along the observed shadow tint.
  const swatches = palette.map(s => {
    const color = hexToRgb(s.hex);
    return { code: s.code, v: luma(color.r, color.g, color.b), lab: srgbToLab(color) };
  });
  const levels = new Set<typeof swatches[number]>();
  const byte = (v: number) => Math.max(0, Math.min(255, v));
  for (let v = Math.max(0, median - 76); v <= Math.min(255, median + 76); v += 2) {
    const lab = srgbToLab({ r: byte(v + redOffset / mass), g: byte(v + greenOffset / mass), b: byte(v + blueOffset / mass) });
    let best = swatches[0]!, cost = Infinity;
    for (const s of swatches) {
      if (Math.abs(s.lab.L - lab.L) > 1.75 * cost) continue;
      const delta = ciede2000(lab, s.lab);
      if (delta < cost) { best = s; cost = delta; }
    }
    levels.add(best);
  }
  const ordered = [...levels].sort((a, b) => a.v - b.v);
  const pivot = ordered.reduce((a, b) => Math.abs(b.v - median) < Math.abs(a.v - median) ? b : a);
  const lower = ordered.filter(s => s.v < pivot.v - 3).pop(), upper = ordered.find(s => s.v > pivot.v + 3);
  if (!lower || !upper || Math.abs(median - pivot.v) > 24) return table;
  const lowerGap = pivot.v - lower.v, upperGap = upper.v - pivot.v;
  if (Math.max(lowerGap, upperGap) >= 32) {
    grid.neutralToneGap = { sampleCells: mass, sourceMedian: median, darkerCode: lower.code, pivotCode: pivot.code,
      lighterCode: upper.code, lowerGap: Math.round(lowerGap), upperGap: Math.round(upperGap) };
  }
  for (let v = 0; v < 180; v++) {
    const gap = v < median ? lowerGap : upperGap;
    const gain = Math.max(0, Math.min(1.8, (gap - 14) / 22));
    const correction = pivot.v - median + (v - median) * gain;
    table[v] = Math.max(-24, Math.min(26, correction)) * Math.exp(-((v - median) ** 2) / 3000);
  }
  return table;
}

/** A compact extremum can fall between bead centers. Flood the upper or
 * lower level set of each source peak, stopping as soon as it exceeds two
 * beads. The connected component votes at its centroid. An open step edge,
 * an isolated noise pixel or an invisible RGB value cannot cast a vote. */
export function compactExtrema(image: RgbaImage, grid: GridSamples, light: Float32Array, mask?: ForegroundMask): Int32Array {
  const { width, height, data } = image;
  const dx = width / grid.width, dy = height / grid.height;
  const peaks = new Int32Array(grid.coverage.length).fill(-1);
  if (Math.min(dx, dy) < 1.5 || width < 3 || height < 3) return peaks;
  const maxArea = Math.min(width * height, Math.ceil(2 * dx * dy + 4));
  const minArea = Math.max(2, 0.045 * dx * dy);
  const maxWidth = Math.max(6, dx * 2), maxHeight = Math.max(6, dy * 2);
  const seen = new Uint32Array(width * height);
  const values = new Uint8Array(width * height);
  for (let p = 0; p < values.length; p++) values[p] = Math.round(luma(data[p * 4]!, data[p * 4 + 1]!, data[p * 4 + 2]!));
  const queue = new Int32Array(maxArea + 1);
  const scores = new Float32Array(peaks.length);
  const offsets = [-width - 1, -width, -width + 1, -1, 1, width - 1, width, width + 1];
  const visible = (p: number) => (mask?.coverage[p] ?? data[p * 4 + 3]! / 255) >= 0.5;
  const cellAt = (x: number, y: number) => Math.floor((y + 0.5) / dy) * grid.width + Math.floor((x + 0.5) / dx);
  for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
    const p = y * width + x, value = values[p]!, cell = cellAt(x, y);
    const delta = value - light[cell]!;
    // A short blush or lip mark can be only one pastel shade away from
    // the skin. Require more connected source support at this lower contrast.
    const pastel = light[cell]! > 175 && Math.abs(delta) < 32;
    const threshold = pastel ? 15 : 32;
    if (Math.abs(delta) < threshold || !visible(p)) continue;
    const sign = delta > 0 ? 1 : -1;
    if (offsets.some(offset => {
      const n = p + offset;
      return !visible(n) || sign * (values[n]! - value) > 0 || (values[n] === value && n < p);
    })) continue;
    const contrast = pastel ? Math.max(8, 0.52 * Math.abs(delta)) : Math.min(65, Math.max(36, 0.33 * Math.abs(delta)));
    let head = 0, length = 1, good = true, sumX = 0, sumY = 0;
    let left = x, right = x, top = y, bottom = y;
    queue[0] = p;
    seen[p] = p + 1;
    while (head < length && good) {
      const q = queue[head++]!, qx = q % width, qy = Math.floor(q / width);
      left = Math.min(left, qx); right = Math.max(right, qx);
      top = Math.min(top, qy); bottom = Math.max(bottom, qy);
      if (right - left + 1 > maxWidth || bottom - top + 1 > maxHeight ||
        qx === 0 || qx === width - 1 || qy === 0 || qy === height - 1) { good = false; break; }
      sumX += qx; sumY += qy;
      for (const offset of offsets) {
        const n = q + offset;
        if (seen[n] === p + 1) continue;
        seen[n] = p + 1;
        if (!visible(n)) { good = false; break; }
        const diff = sign * (value - values[n]!);
        if (diff >= contrast) continue;
        if (diff < 0 || (diff === 0 && n < p) || length === maxArea) { good = false; break; }
        queue[length++] = n;
      }
    }
    if (!good || length < (pastel ? Math.max(3, minArea * 1.5) : minArea)) continue;
    const target = cellAt(sumX / length, sumY / length);
    const score = sign * (value - light[target]!);
    if (grid.coverage[target]! >= 0.5 && score > Math.max(threshold, scores[target]!)) {
      scores[target] = score;
      peaks[target] = p;
    }
  }
  // Two arcs of a tiny ring can form separate peaks. If their source tips
  // are less than a bead apart, place one accent between them and leave the
  // neighboring bead available for the dark eyelid or other surround.
  const merged = new Int32Array(peaks.length).fill(-1);
  for (let p = 0; p < peaks.length; p++) {
    const a = peaks[p]!;
    if (a < 0) continue;
    const ax = a % width, ay = Math.floor(a / width);
    const x = p % grid.width, y = Math.floor(p / grid.width);
    let pair = -1, nearest = 1.15 ** 2;
    for (let j = y; j <= Math.min(y + 1, grid.height - 1); j++) {
      for (let i = Math.max(0, x - 1); i <= Math.min(grid.width - 1, x + 1); i++) {
        const n = j * grid.width + i, b = peaks[n]!;
        if (n <= p || b < 0 || Math.abs(values[a]! - values[b]!) > 48
          || (values[a]! > light[p]!) !== (values[b]! > light[n]!)) continue;
        const distance = ((ax - b % width) / dx) ** 2 + ((ay - Math.floor(b / width)) / dy) ** 2;
        if (distance < nearest) { nearest = distance; pair = n; }
      }
    }
    if (pair < 0) { merged[p] = a; continue; }
    const b = peaks[pair]!;
    peaks[pair] = -1;
    const target = cellAt((ax + b % width) / 2, (ay + Math.floor(b / width)) / 2);
    merged[target] = scores[p]! >= scores[pair]! ? a : b;
  }
  return merged;
}
