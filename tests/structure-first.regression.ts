import { expect, it } from 'vitest';
import { areaResampleToGrid, detailResampleToGrid, generateForBoard, generatePatternBead, MARD221 } from '../src';
import { makeImage } from './helpers';

// Ground truth is an analytic curve over a noisy neutral field. The motif is
// intentionally unlike the portrait: its location and bend change with x.
const size = 260;
const center = (x: number) => 124 + 24 * Math.sin(x / 39);
const ribbon = makeImage(size, size, (x, y) => {
  const noise = ((x * 43 + y * 71 + x * y * 13) % 19) - 9;
  const onBand = Math.abs(y - center(x)) <= 7;
  const v = (onBand ? 108 : 57) + noise;
  return [v, v, v + 2, 255];
});

it.each(['52x52', '78x78', '104x104'] as const)('keeps a curved highlight connected and a textured surround flat on %s', board => {
  const { grid, diagnostics } = generateForBoard(ribbon, { board, scene: 'detailed', palette: 'mard221' });
  const n = grid.cols, step = size / n;
  expect(diagnostics?.structure?.sourceRegions).toBeGreaterThan(1);
  const surround = grid.cells[0]![0]!.code;
  const near = new Set<number>();
  let flat = 0, errors = 0;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const distance = Math.abs((y + 0.5) * step - center((x + 0.5) * step));
    if (distance > 12) { flat++; errors += Number(grid.cells[y]![x]!.code !== surround); }
    else if (grid.cells[y]![x]!.code !== surround) near.add(y * n + x);
  }
  expect(errors / flat).toBeLessThan(0.008);
  // One eight-connected highlight must reach both ends of the image.
  const queue = [...near].filter(p => p % n === 0);
  const visited = new Set(queue);
  for (let i = 0; i < queue.length; i++) {
    const p = queue[i]!, px = p % n, py = Math.floor(p / n);
    for (let y = Math.max(0, py - 1); y <= Math.min(n - 1, py + 1); y++) {
      for (let x = Math.max(0, px - 1); x <= Math.min(n - 1, px + 1); x++) {
        const q = y * n + x;
        if (near.has(q) && !visited.has(q)) { queue.push(q); visited.add(q); }
      }
    }
  }
  expect(queue.some(p => p % n === n - 1)).toBe(true);
  expect(visited.size / near.size).toBeGreaterThan(0.97);
});

it('preserves one material per source region through optimization and a tight material budget', () => {
  const palette = MARD221;
  let groups = 0;
  generatePatternBead(ribbon, { scene: 'detailed', palette, fixed: { w: 59, h: 41 }, maxColors: 3, minBeads: 5,
    spatial: { smoothness: 3, cleanupConfidence: 1 }, onDetailedResult({ samples, finalLabels }) {
      const material = new Map<number, number>();
      expect(samples.regionIds?.length).toBe(59 * 41);
      for (let p = 0; p < finalLabels.length; p++) {
        if (samples.coverage[p]! < 0.5) { expect(finalLabels[p]).toBe(-1); continue; }
        const id = samples.regionIds![p]!, label = finalLabels[p]!;
        if (material.has(id)) expect(label).toBe(material.get(id));
        else material.set(id, label);
      }
      groups = material.size;
      expect(new Set(material.values()).size).toBeLessThanOrEqual(3);
    } });
  expect(groups).toBeGreaterThan(1);
});

it('preserves fractional alpha and ignores hidden colors after bounding the analysis resolution', () => {
  const source = (hidden: number) => makeImage(613, 217, (x, y) => {
    const alpha = (x * 7 + y * 3) % 12 ? (x * y) % 256 : 0;
    return alpha ? [46, 90, 100, alpha] : [hidden, 0, 255, 0];
  });
  const first = source(17);
  const detail = detailResampleToGrid(first, 65, 43);
  const area = areaResampleToGrid(first, 65, 43);
  expect(detail).toEqual(detailResampleToGrid(source(210), 65, 43));
  let maxError = 0;
  for (let i = 0; i < area.coverage.length; i++) maxError = Math.max(maxError, Math.abs(area.coverage[i]! - detail.coverage[i]!));
  expect(maxError).toBeLessThan(1e-6);
  expect(detail.structure?.analysisWidth).toBeLessThan(first.width);
});
