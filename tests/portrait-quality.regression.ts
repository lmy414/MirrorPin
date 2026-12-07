import { expect, it } from 'vitest';
import { generateForBoard, generatePatternBead, type BoardSpec } from '../src';
import { makeImage } from './helpers';
import { measurePortrait, portraitFixture } from './fixtures/portrait';

const boards = [[52, '52x52'], [78, '78x78'], [104, '104x104']] as const;

it.each(boards)('keeps both ends of a 9:16 portrait on a %i-cell board', (size, board) => {
  const img = makeImage(72, 128, (_x, y) => y < 12 ? [255, 0, 0, 255] : y >= 116 ? [0, 0, 255, 255] : [245, 219, 185, 255]);
  const { grid, mode } = generateForBoard(img, { board });
  const cover = generateForBoard(img, { board, composition: { mode: 'cover' } });
  const mid = size / 2;
  expect(mode).toBe('auto-fit');
  expect(grid.cells[0]![mid]!.code).not.toBe(grid.cells[mid]![mid]!.code);
  expect(grid.cells[size - 1]![mid]!.code).not.toBe(grid.cells[mid]![mid]!.code);
  expect(grid.colorCount).toBe(3);
  expect(grid.cells.every(row => row.filter(c => !c.external).length === Math.round(size * 9 / 16))).toBe(true);
  expect(cover.grid.cells.flat().every(c => !c.external)).toBe(true);
  expect(cover.grid.colorCount).toBe(1);
});

// Ground truth comes from source geometry, independent of the generator's
// sampled colors. The three denominators include all eligible board cells.
it.each(boards)('quantizes facial details, step edges and flat patches at %i cells', (_size, board: BoardSpec) => {
  const result = generateForBoard(portraitFixture(), { board });
  const m = measurePortrait(result.grid);
  expect(m.flat).toBeGreaterThan(500);
  expect(m.edges).toBeGreaterThan(250);
  expect(m.features).toBeGreaterThan(65);
  expect(m.dirtyFlat / m.flat).toBeLessThan(0.005);
  expect(m.foreignEdge / m.edges).toBeLessThan(0.02);
  expect(m.correctFeature / m.features).toBeGreaterThan(0.85);
  expect(m.outlineCells).toBeGreaterThan(_size * 1.7);
  expect(m.outlineComponents).toBe(1);
  expect(m.colors).toBe(4);
});

it.each([false, true])('connects a light or dark stroke straddling a row boundary (inverted=%s)', inverted => {
  const palette = [{ code: 'dark', hex: '191919' }, { code: 'light', hex: 'EEEEEE' }];
  const img = makeImage(144, 72, (x, y) => {
    const stroke = x >= 12 && x < 132 && (y === 35 || y === 36);
    const value = stroke !== inverted ? 25 : 238;
    return [value, value, value, 255];
  });
  const { cells } = generatePatternBead(img, { palette, fixed: { w: 24, h: 12 }, scene: 'illustration' });
  const stroke = inverted ? 'light' : 'dark';
  for (let x = 2; x < 22; x++) {
    const column = cells.filter(row => row[x]!.code === stroke);
    // Endpoints carry less longitudinal support.
    if (x > 2 && x < 21) expect(column.length).toBe(1);
    else expect(column.length).toBeLessThanOrEqual(1);
  }
  expect(cells.flat().filter(c => c.code === stroke).length).toBeLessThanOrEqual(20);
});
