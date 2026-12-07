import { expect, it } from 'vitest';
import { areaResampleToGrid, generateForBoard, type Grid, type StructureDiagnostics } from '../src';
import { alignSourceMotifs } from '../src/core/pixel-motifs';
import { makeImage } from './helpers';

const marks = [
  { x: 38.2, y: 32.1, flipped: false },
  { x: 91.4, y: 48.7, flipped: true },
  { x: 147.5, y: 33.8, flipped: false },
];
const colors = [[239, 216, 206], [32, 32, 39], [248, 245, 243], [81, 114, 137], [55, 48, 52], [255, 255, 255]] as const;
type Mask = 'none' | 'half' | 'large';
function colorAt(x: number, y: number, count: number, mask: Mask) {
  for (let i = 0; i < count; i++) {
    const m = marks[i]!, scale = i === 1 && mask === 'large' ? 1.55 : 1;
    const u = (x - m.x) * (m.flipped ? -1 : 1) / scale, v = (y - m.y) / scale;
    if (mask === 'half' && i === 1 && u > -0.5 && u < 17 && v > -13 && v < 10) return 4;
    const eye = (u / 12) ** 2 + (v / 8) ** 2;
    if (eye >= 1) continue;
    if (eye > 0.61) return 1;
    if ((u + 2.4) ** 2 + (v + 1.7) ** 2 < 2.15 ** 2) return 5;
    if ((u + 1) ** 2 + v * v < 3 ** 2) return 1;
    if ((u + 1) ** 2 + v * v < 5.2 ** 2) return 3;
    return 2;
  }
  return 0;
}
function drawing(count: number, mask: Mask = 'none') {
  return makeImage(186, 84, (x, y) => {
    const sums = [0, 0, 0];
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
      const c = colors[colorAt(x + (i + 0.5) / 4, y + (j + 0.5) / 4, count, mask)]!;
      for (let k = 0; k < 3; k++) sums[k]! += c[k]!;
    }
    return [sums[0]! / 16, sums[1]! / 16, sums[2]! / 16, 255];
  });
}
const options = { customBoard: { w: 62, h: 28 }, palette: 'mard221' } as const;
function patch(grid: Grid, which: number) {
  const m = marks[which]!, result: string[] = [];
  for (let y = -3; y <= 3; y++) for (let x = -4; x <= 4; x++) {
    result.push(grid.cells[Math.floor(m.y / 3) + y]![Math.floor(m.x / 3) + (m.flipped ? -x : x)]!.code);
  }
  return result;
}

it.each(['detailed', 'illustration'] as const)('grid-fits translated and mirrored motifs together at different sub-bead phases (%s)', scene => {
  // Independent center sampling of even the analytic, noise-free source disagrees.
  const naive = marks.map(m => Array.from({ length: 45 }, (_, p) => colorAt(
    (Math.floor(m.x / 3) + 0.5 + (p % 9 - 4) * (m.flipped ? -1 : 1)) * 3,
    (Math.floor(m.y / 3) + 0.5 + Math.floor(p / 9) - 2) * 3, 3, 'none')));
  expect(naive[1]!.filter((c, i) => c !== naive[0]![i]).length).toBeGreaterThan(3);
  const { grid, diagnostics } = generateForBoard(drawing(3), { ...options, scene });
  const structure: StructureDiagnostics | undefined = diagnostics?.structure;
  expect(structure?.motifs?.some(m => m.instances.length === 3 && m.instances.some(v => v.mirrored))).toBe(true);
  const canonical = patch(grid, 0);
  expect(new Set(canonical).size).toBeGreaterThanOrEqual(4);
  const glints = canonical.flatMap((code, p) => code === 'H2' ? [p] : []);
  expect(glints.length).toBeGreaterThan(0);
  expect(glints.length).toBeLessThanOrEqual(Math.ceil(Math.PI * 2.15 ** 2 / 9));
  for (const p of glints) {
    expect(p % 9).toBeGreaterThanOrEqual(2);
    expect(p % 9).toBeLessThanOrEqual(4);
    expect(Math.floor(p / 9)).toBeGreaterThanOrEqual(2);
    expect(Math.floor(p / 9)).toBeLessThanOrEqual(3);
  }
  expect(patch(grid, 1)).toEqual(canonical);
  expect(patch(grid, 2)).toEqual(canonical);
});

it('preserves a shared motif through scene color reduction and a material budget', () => {
  const r = generateForBoard(drawing(3), { ...options, scene: 'detailed', quality: 'less',
    minBeads: 6, advanced: { maxColors: 4 } });
  expect(r.grid.colorCount).toBeLessThanOrEqual(4);
  expect(patch(r.grid, 0)).toEqual(patch(r.grid, 1));
  expect(patch(r.grid, 0)).toEqual(patch(r.grid, 2));
});

it('rejects a broken rim even when its bounding box and center still coincide', () => {
  const image = makeImage(132, 66, (x, y) => {
    const right = x > 64, u = x - (right ? 90 : 36), v = y - 31, radius = Math.max(Math.abs(u), Math.abs(v));
    const rim = radius >= 3 && radius <= 5 && !(right && u < 0 && v <= 0);
    const value = rim ? 206 : 35;
    return [value, value, value, 255];
  });
  const samples = areaResampleToGrid(image, 44, 22), before = structuredClone(samples);
  const stats = alignSourceMotifs(image, new Float32Array(image.width * image.height).fill(1), samples);
  expect(stats.canonicalGroups).toBe(0);
  expect(samples).toEqual(before);
});

it('leaves the covered eye exactly as independently sampled', () => {
  const image = drawing(2, 'half');
  const independent = areaResampleToGrid(image, 62, 28);
  const before = structuredClone(independent);
  const result = alignSourceMotifs(image, new Float32Array(image.width * image.height).fill(1), independent);
  expect(result.canonicalCells).toBe(0);
  expect(independent).toEqual(before);
  const both = generateForBoard(image, { ...options, scene: 'detailed' });
  expect(both.diagnostics?.structure?.canonicalGroups).toBe(0);
  const cover = both.grid.cells[16]![28]!.code;
  for (let y = 13; y <= 18; y++) for (let x = 26; x <= 29; x++) expect(both.grid.cells[y]![x]!.code).toBe(cover);
  expect(patch(both.grid, 1)).not.toEqual(patch(both.grid, 0));
});

it('rejects an otherwise identical motif at a different scale', () => {
  const r = generateForBoard(drawing(2, 'large'), { ...options, scene: 'detailed' });
  expect(r.diagnostics?.structure?.canonicalGroups).toBe(0);
});
