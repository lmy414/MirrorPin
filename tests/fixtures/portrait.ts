import type { Grid } from '../../src/core/types';
import { makeImage } from '../helpers';

// Fixed source in pixel coordinates, shared across all board sizes and versions.
// The lower band models a flat shirt with small near-color compression patches.
const size = 312;
const colors = { A23: [243, 213, 191], G2: [255, 202, 170], G17: [86, 64, 60], H2: [255, 255, 255], G20: [169, 64, 35] } as const;
type Code = keyof typeof colors;

function feature(x: number, y: number): Code {
  const side = x < 156 ? 102 : 210;
  const u = (x - side) / 29;
  const brow = 94 + 6 * u * u;
  if (Math.abs(u) < 1 && Math.abs(y - brow) <= 1.7) return 'G17';
  const eye = ((x - side) / 23) ** 2 + ((y - 130) / 13) ** 2;
  if (eye < 1) {
    if ((x - side + 2) ** 2 + (y - 126) ** 2 <= 11) return 'H2';
    if (Math.abs(x - side) < 6 || eye > 0.67) return 'G17';
    return 'H2';
  }
  if (Math.abs(x - 156) <= 32 && Math.abs(y - (176 - ((x - 156) / 15) ** 2)) < 1.8) return 'G20';
  if (Math.abs(Math.hypot((x - 156) / 1.05, y - 128) - 99) < 2.0) return 'G17';
  return 'A23';
}

export function portraitFixture() {
  return makeImage(size, size, (x, y) => {
    const patch = y >= 246 && ((x + Math.floor(y / 16) * 7) % 31 < 9) && y % 17 < 7;
    const code = patch ? 'G2' : feature(x + 0.5, y + 0.5);
    return [...colors[code], 255];
  });
}

export function measurePortrait(grid: Grid) {
  let dirtyFlat = 0, flat = 0, foreignEdge = 0, edges = 0, correctFeature = 0, features = 0;
  const outline = new Set<number>();
  for (let y = 0; y < grid.rows; y++) for (let x = 0; x < grid.cols; x++) {
    const code = grid.cells[y]![x]!.code;
    const cx = (x + 0.5) * size / grid.cols, cy = (y + 0.5) * size / grid.rows;
    if (code === 'G17' && Math.abs(Math.hypot((cx - 156) / 1.05, cy - 128) - 99) < 8) outline.add(y * grid.cols + x);
    const top = y * size / grid.rows;
    if (top >= 246) {
      flat++;
      if (code !== 'A23') dirtyFlat++;
      continue;
    }
    const local = new Set<Code>();
    const left = x * size / grid.cols;
    for (let sy = Math.floor(top); sy < (y + 1) * size / grid.rows; sy++) {
      for (let sx = Math.floor(left); sx < (x + 1) * size / grid.cols; sx++) local.add(feature(sx + 0.5, sy + 0.5));
    }
    if (local.size > 1) {
      edges++;
      if (!local.has(code as Code)) foreignEdge++;
    }
    const expected = feature(cx, cy);
    // Exact source-center color on brows, eyes (including highlights) and mouth.
    if (expected !== 'A23' && left >= 68 && left <= 243 && top >= 84 && top <= 184) {
      features++;
      if (code === expected) correctFeature++;
    }
  }
  const outlineCells = outline.size;
  let outlineComponents = 0;
  while (outline.size) {
    const first = outline.values().next().value!;
    const pending = [first];
    outline.delete(first);
    outlineComponents++;
    for (const cell of pending) {
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = cell % grid.cols + dx;
        if (nx < 0 || nx >= grid.cols) continue;
        const next = cell + dy * grid.cols + dx;
        if (outline.delete(next)) pending.push(next);
      }
    }
  }
  return { dirtyFlat, flat, foreignEdge, edges, correctFeature, features, outlineCells, outlineComponents, colors: grid.colorCount };
}
