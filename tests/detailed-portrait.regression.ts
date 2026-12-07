import { readFileSync } from 'node:fs';
import { PNG } from 'pngjs';
import { expect, it } from 'vitest';
import { generateForBoard, hexToRgb } from '../src';
import { makeImage } from './helpers';

// Continuous narrow locks, a square catchlight inside a dark eye and a
// white background. Geometry is fixed in source coordinates at all sizes.
const size = 288;
const center = { x: 143, y: 154 };
const sample = makeImage(size, size, (x, y) => {
  if (x < 45 || x >= 245 || y < 15) return [255, 255, 255, 255];
  const d = Math.max(Math.abs(x - center.x), Math.abs(y - center.y));
  if (d === 2) return [213, 211, 212, 255];
  if (d < 11) return [29, 27, 30, 255];
  const v = Math.round(71 + 12 * Math.cos((x + 4 * Math.sin(y / 21)) * Math.PI / 9) + 10 * Math.sin(y / 12));
  return [v + 2, v, v + 4, 255];
});

for (const palette of ['mard221', 'mard291'] as const) {
  it.each(['52x52', '78x78', '104x104'] as const)('retains a dark surround, catchlight, and shaded locks on %s ' + palette, board => {
    const { grid, diagnostics } = generateForBoard(sample, { board, palette });
    expect(diagnostics?.resampleMethod).toBe('detail');
    if (palette === 'mard221') expect(diagnostics?.neutralToneGap).toMatchObject({ pivotCode: 'H5', darkerCode: 'H6' });
    if (diagnostics?.neutralToneGap) expect(Math.max(diagnostics.neutralToneGap.upperGap, diagnostics.neutralToneGap.lowerGap)).toBeGreaterThanOrEqual(32);
    const side = grid.cols;
    const at = (x: number, y: number) => hexToRgb(grid.cells[y]![x]!.hex).g;
    const cell = (v: number) => Math.floor(v * side / size);
    const eye: number[] = [];
    for (let y = cell(center.y - 2); y <= cell(center.y + 2); y++)
      for (let x = cell(center.x - 2); x <= cell(center.x + 2); x++) eye.push(at(x, y));
    expect(Math.max(...eye)).toBeGreaterThan(155);
    expect(at(cell(center.x - 7), cell(center.y))).toBeLessThan(80);
    let ridge = 0, trough = 0, ridges = 0, troughs = 0;
    for (let y = cell(34); y < cell(110); y++) for (let x = cell(62); x < cell(225); x++) {
      const sx = (x + 0.5) * size / side, sy = (y + 0.5) * size / side;
      const phase = Math.cos((sx + 4 * Math.sin(sy / 21)) * Math.PI / 9);
      if (phase > 0.7) { ridge += at(x, y); ridges++; }
      if (phase < -0.7) { trough += at(x, y); troughs++; }
    }
    expect(ridge / ridges - trough / troughs).toBeGreaterThan(13);
    expect(grid.cells.every(row => row.slice(0, cell(40)).every(c => c.code === 'H2'))).toBe(true);
  });
}

it('keeps the actual Q13 sticker on its contour path, cell for cell', () => {
  const png = PNG.sync.read(readFileSync(new URL('../docs/assets/q13-source.png', import.meta.url)));
  const image = { width: png.width, height: png.height, data: new Uint8ClampedArray(png.data) };
  const options = { board: '78x78', palette: 'mard221' } as const;
  const auto = generateForBoard(image, options);
  expect(auto.diagnostics?.resampleMethod).toBe('contour');
  expect(auto.grid).toEqual(generateForBoard(image, { ...options, advanced: { scale: 'contour' } }).grid);
}, 30_000);
