import { expect, it } from 'vitest';
import {
  detailResampleToGrid, generateForBoard, generatePatternBead, resolveBoardSize, runWorkerGeneration,
  type BoardOptions, type WorkerOutboundMessage,
} from '../src';
import { convert, parseArgs } from '../cli/index';
import { makeImage } from './helpers';

const strip = makeImage(12, 8, (x, y) => x < 6 ? [46, 46, 46, 255] : [230, 210, 210, y < 2 ? 0 : 255]);

it.each(['116x116', '145x145'] as const)('fills and centers the new %s preset', board => {
  const { w, h } = resolveBoardSize(board);
  const { grid, diagnostics } = generateForBoard(strip, { board });
  expect([grid.cols, grid.rows]).toEqual([w, h]);
  expect(diagnostics?.composition?.content).toMatchObject({ width: w, height: Math.round(w * 2 / 3) });
});

it('uses the same custom rectangle in the CLI, board API and worker', async () => {
  const params: BoardOptions = { customBoard: { w: 35, h: 23 }, quality: 'less', scene: 'detailed',
    composition: { mode: 'cover' }, palette: 'mard221' };
  const { grid } = generateForBoard(strip, { ...params, board: '78x78' });
  expect([grid.cols, grid.rows]).toEqual([35, 23]);
  const messages: WorkerOutboundMessage[] = [];
  runWorkerGeneration({ type: 'generate', requestId: 'custom', img: strip, params }, undefined, m => messages.push(m));
  expect(messages[messages.length - 1]).toMatchObject({ type: 'done', grid,
    diagnostics: { resolvedScene: 'detailed', resampleMethod: 'detail' } });
  const args = parseArgs(['in.png', '-o', 'ignored.png', '--quality', 'less', '--board-size', '35x23',
    '--scene', 'detailed', '--composition', 'cover', '--palette', 'mard221']);
  args.output = '';
  expect(await convert(strip, args, async () => { throw Error('unexpected render'); })).toEqual(grid);
});

it.each([{ w: 0, h: 8 }, { w: 1, h: -4 }, { w: 8.1, h: 2 }, { w: 1024, h: 1024 }, { w: Infinity, h: 1 }])(
  'reports malformed custom sizes through the worker before allocating a grid', customBoard => {
    const messages: WorkerOutboundMessage[] = [];
    runWorkerGeneration({ type: 'generate', requestId: 'invalid', img: strip, params: { customBoard } }, undefined, m => messages.push(m));
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ type: 'error', message: expect.stringContaining('customBoard') });
  });

it('ignores transparent colors and integrates fractional alpha exactly in the detail sampler', () => {
  const sample = (hidden: number) => detailResampleToGrid(makeImage(12, 1, x => x < 3 ? [hidden, hidden, 255, 0]
    : [77, 82, 92, x < 6 ? 127 : x < 9 ? 128 : 255]), 4, 1);
  const a = sample(140);
  expect(a).toEqual(sample(0));
  expect([...a.coverage]).toEqual([0, Math.fround(127 / 255), Math.fround(128 / 255), 1]);
  expect(a.linearRgb.slice(3, 6)).toEqual(a.linearRgb.slice(9, 12));
});

it('preserves a connected pastel lip mark and leaves a single compression speck in the skin color', () => {
  const palette = [{ code: 'skin', hex: 'EADFDF' }, { code: 'lip', hex: 'D6C2C2' }];
  const image = makeImage(60, 60, (x, y) => (y === 31 && x >= 30 && x <= 33) || (x === 8 && y === 8)
    ? [214, 194, 194, 255] : [234, 223, 223, 255]);
  const { cells } = generatePatternBead(image, { scene: 'detailed', fixed: { w: 12, h: 12 }, palette });
  expect(cells[6]![6]!.code).toBe('lip');
  expect(cells.flat().filter(c => c.code === 'lip')).toHaveLength(1);
});
