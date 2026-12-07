import type { ForegroundMask } from './background';
import type { GridSamples } from './resample';
import type { RgbaImage } from './types';

const linear = Float32Array.from({ length: 256 }, (_, byte) => {
  const v = byte / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
});

/**
 * Separate two color populations along the channel with the greatest variance.
 * A narrow stroke may represent a cell when it covers most of its central
 * support, even if its total area is smaller than the surrounding fill.
 * Integrate fractional footprints and foreground coverage for both votes.
 */
export function integrateContour(image: RgbaImage, grid: GridSamples, mask?: ForegroundMask): void {
  const dx = image.width / grid.width;
  const dy = image.height / grid.height;
  const rgb = new Uint8Array(grid.width * grid.height * 3);
  const alternate = new Uint8Array(rgb.length);
  const shares = new Float32Array(grid.width * grid.height).fill(1);
  const sums = new Float64Array(3);
  const squares = new Float64Array(3);
  // Each group holds mass, central mass and the three channel sums.
  const groups = new Float64Array(10);
  grid.integrationPasses = 1;
  for (let gy = 0; gy < grid.height; gy++) for (let gx = 0; gx < grid.width; gx++) {
    const cell = gy * grid.width + gx;
    const left = gx * dx, right = Math.min(image.width, (gx + 1) * dx);
    const top = gy * dy, bottom = Math.min(image.height, (gy + 1) * dy);
    let mass = 0;
    sums.fill(0);
    squares.fill(0);
    for (let y = Math.floor(top); y < bottom; y++) {
      const h = overlap(y, top, bottom);
      for (let x = Math.floor(left); x < right; x++) {
        const pixel = y * image.width + x;
        const weight = h * overlap(x, left, right) * (mask?.coverage[pixel] ?? image.data[pixel * 4 + 3]! / 255);
        mass += weight;
        for (let c = 0; c < 3; c++) {
          const v = image.data[pixel * 4 + c]!;
          sums[c]! += weight * v;
          squares[c]! += weight * v * v;
        }
      }
    }
    grid.coverage[cell] = Math.min(1, mass / (dx * dy));
    if (mass <= 0) continue;
    let axis = 0, maxVariance = 0, variance = 0;
    for (let c = 0; c < 3; c++) {
      const mean = sums[c]! / mass;
      const channelVariance = Math.max(0, squares[c]! / mass - mean * mean);
      variance += channelVariance;
      rgb[cell * 3 + c] = Math.round(mean);
      if (channelVariance > maxVariance) { axis = c; maxVariance = channelVariance; }
    }
    grid.variance[cell] = variance / (255 * 255);
    if (maxVariance < 18 ** 2) continue;
    grid.integrationPasses = 2;
    groups.fill(0);
    const split = sums[axis]! / mass;
    for (let y = Math.floor(top); y < bottom; y++) {
      const h = overlap(y, top, bottom);
      const centerH = overlap(y, top + dy * 0.25, bottom - dy * 0.25);
      for (let x = Math.floor(left); x < right; x++) {
        const p = y * image.width + x, i = p * 4;
        const alpha = mask?.coverage[p] ?? image.data[i + 3]! / 255;
        const w = h * overlap(x, left, right) * alpha;
        const group = image.data[i + axis]! < split ? 0 : 5;
        groups[group]! += w;
        groups[group + 1]! += centerH * overlap(x, left + dx * 0.25, right - dx * 0.25) * alpha;
        for (let c = 0; c < 3; c++) groups[group + 2 + c]! += image.data[i + c]! * w;
      }
    }
    const majority = groups[0]! >= groups[5]! ? 0 : 5;
    const minority = 5 - majority;
    const centered = groups[minority + 1]! > groups[majority + 1]!;
    const chosen = centered && groups[minority]! >= mass * 0.15 ? minority : majority;
    const other = 5 - chosen;
    shares[cell] = groups[chosen]! / mass;
    for (let c = 0; c < 3; c++) {
      rgb[cell * 3 + c] = Math.round(groups[chosen + 2 + c]! / groups[chosen]!);
      alternate[cell * 3 + c] = Math.round(groups[other + 2 + c]! / groups[other]!);
    }
  }
  stabilizeFlatColors(connectStrokes(rgb, alternate, shares, grid), grid);
}

