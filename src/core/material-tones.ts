import { srgbToLab, type Lab } from '../beadpattern/ciede2000';
import { linearToSrgb } from './color';
import type { GridSamples } from './resample';

interface Material {
  id: number;
  seed: number;
  cells: number;
  lab: Lab;
  white: boolean;
  protected: boolean;
}

/** Weighted, fixed-radius medoids of the projected region colors. A seed
 * is an observed region tone; two ends of a gradient cannot chain through
 * intermediate colors. Buckets bound the search on large custom boards. */
export function clusterMaterialTones(grid: GridSamples, protectedCells: Uint8Array) {
  const ids = grid.regionIds!, colors = grid.linearRgb;
  const materials = new Map<number, Material>();
  for (let p = 0; p < ids.length; p++) {
    const id = ids[p]!;
    if (id < 0) continue;
    const known = materials.get(id);
    if (known) { known.cells += grid.coverage[p]!; known.protected ||= !!protectedCells[p]; continue; }
    const r = linearToSrgb(colors[p * 3]!), g = linearToSrgb(colors[p * 3 + 1]!), b = linearToSrgb(colors[p * 3 + 2]!);
    materials.set(id, { id, seed: p, cells: grid.coverage[p]!, lab: srgbToLab({ r, g, b }),
      white: Math.min(r, g, b) >= 252, protected: !!protectedCells[p] });
  }
  const ordered = [...materials.values()].sort((a, b) => b.cells - a.cells || a.seed - b.seed);
  const buckets = new Map<number, Material[]>();
  const assignment = new Map<number, Material>();
  const key = (l: number, a: number, b: number) => (l * 64 + a + 28) * 64 + b + 28;
  let materialTones = 0;
  for (const m of ordered) {
    const { L, a, b } = m.lab;
    const il = Math.floor(L / 10), ia = Math.floor(a / 10), ib = Math.floor(b / 10);
    let near = m;
    // Distinct compact accents and raised ridges retain a tighter radius.
    const chroma = Math.hypot(a, b);
    let best = (m.protected ? 2.4 : L < 40 || (L > 70 && chroma > 5) ? 6.5 : 9.5) ** 2;
    for (let l = il - 1; l <= il + 1; l++) for (let u = ia - 1; u <= ia + 1; u++) {
      for (let v = ib - 1; v <= ib + 1; v++) for (const s of buckets.get(key(l, u, v)) ?? []) {
        if (m.white !== s.white) continue;
        if (L > 55 && Math.min(chroma, Math.hypot(s.lab.a, s.lab.b)) < 6 &&
            (Math.abs(a - s.lab.a) > 3.4 || Math.abs(b - s.lab.b) > 4.5)) continue;
        const d = (L - s.lab.L) ** 2 + 1.35 * ((a - s.lab.a) ** 2 + (b - s.lab.b) ** 2);
        if (d < best) { best = d; near = s; }
      }
    }
    if (near === m) {
      const k = key(il, ia, ib);
      if (!buckets.has(k)) buckets.set(k, []);
      buckets.get(k)!.push(m);
      materialTones++;
    }
    assignment.set(m.id, near);
  }
  for (let p = 0; p < ids.length; p++) {
    const chosen = assignment.get(ids[p]!);
    if (!chosen || ids[p] === chosen.id) continue;
    ids[p] = chosen.id;
    colors.copyWithin(p * 3, chosen.seed * 3, chosen.seed * 3 + 3);
  }
  return { materialTones, mergedRegions: ordered.length - materialTones };
}

/** Erode only unsupported tips. The proposal and commit are separate so a
 * pass cannot propagate along a one-bead diagonal or peel an entire line. */
export function cleanMaterialEdges(grid: GridSamples, confidence: Float32Array, protectedCells: Uint8Array) {
  const ids = grid.regionIds!, w = grid.width;
  const shifts = [-w, 1, w, -1, -w - 1, 1 - w, w + 1, w - 1];
  const rgb = Uint8Array.from(grid.linearRgb, v => Math.round(linearToSrgb(v)));
  let cleanedCells = 0;
  for (let pass = 0; pass < 2; pass++) {
    const changes = new Int32Array(ids.length).fill(-1);
    for (let y = 1; y < grid.height - 1; y++) for (let x = 1; x < w - 1; x++) {
      const p = y * w + x, id = ids[p]!;
      if (id < 0 || protectedCells[p] || grid.coverage[p]! < 0.5) continue;
      const counts = new Map<number, number>();
      let same = 0, sides = 0, best = -1, votes = 0;
      for (let k = 0; k < 8; k++) {
        const q = p + shifts[k]!;
        if (grid.coverage[q]! < 0.5) continue;
        if (ids[q] === id) { same++; if (k < 4) sides++; continue; }
        const n = (counts.get(ids[q]!) ?? 0) + (k < 4 ? 2 : 1);
        counts.set(ids[q]!, n);
        if (n > votes) { best = q; votes = n; }
      }
      if (sides >= 2 || same >= 3 || best < 0 || votes < (sides ? 8 : 5)) continue;
      // Opposite supports form a straight or diagonal stroke.
      if ((ids[p - w - 1] === id && ids[p + w + 1] === id) ||
          (ids[p - w + 1] === id && ids[p + w - 1] === id)) continue;
      const delta = Math.max(...[0, 1, 2].map(c => Math.abs(rgb[p * 3 + c]! - rgb[best * 3 + c]!)));
      if (delta > 65 + 32 * (1 - confidence[p]!) || (confidence[p]! >= 0.86 && delta > 35)) continue;
      changes[p] = best;
    }
    for (let p = 0; p < ids.length; p++) {
      const q = changes[p]!;
      if (q < 0 || changes[q]! >= 0) continue;
      ids[p] = ids[q]!;
      grid.linearRgb.copyWithin(p * 3, q * 3, q * 3 + 3);
      rgb.copyWithin(p * 3, q * 3, q * 3 + 3);
      cleanedCells++;
    }
  }
  return cleanedCells;
}
