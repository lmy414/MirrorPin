import { expect, it } from 'vitest';
import { areaResampleToGrid, buildPaletteCandidates, generatePatternBead, hexToRgb } from '../src';
import { selectScenePalette } from '../src/core/scene-palette';
import { makeImage } from './helpers';

const grays = [25, 58, 94, 128, 162, 201, 245].map(v => ({
  code: String(v), hex: v.toString(16).padStart(2, '0').repeat(3),
}));

it('assigns a sloped antialiased step to its actual endpoints while retaining the flat intermediate material', () => {
  const image = makeImage(196, 140, (x, y) => {
    const d = x + 0.5 - (63 + y * 0.29);
    const v = x > 141 && x < 183 && y > 27 && y < 117 ? 128
      : Math.round(25 + 220 * Math.max(0, Math.min(1, 0.5 + d / 1.25)));
    return [v, v, v, 255];
  });
  const { cells } = generatePatternBead(image, { palette: grays, scene: 'detailed', fixed: { w: 49, h: 35 } });
  let crossed = 0;
  for (let y = 1; y < 34; y++) for (let x = 0; x < 49; x++) {
    const d = (x + 0.5) * 4 - (63 + (y + 0.5) * 4 * 0.29);
    if (Math.abs(d) <= 2.55) { expect(['25', '245']).toContain(cells[y]![x]!.code); crossed++; }
    if (Math.abs(d) > 2.55 && x < 34) expect(cells[y]![x]!.code).toBe(d < 0 ? '25' : '245');
  }
  expect(crossed).toBeGreaterThan(32);
  expect(cells[12]![40]!.code).toBe('128');
});

it('ties disconnected, close material tones but retains a different hue and a separate lightness band', () => {
  const colors = ['FFFFFF', 'BAC1C7', 'C3C8CD', 'C7B8BD', '737C85'];
  const palette = colors.map(hex => ({ code: hex, hex }));
  const image = makeImage(216, 96, (x, y) => {
    const tile = Math.floor(x / 54);
    const hex = x % 54 > 7 && x % 54 < 46 && y >= 20 && y < 76 ? colors[tile + 1]! : colors[0]!;
    return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4), 16), 255];
  });
  const grid = generatePatternBead(image, { scene: 'detailed', palette, fixed: { w: 54, h: 24 },
    onDetailedResult({ samples }) { expect(samples.structure?.mergedRegions).toBeGreaterThan(0); } });
  const centers = [6, 20, 34, 47].map(x => grid.cells[12]![x]!.code);
  expect(centers[0]).toBe(centers[1]);
  expect(new Set(centers).size).toBe(3);
  expect(grid.cells[0]!.every(cell => cell.code === 'FFFFFF')).toBe(true);
});

it('grid-fits a sub-bead strand crossing a white field without an extra parallel edge', () => {
  const image = makeImage(216, 108, (x, y) => {
    const distance = Math.abs(y + 0.5 - (38 + 0.15 * x));
    const v = Math.round(245 - 190 * Math.min(1, Math.max(0, 1.5 - distance)));
    return [v, v, v, 255];
  });
  const grid = generatePatternBead(image, { scene: 'detailed', palette: grays, fixed: { w: 36, h: 18 } });
  const ys = Array.from({ length: 30 }, (_, i) => grid.cells.flatMap((row, y) => row[i + 3]!.code !== '245' ? [y] : []));
  for (const y of ys) expect(y).toHaveLength(1);
  expect(ys.every((ys0, i) => !i || Math.abs(ys0[0]! - ys[i - 1]![0]!) <= 1)).toBe(true);
});

it('merges two low-use near-white physical swatches and keeps a distinct one-bead accent', () => {
  const palette = ['FFFFFF', 'EEE9EA', 'F1EDED', '56576A'].map(hex => ({ hex, code: hex }));
  const image = makeImage(30, 1, x => {
    const { r, g, b } = hexToRgb(palette[x < 23 ? 0 : x < 27 ? 1 : x < 29 ? 2 : 3]!.hex);
    return [r, g, b, 255];
  });
  const samples = areaResampleToGrid(image, 30, 1);
  samples.structure = { analysisWidth: 30, analysisHeight: 1, sourceRegions: 4, accentCells: 1, materialTones: 4 };
  const candidates = buildPaletteCandidates(samples, palette, 4);
  expect(selectScenePalette(samples, candidates, palette, 16, 0).map(s => s.code)).toEqual(['FFFFFF', 'EEE9EA', '56576A']);
});
