import { srgbToLinear } from './color';
import type { GridSamples } from './resample';
import type { RgbaImage } from './types';

/** Grid-fit source ridges narrower than a bead on a pale field. Sample once
 * per major-axis strip. The shorter transverse run decides the orientation,
 * so the two sides of a thin diagonal cannot each demand a row of beads. */
export function fitFineStrokes(image: RgbaImage, coverage: Float32Array, grid: GridSamples, protectedCells: Uint8Array) {
  const { width, height, data } = image, ids = grid.regionIds!;
  const dx = width / grid.width, dy = height / grid.height;
  if (Math.min(dx, dy) < 1.5) return 0;
  const light = new Uint8Array(width * height);
  for (let p = 0; p < light.length; p++) light[p] = coverage[p]! < 0.95 ? 255 : Math.round(
    0.2126 * data[p * 4]! + 0.7152 * data[p * 4 + 1]! + 0.0722 * data[p * 4 + 2]!);
  const best = new Int32Array(ids.length).fill(-1);
  function scan(horizontal: boolean) {
    const axis = horizontal ? width : height, cross = horizontal ? height : width;
    const count = horizontal ? grid.width : grid.height, alongStep = horizontal ? dx : dy, step = horizontal ? dy : dx;
    const span = Math.max(2, Math.ceil(step * 1.05)), along = Math.max(1, Math.round(alongStep * 0.50));
    const index = (u: number, v: number) => horizontal ? v * width + u : u * width + v;
    for (let g = 0; g < count; g++) {
      const u = Math.floor((g + 0.5) * alongStep);
      if (u < along || u + along >= axis) continue;
      for (let v = span; v + span < cross; v++) {
        const p = index(u, v), color = light[p]!;
        if (color > 192 || coverage[p]! < 0.95) continue;
        const l = index(u, v - span), r = index(u, v + span);
        const flank = Math.min(light[l]!, light[r]!);
        if (Math.min(coverage[l]!, coverage[r]!) < 0.95 || flank < 205 || flank - color < 55 ||
            color >= light[index(u, v - 1)]! || color > light[index(u, v + 1)]!) continue;
        const cutoff = color + 0.52 * (flank - color);
        let left = v, right = v;
        while (left > v - span && light[index(u, left - 1)]! < cutoff) left--;
        while (right < v + span && light[index(u, right + 1)]! < cutoff) right++;
        const thickness = (right - left + 1) / step;
        if (thickness > 1.20) continue;
        let length = 1;
        for (const sign of [-1, 1]) {
          for (let k = 1; k <= alongStep * 1.5 && u + k * sign >= 0 && u + k * sign < axis; k++) {
            if (light[index(u + k * sign, v)]! >= cutoff) break;
            length++;
          }
        }
        if (horizontal ? length / alongStep < thickness : length / alongStep <= thickness) continue;
        let ends = 0;
        for (const sign of [-1, 1]) {
          for (let offset = -Math.ceil(step * 0.6); offset <= Math.ceil(step * 0.6); offset++) {
            const q = index(u + sign * along, v + offset);
            if (coverage[q]! >= 0.95 && light[q]! < cutoff) { ends++; break; }
          }
        }
        if (ends < 2) continue;
        const cell = Math.floor((left + right + 1) / (2 * step));
        const target = horizontal ? cell * grid.width + g : g * grid.width + cell;
        if (best[target]! < 0 || light[best[target]!]! > color) best[target] = p;
      }
    }
  }
  scan(true); scan(false);
  let base = 0, fitted = 0;
  for (const id of ids) base = Math.max(base, id + 1);
  const seen = new Uint8Array(ids.length);
  for (let start = 0; start < best.length; start++) {
    if (seen[start] || best[start]! < 0) continue;
    const path = [start], values: number[] = [];
    seen[start] = 1;
    for (let k = 0; k < path.length; k++) {
      const p = path[k]!, value = light[best[p]!]!;
      values.push(value);
      const x = p % grid.width, y = Math.floor(p / grid.width);
      for (let j = Math.max(0, y - 1); j <= Math.min(grid.height - 1, y + 1); j++) {
        for (let i = Math.max(0, x - 1); i <= Math.min(grid.width - 1, x + 1); i++) {
          const q = j * grid.width + i;
          if (!seen[q] && best[q]! >= 0 && Math.abs(value - light[best[q]!]!) <= 48) { seen[q] = 1; path.push(q); }
        }
      }
    }
    if (path.length < 2) continue;
    values.sort((a, b) => a - b);
    const band = Math.round(values[Math.floor(values.length / 2)]! / 16);
    const ink = srgbToLinear(Math.min(255, band * 16));
    for (const p of path) {
      if (protectedCells[p] || grid.coverage[p]! < 0.95 || grid.linearRgb[p * 3 + 1]! < ink - 0.045) continue;
      const i = best[p]! * 4;
      if (Math.max(data[i]!, data[i + 1]!, data[i + 2]!) - Math.min(data[i]!, data[i + 1]!, data[i + 2]!) > 24) continue;
      ids[p] = base + band;
      grid.linearRgb.fill(ink, p * 3, p * 3 + 3);
      protectedCells[p] = 1;
      fitted++;
    }
  }
  return fitted;
}
