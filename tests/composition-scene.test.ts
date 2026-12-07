import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SCENE, resolveQualityProfile, resolveSceneProfile, resolveComposition, generateForBoard, generatePatternBead,
  contourResampleToGrid, MARD221, MARD291, type BoardOptions, type PipelineDiagnostics, type WorkerOutboundMessage,
  runWorkerGeneration,
} from '../src';
import { convert, parseArgs } from '../cli/index';
import { resolveComposition as miniPreview, SCENE_PROFILES } from '../minitool/entry';
import { makeImage } from './helpers';

describe('board framing and scene contracts', () => {
  it.each([[3, 4, 39, 52, 6, 0], [9, 16, 29, 52, 11, 0], [4, 3, 52, 39, 0, 6], [1, 900, 1, 52, 25, 0]])(
    'centers the complete %i×%i source', (w, h, width, height, x, y) => {
      expect(miniPreview(w, h, 52, 52)).toEqual({
        mode: 'contain', source: { x: 0, y: 0, width: w, height: h }, content: { x, y, width, height },
      });
    });

  it('applies a manual rectangle in decoded pixels before flood and ignores legacy trim/fill', () => {
    const crop = { x: 7, y: 4, width: 12, height: 18 };
    const inner = makeImage(12, 18, (x, y) => x < 3 || y < 2 ? [20, 50, 119, 255] : [255, 244, 250, 255]);
    const image = makeImage(23, 26, (x, y) => {
      const i = ((y - 4) * 12 + x - 7) * 4;
      return x >= 7 && x < 19 && y >= 4 && y < 22
        ? [inner.data[i]!, inner.data[i + 1]!, inner.data[i + 2]!, inner.data[i + 3]!] : [230, 0, 0, 255];
    });
    for (const mode of ['contain', 'cover'] as const) {
      const diagnostics: Partial<PipelineDiagnostics> = {};
      const opts = { fixed: { w: 11, h: 7 }, scene: DEFAULT_SCENE, removeBg: 'flood' as const };
      const actual = generatePatternBead(image, { ...opts, composition: { mode, crop }, cropToSubject: true, fill: true, diagnostics });
      expect(actual).toEqual(generatePatternBead(inner, { ...opts, composition: { mode } }));
      expect(diagnostics.composition).toEqual(resolveComposition(23, 26, 11, 7, { mode, crop }));
      if (mode === 'cover') expect(diagnostics.composition?.source).toEqual({ x: 7, y: 9, width: 12, height: 8 });
    }
  });

  it('rejects out-of-bounds, fractional and empty crops in the worker error channel', () => {
    const img = makeImage(20, 20, () => [0, 0, 0, 255]);
    for (const crop of [{ x: -1, y: 0, width: 1, height: 1 }, { x: 0.5, y: 0, width: 1, height: 1 },
      { x: 10, y: 0, width: 11, height: 2 }, { x: 0, y: 0, width: 0, height: 1 }]) {
      const messages: WorkerOutboundMessage[] = [];
      runWorkerGeneration({ type: 'generate', requestId: 'crop', img, params: { board: '52x52', composition: { mode: 'contain', crop } } },
        undefined, value => messages.push(value));
      expect(messages[messages.length - 1]).toMatchObject({ type: 'error', requestId: 'crop', message: expect.stringMatching(/crop/) });
    }
  });

  it('preserves holes, subthreshold coverage and straight RGB in contour sampling', () => {
    const source = (hidden: number) => makeImage(8, 2, (x) => x < 2 ? [hidden, 0, 255, 0] :
      x < 4 ? [30, 100, 200, 100] : x < 6 ? [30, 100, 200, 128] : [30, 100, 200, 255]);
    const a = contourResampleToGrid(source(255), 4, 1);
    expect(a).toEqual(contourResampleToGrid(source(0), 4, 1));
    expect([...a.coverage]).toEqual([0, Math.fround(100 / 255), Math.fround(128 / 255), 1]);
    expect(a.linearRgb.slice(6, 9)).toEqual(a.linearRgb.slice(9));
  });

  it('combines scene defaults and explicit quality settings through the real worker', () => {
    const img = makeImage(38, 29, (x,y) => [x * 7, y * 9, (x * 3 + y * 7) % 256, 255]);
    expect(Object.keys(SCENE_PROFILES)).toEqual(['illustration', 'cartoon', 'photo', 'detailed']);
    expect(() => resolveSceneProfile('bogus' as never)).toThrow(/场景/);
    for (const scene of ['cartoon', 'photo'] as const) {
      const options: BoardOptions = { scene, board: '52x52', palette: 'mard291', composition: { mode: 'cover' }, advanced: { maxColors: 6, spatial: { cleanupMaxSize: 0 } } };
      const messages: WorkerOutboundMessage[] = [];
      runWorkerGeneration({ type: 'generate', requestId: scene, img, params: options }, undefined, m => messages.push(m));
      const done = messages[messages.length - 1];
      expect(done?.type).toBe('done');
      if (done?.type !== 'done') throw new Error('missing result');
      expect(done.diagnostics).toMatchObject({ scene, resampleMethod: resolveSceneProfile(scene).scale, composition: { mode: 'cover' } });
      expect(done.grid).toEqual(generateForBoard(img, options).grid);
      expect(done.grid.colorCount).toBeLessThanOrEqual(6);
      expect(done.grid.cells.flat().every(c => MARD291.some(s => s.code === c.code))).toBe(true);
    }
  });

  it('keeps detailed labels in the original palette after material reduction', () => {
    const img = makeImage(16, 12, (x, y) => [x * 17, y * 21, 40, 255]);
    let codes: string[] = [];
    const grid = generatePatternBead(img, { scene: 'cartoon', maxColors: 4, palette: MARD221, maxSide: 14,
      onDetailedResult({ finalLabels, palette }) {
        expect(palette).toEqual(MARD221);
        codes = [...finalLabels].map(i => palette[i]!.code);
      } });
    expect(codes).toEqual(grid.cells.flat().map(c => c.code));
  });

  it('tightens material limits within each scene and retains advanced overrides', () => {
    for (const scene of ['illustration', 'cartoon', 'photo', 'detailed'] as const) {
      const caps = (['standard', 'less', 'minimal'] as const).map(quality => resolveQualityProfile(quality, scene).advanced!.maxColors!);
      expect(caps[0]).toBe(resolveSceneProfile(scene).maxColors);
      expect(caps[2]!).toBeLessThan(caps[1]!);
      expect(caps[1]!).toBeLessThan(caps[0]!);
    }
    const img = makeImage(26, 26, (x, y) => [x * 10, y * 10, (x * 9 + y * 7) % 256, 255]);
    const opts = { board: '52x52', scene: 'cartoon', quality: 'minimal' } as const;
    const minCap = resolveQualityProfile('minimal', 'cartoon').advanced!.maxColors!;
    expect(generateForBoard(img, opts).grid.colorCount).toBeLessThanOrEqual(minCap);
    const overridden = generateForBoard(img, { ...opts, minBeads: 0, advanced: { maxColors: minCap + 8 } });
    expect(overridden.grid.colorCount).toBeGreaterThan(minCap);
    expect(overridden.grid.colorCount).toBeLessThanOrEqual(minCap + 8);
  });

  it('exposes fixed boards, crop and scene in the CLI, with independent flag order', async () => {
    const img = makeImage(10, 16, (x, y) => [x * 22, y * 14, 100, 255]);
    const args = parseArgs(['in.png', '-o', 'ignored.png', '--scale', 'contour', '--crop-rect', '1,2,8,13',
      '--scene', 'photo', '--composition', 'contain', '--board-size', '52x52', '--palette', 'mard221']);
    args.output = '';
    const result = await convert(img, args, async () => { throw new Error('unexpected render'); });
    expect(result).toEqual(generateForBoard(img, { board: '52x52', palette: 'mard221', scene: 'photo',
      composition: { mode: 'contain', crop: { x: 1, y: 2, width: 8, height: 13 } }, advanced: { scale: 'contour' } }).grid);
  });
});