function overlap(pixel: number, start: number, end: number): number {
  return Math.max(0, Math.min(pixel + 1, end) - Math.max(pixel, start));
}

// A stroke straddling a cell boundary can lose both central votes. Find a
// local maximum of its area across the stroke, with support along the stroke.
// At a step edge the area increases into a solid fill, so it has no such peak.
function connectStrokes(rgb: Uint8Array, alternate: Uint8Array, shares: Float32Array, grid: GridSamples): Uint8Array {
  const result = rgb.slice();
  for (let y = 0; y < grid.height; y++) for (let x = 0; x < grid.width; x++) {
    const cell = y * grid.width + x, i = cell * 3;
    const share = 1 - shares[cell]!;
    if (grid.coverage[cell]! < 0.5 || share < 0.14 || share > 0.5) continue;
    const r = alternate[i]!, g = alternate[i + 1]!, b = alternate[i + 2]!;
    if (Math.max(Math.abs(rgb[i]! - r), Math.abs(rgb[i + 1]! - g), Math.abs(rgb[i + 2]! - b)) < 60) continue;
    const support = (dx: number, dy: number): number => {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= grid.width || ny >= grid.height) return 0;
      const n = ny * grid.width + nx, j = n * 3;
      if (grid.coverage[n]! < 0.5) return 0;
      const matches = (colors: Uint8Array) => Math.max(Math.abs(colors[j]! - r),
        Math.abs(colors[j + 1]! - g), Math.abs(colors[j + 2]! - b)) <= 36;
      return (matches(rgb) ? shares[n]! : 0) + (matches(alternate) ? 1 - shares[n]! : 0);
    };
    const l = support(-1, 0), t = support(0, -1), right = support(1, 0), bottom = support(0, 1);
    const peakX = share > l + 1e-5 && share >= right - 1e-5;
    const peakY = share > t + 1e-5 && share >= bottom - 1e-5;
    if (!peakX && !peakY) continue;
    const tl = support(-1, -1), tr = support(1, -1), bl = support(-1, 1), br = support(1, 1);
    // A fill surrounding a stroke is not itself a thin ridge.
    if ([tl, t, tr, l, right, bl, bottom, br].filter(area => area >= 0.85).length > 2) continue;
    const vertical = peakX && Math.max(tl, t, tr) >= 0.14 && Math.max(bl, bottom, br) >= 0.14;
    const horizontal = peakY && Math.max(tl, l, bl) >= 0.14 && Math.max(tr, right, br) >= 0.14;
    if (vertical || horizontal) result.set(alternate.subarray(i, i + 3), i);
  }
  return result;
}

// Range-limited median on the bead grid. A 2–3 cell near-color patch has
// little support here, while a contrasting pupil or highlight votes only
// with its own side of the edge. All reads use the unmodified input.
function stabilizeFlatColors(rgb: Uint8Array, grid: GridSamples): void {
  const neighbors = [new Uint8Array(25), new Uint8Array(25), new Uint8Array(25)];
  for (let y = 0; y < grid.height; y++) for (let x = 0; x < grid.width; x++) {
    const cell = y * grid.width + x, i = cell * 3;
    let count = 0;
    if (grid.coverage[cell]! >= 0.5) {
      for (let ny = Math.max(0, y - 2); ny <= Math.min(grid.height - 1, y + 2); ny++) {
        for (let nx = Math.max(0, x - 2); nx <= Math.min(grid.width - 1, x + 2); nx++) {
          const n = ny * grid.width + nx, j = n * 3;
          if (grid.coverage[n]! < 0.5 || Math.abs(rgb[i]! - rgb[j]!) > 22
            || Math.abs(rgb[i + 1]! - rgb[j + 1]!) > 22 || Math.abs(rgb[i + 2]! - rgb[j + 2]!) > 22) continue;
          for (let c = 0; c < 3; c++) neighbors[c]![count] = rgb[j + c]!;
          count++;
        }
      }
    }
    for (let c = 0; c < 3; c++) {
      let value = rgb[i + c]!;
      if (count >= 5) {
        const sorted = neighbors[c]!.subarray(0, count).sort();
        value = sorted[Math.floor(count / 2)]!;
      }
      grid.linearRgb[i + c] = linear[value]!;
    }
  }
}
