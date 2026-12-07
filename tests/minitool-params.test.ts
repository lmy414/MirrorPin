import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SCENE,
  resolveQualityProfile,
  resolveSceneProfile,
} from '../src/product-profiles';
import { resolveComposition } from '../src/core/composition';
import { BOARD_PRESETS, MAX_CUSTOM_BOARD_CELLS } from '../src/board-presets';
import type { TopLevelOptions } from '../src/board';

function runMinitoolHarness(options: {
  radios?: Record<string, string>;
  values?: Record<string, string>;
  dither?: boolean;
  removeBg?: boolean;
} = {}) {
  const handlers = new Map<string, (event?: unknown) => unknown>();
  const ariaChecked = new Map<string, string>();
  const radios = options.radios ?? {};
  const values = options.values ?? {};
  let params: TopLevelOptions | undefined;
  const source = readFileSync(new URL('../minitool/assets/main.js', import.meta.url), 'utf8');

  const makeMockEl = (selector: string) => ({
    value: values[selector] ?? (selector === '#palette-select' ? 'mard221' : selector === '#smooth-select' || selector === '#scale-select' ? 'auto' : ''),
    dataset: {},
    style: {},
    hidden: false,
    disabled: false,
    textContent: '',
    innerHTML: '',
    width: 100,
    height: 100,
    options: [],
    classList: { add() {}, remove() {}, toggle() {} },
    querySelector: () => null,
    replaceChildren() {},
    appendChild() {},
    getContext: () => ({
      clearRect() {},
      drawImage() {},
      fillRect() {},
      strokeRect() {},
      save() {},
      restore() {},
      beginPath() {},
      rect() {},
      fill() {},
      moveTo() {},
      lineTo() {},
      stroke() {},
      setLineDash() {},
      getImageData: () => ({ data: new Uint8ClampedArray([0, 0, 0, 255]) }),
    }),
    getAttribute: () => ariaChecked.get(selector) ?? 'false',
    setAttribute: (_name: string, value: string) => ariaChecked.set(selector, value),
    addEventListener: (type: string, handler: (event?: unknown) => unknown) => handlers.set(`${selector}:${type}`, handler),
  });

  runInNewContext(source, {
    window: {
      MirrorPinAlgo: {
        ALGORITHM_VERSION: '0.6.0',
        DEFAULT_SCENE,
        BOARD_PRESETS,
        MAX_CUSTOM_BOARD_CELLS,
        resolveQualityProfile,
        resolveSceneProfile,
        resolveComposition,
      },
    },
    document: {
      querySelector: (selector: string) => {
        const radioMatch = /^input\[name="([^"]+)"\]:checked$/.exec(selector);
        if (radioMatch) {
          const name = radioMatch[1]!;
          return name in radios ? { value: radios[name] } : null;
        }
        return makeMockEl(selector);
      },
      querySelectorAll: () => [],
      createElement: () => makeMockEl('dynamic'),
    },
    URL: { createObjectURL: () => 'blob:preview', revokeObjectURL() {} },
    requestAnimationFrame: (callback: () => void) => callback(),
    createImageBitmap: async () => ({ width: 200, height: 400, close() {} }),
    Worker: class {
      onmessage?: (event: unknown) => void;
      postMessage(message: { requestId: string; params: TopLevelOptions }) {
        params = message.params;
        this.onmessage?.({ data: { type: 'cancelled', requestId: message.requestId } });
      }
      terminate() {}
    },
  });

  return {
    async triggerGenerate() {
      handlers.get('#upload-input:change')!({ target: { files: [{ type: 'image/png', name: 'test.png' }] } });
      await Promise.resolve();
      if (options.dither) handlers.get('#dither-toggle:click')!();
      if (options.removeBg) handlers.get('#remove-bg-toggle:click')!();
      await handlers.get('#generate-cta:click')!();
      return params;
    },
  };
}

describe('Minitool generation parameters', () => {
  it.each([false, true])('posts compatible worker options with dithering set to %s', async (dither) => {
    const harness = runMinitoolHarness({ dither });
    const params = await harness.triggerGenerate();
    expect(params?.advanced).toMatchObject({ dither, spatial: { enabled: !dither } });
  });

  it('defaults to illustration scene and contain composition without overriding scene sampler', async () => {
    const harness = runMinitoolHarness();
    const params = await harness.triggerGenerate();
    expect(params?.board).toBe('78x78');
    expect(params?.palette).toBe('mard221');
    expect(params?.scene).toBe('illustration');
    expect(params?.quality).toBe('standard');
    expect(params?.composition).toEqual({ mode: 'contain' });
    expect(params?.minBeads).toBeUndefined();
    expect(params?.advanced?.scale).toBeUndefined();
    expect(params?.advanced?.smooth).toBeUndefined();
    expect(params?.advanced?.maxColors).toBeUndefined();
  });

  it('forwards explicit scene, cover mode, and user advanced overrides only when set', async () => {
    const harness = runMinitoolHarness({
      radios: {
        board: '104x104',
        scene: 'cartoon',
        complexity: 'less',
        'composition-mode': 'cover',
      },
      values: {
        '#palette-select': 'mard291',
        '#smooth-select': 'guided',
        '#scale-select': 'dpid',
        '#max-colors': '0',
        '#min-beads': '6',
      },
      removeBg: true,
    });
    const params = await harness.triggerGenerate();
    expect(params).toMatchObject({
      board: '104x104',
      palette: 'mard291',
      scene: 'cartoon',
      quality: 'less',
      minBeads: 6,
      removeBg: true,
      composition: { mode: 'cover' },
      advanced: {
        smooth: 'guided',
        scale: 'dpid',
        maxColors: 0,
        dither: false,
        spatial: { enabled: true },
      },
    });
  });

  it('supports rich color mode by lifting scene color cap and softening spatial smoothness', async () => {
    const harness = runMinitoolHarness({
      radios: { complexity: 'rich', scene: 'illustration' },
    });
    const params = await harness.triggerGenerate();
    expect(params?.quality).toBe('standard');
    expect(params?.advanced?.maxColors).toBe(0);
    expect(params?.advanced?.spatial?.smoothness).toBeLessThan(1.5);
    expect(params?.advanced?.scale).toBeUndefined();
  });

  it('supports custom board dimensions and detailed scene presets', async () => {
    const harness = runMinitoolHarness({
      radios: { board: 'custom', scene: 'detailed', complexity: 'standard' },
      values: { '#custom-board-w': '87', '#custom-board-h': '116' },
    });
    const params = await harness.triggerGenerate();
    expect(params?.board).toBeUndefined();
    expect(params?.customBoard).toEqual({ w: 87, h: 116 });
    expect(params?.scene).toBe('detailed');
    expect(params?.advanced?.scale).toBeUndefined();
  });

  it('supports new 116x116 and 145x145 board presets', async () => {
    const harness = runMinitoolHarness({
      radios: { board: '116x116', scene: 'illustration' },
    });
    const params = await harness.triggerGenerate();
    expect(params?.board).toBe('116x116');
    expect(params?.customBoard).toBeUndefined();
  });

  it('keeps minitool HTML self-contained without external links', () => {
    const html = readFileSync(new URL('../minitool/index.html', import.meta.url), 'utf8');
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).toContain('name="composition-mode"');
    expect(html).toContain('name="scene"');
    expect(html).toContain('value="detailed"');
    expect(html).toContain('value="116x116"');
    expect(html).toContain('value="145x145"');
    expect(html).toContain('id="custom-board-w"');
    expect(html).toContain('id="crop-canvas"');
    expect(html).toContain('id="view-tab-compare"');
  });
});
