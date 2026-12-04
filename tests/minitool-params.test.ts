import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { resolveQualityProfile } from '../src/product-profiles';
import type { TopLevelOptions } from '../src/board';

describe('Minitool generation parameters', () => {
  it.each([false, true])('posts compatible worker options with dithering set to %s', async (dither) => {
    const handlers = new Map<string, (event?: unknown) => unknown>();
    const ariaChecked = new Map<string, string>();
    let params: TopLevelOptions | undefined;
    const source = readFileSync(new URL('../minitool/assets/main.js', import.meta.url), 'utf8');
    runInNewContext(source, {
      window: { MirrorPinAlgo: { resolveQualityProfile } },
      document: {
        querySelector: (selector: string) => selector.startsWith('input[') ? null : ({
          value: selector === '#palette-select' ? 'mard221' : '',
          dataset: {},
          classList: { add() {}, toggle() {} },
          getAttribute: () => ariaChecked.get(selector) ?? 'false',
          setAttribute: (_name: string, value: string) => ariaChecked.set(selector, value),
          addEventListener: (type: string, handler: (event?: unknown) => unknown) => handlers.set(`${selector}:${type}`, handler),
        }),
        querySelectorAll: () => [],
        createElement: () => ({ getContext: () => ({
          drawImage() {},
          getImageData: () => ({ data: new Uint8ClampedArray([0, 0, 0, 255]) }),
        }) }),
      },
      URL: { createObjectURL: () => 'blob:preview' },
      requestAnimationFrame: (callback: () => void) => callback(),
      createImageBitmap: async () => ({ width: 1, height: 1, close() {} }),
      Worker: class {
        onmessage?: (event: unknown) => void;
        postMessage(message: { requestId: string; params: TopLevelOptions }) {
          params = message.params;
          this.onmessage?.({ data: { type: 'cancelled', requestId: message.requestId } });
        }
        terminate() {}
      },
    });
    handlers.get('#upload-input:change')!({ target: { files: [{ type: 'image/png', name: 'test.png' }] } });
    if (dither) handlers.get('#dither-toggle:click')!();
    await handlers.get('#generate-cta:click')!();
    expect(params?.advanced).toMatchObject({ dither, spatial: { enabled: !dither } });
  });
});
