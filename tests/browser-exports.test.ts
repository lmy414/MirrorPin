import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { build as buildPackage } from 'tsup';
import { expect, it } from 'vitest';
import packageJson from '../package.json';

it('bundles the published browser subpath without sharp or Node imports', async () => {
  const root = resolve(import.meta.dirname, '..');
  const fixture = await mkdtemp(join(tmpdir(), 'mirrorpin-browser-'));
  try {
    await buildPackage({ config: resolve(root, 'tsup.config.ts'), outDir: join(fixture, 'dist'), dts: false, silent: true });
    await writeFile(join(fixture, 'package.json'), JSON.stringify(packageJson));

    const bundle = await build({
      stdin: { contents: "export * from 'mirrorpin-core/browser'", resolveDir: fixture },
      nodePaths: [join(root, 'node_modules')],
      bundle: true,
      format: 'esm',
      platform: 'browser',
      write: false,
      metafile: true,
    });
    const [output] = Object.values(bundle.metafile.outputs);
    expect(output?.imports).toEqual([]);
    expect(output?.exports).toEqual(expect.arrayContaining(['generateForBoard', 'renderPatternImage', 'countGridMaterials']));
    expect(output?.exports).not.toContain('renderPatternPng');
    expect(bundle.outputFiles[0]?.text).not.toMatch(/\bsharp\b/);

    const rootEntry = await readFile(join(fixture, packageJson.exports['.'].import), 'utf8');
    expect(rootEntry).toMatch(/\brenderPatternPng\b/);
    expect(rootEntry).toMatch(/\brenderPatternSvg\b/);
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
}, 15_000);
