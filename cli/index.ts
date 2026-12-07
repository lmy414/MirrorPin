// MirrorPin CLI：图片 -> 拼豆图纸(正式 PNG) + 可选材料清单。
// 用法示例：mirrorpin convert in.png -o out.png --max-side 64 --blur 3 --colors 48

import sharp from 'sharp';
import { writeFile } from 'node:fs/promises';
import type { RgbaImage, Swatch, Grid } from '../src/core/types';
import {
  MARD291,
  MARD221,
  ALGORITHM_VERSION, BOARD_PRESETS, DEFAULT_SCENE, resolveQualityProfile, resolveSceneProfile, type QualityProfileId,
  resolveBoardSize, type SceneId, type BoardSpec, type BoardDimensions, type CompositionOptions, type ScaleKind,
  generatePatternBead,
} from '../src/index';
import { renderPatternPng, countGridMaterials } from '../src/render/node';

const VERSION = ALGORITHM_VERSION;

const HELP = `MirrorPin ${VERSION} — 拼豆图纸生成工具

用法:
  node ./dist/cli.js <input> -o <output.png> [选项]
  node ./dist/cli.js <input> --materials <清单.csv> [选项]

必选其一:
  -o, --output <path>     输出图纸 PNG 路径
  --materials <path>      输出材料清单 CSV 路径

选项:
  --max-side <n>          网格最大边长（另一边按比例），默认 64
  --blur <sigma>          兼容旧别名；显式时启用高斯平滑并覆盖 --smooth（无默认 sigma）
  --no-blur               兼容旧别名；显式时关闭平滑
  --colors <n>            预处理降色数（0=不降色），默认 0
  --scene <name>          illustration（自动插画，默认）、detailed、cartoon 或 photo
  --quality <name>        standard（默认）、less 或 minimal
  --board-size <WxH>      预设 ${Object.keys(BOARD_PRESETS).join('、')}，也可输入自定义宽高
  --composition <mode>    contain（完整放入，默认）或 cover（居中铺满）
  --crop-rect <x,y,w,h>   解码后原图的整数像素框，选择后按 composition 放入
  --no-crop               保留完整原图（兼容旧参数）
  --max-colors <n>        最终色号上限（默认随场景，0 取消上限）
  --min-beads <n>         稀有色合并：用量 < n 的色号并入邻近色（0=不合并）
  --remove-bg <none|flood> 源图阶段安全置信度背景 flood，默认 none
  --despeckle             清理 <2 格的杂点
  --dither                抖动（照片渐变用，会导致色号增多）
  --board <n>             板界线间隔，默认 29
  --smooth <kind>         保边平滑（显式覆盖场景设置）：none/gauss/guided/l0/l0soft
  --smooth-sigma <n>      gauss/L0/Guided 参数（默认 1/0.02/100）
  --scale <kind>          降采样算法（覆盖场景设置）：adaptive/detail/contour/area/box/dpid
  --spatial-strength <n>  空间平滑强度，覆盖场景设置
  --spatial-top-k <n>     每格候选色数量，默认 8
  --cleanup-size <n>      小区域清理上限，默认 2
  --no-spatial            关闭空间优化，使用兼容逐格匹配
  --palette <name>        色卡：mard291（含扩展 70 色，默认）| mard221（标准 A-H/M 221 色）
  --no-legend             关闭图纸内嵌材料清单面板（默认开启）
  -h, --help              显示帮助
  -V, --version           显示版本

示例:
  node ./dist/cli.js ./input.png -o ./output.png --materials ./materials.csv
  node ./dist/cli.js ./input.png -o ./output-mard221.png --palette mard221 --min-beads 5 --no-blur --colors 0
`;

function printHelp(): void {
  console.log(HELP);
}

function parsePositiveInt(raw: string | undefined, name: string): number {
  if (raw === undefined) throw new Error(`${name} 缺少取值`);
  const v = Number(raw);
  if (!Number.isFinite(v) || !Number.isInteger(v) || v <= 0) throw new Error(`${name} 非法取值: ${raw}（需为正整数）`);
  return v;
}

function parseNonNegativeInt(raw: string | undefined, name: string): number {
  if (raw === undefined) throw new Error(`${name} 缺少取值`);
  const v = Number(raw);
  if (!Number.isFinite(v) || !Number.isInteger(v) || v < 0) throw new Error(`${name} 非法取值: ${raw}（需为非负整数）`);
  return v;
}

function parseBlurValue(raw: string | undefined): number | false {
  if (raw === undefined) throw new Error('--blur 缺少取值');
  if (raw === '0') return false;
  const v = Number(raw);
  if (!Number.isFinite(v) || v <= 0) throw new Error(`--blur 非法取值: ${raw}（需为正数，或 0 表示关闭）`);
  return v;
}

/** 用 sharp 解码任意图片（PNG/JPG/WebP）为 RGBA RgbaImage */
export async function decode(imagePath: string): Promise<RgbaImage> {
  const { data, info } = await sharp(imagePath)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, data: new Uint8ClampedArray(data) };
}

export type PaletteName = 'mard291' | 'mard221';

export interface ConvertArgs {
  input: string;
  output: string;
  /** @default 64 — 与 README 一致；库默认 50（src/beadpattern/core.ts:DEFAULTS_BEAD） */
  maxSide: number;
  /** false=关；数字=sigma @default 1 */
  blur: number | false | undefined;
  /** @default 0 — 0=不降色 */
  colors: number;
  crop: boolean;
  scene?: SceneId;
  quality?: QualityProfileId;
  boardSize?: BoardSpec;
  customBoard?: BoardDimensions;
  composition?: CompositionOptions;
  maxColors?: number;
  /** 稀有色合并阈值：用量低于该值的色号并入邻近色（0=关） */
  minBeads: number;
  removeBg: 'none' | 'flood';
  despeckle: boolean;
  dither: boolean;
  /** @default 29 */
  board: number;
  /** 图纸内嵌材料清单面板（默认开） */
  legend: boolean;
  smooth: 'none' | 'gauss' | 'guided' | 'l0' | 'l0soft';
  smoothSigma?: number;
  scale: ScaleKind;
  spatial: boolean;
  spatialStrength?: number;
  spatialTopK: number;
  cleanupSize: number;
  /** 色卡：mard291（默认，含扩展）| mard221（标准 A-H/M） */
  palette: PaletteName;
  materials?: string; // 材料清单输出路径（optional，csv）
}

export function parseArgs(argv: string[]): ConvertArgs {
  const defaults = resolveSceneProfile();
  const a: ConvertArgs = {
    input: '',
    output: '',
    maxSide: 64,
    blur: undefined as unknown as number | false,
    colors: 0,
    crop: false,
    scene: DEFAULT_SCENE,
    removeBg: 'none',
    despeckle: false,
    dither: false,
    board: 29,
    smooth: defaults.smooth,
    scale: defaults.scale,
    spatial: true,
    spatialTopK: 8,
    cleanupSize: 2,
    legend: true,
    palette: 'mard291',
    minBeads: 0,
  };
  const unknown: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i]!;
    const next = () => argv[++i];
    switch (t) {
      case '-o':
      case '--output': {
        const v = next();
        if (v === undefined) throw new Error('--output 缺少取值');
        a.output = v;
        break;
      }
      case '--max-side':
        a.maxSide = parsePositiveInt(next(), '--max-side');
        break;
      case '--no-blur':
        a.blur = false;
        break;
      case '--blur':
        a.blur = parseBlurValue(next());
        break;
      case '--colors':
        a.colors = parseNonNegativeInt(next(), '--colors');
        break;
      case '--scene': {
        const scene = next() as SceneId;
        if (!scene) throw new Error('--scene 缺少取值');
        resolveSceneProfile(scene);
        a.scene = scene;
        break;
      }
      case '--quality': {
        const quality = next();
        if (quality !== 'standard' && quality !== 'less' && quality !== 'minimal') throw new Error('--quality 需为 standard、less 或 minimal');
        a.quality = quality;
        break;
      }
      case '--board-size': {
        const spec = next() as BoardSpec;
        const dimensions = /^(\d+)x(\d+)$/.exec(spec);
        if (!dimensions) throw new Error('--board-size 板规应为 宽x高');
        a.boardSize = Object.prototype.hasOwnProperty.call(BOARD_PRESETS, spec) ? spec : undefined;
        a.customBoard = a.boardSize ? undefined : resolveBoardSize(undefined, { w: Number(dimensions[1]), h: Number(dimensions[2]) });
        break;
      }
      case '--composition': {
        const mode = next();
        if (mode !== 'contain' && mode !== 'cover') throw new Error('--composition 必须为 contain 或 cover');
        a.composition = { ...a.composition, mode };
        break;
      }
      case '--crop-rect': {
        const raw = next() ?? '';
        if (!/^\d+,\d+,[1-9]\d*,[1-9]\d*$/.test(raw)) throw new Error('--crop-rect 必须为 x,y,w,h 像素框');
        const [x, y, width, height] = raw.split(',').map(Number) as [number, number, number, number];
        a.composition = { mode: 'contain', ...a.composition, crop: { x, y, width, height } };
        break;
      }
      case '--no-crop':
        a.crop = false;
        break;
      case '--max-colors':
        a.maxColors = parseNonNegativeInt(next(), '--max-colors');
        break;
      case '--min-beads':
        a.minBeads = parseNonNegativeInt(next(), '--min-beads');
        break;
      case '--remove-bg': {
        const v = (next() ?? '').toLowerCase();
        if (v !== 'none' && v !== 'flood') throw new Error(`--remove-bg 非法取值: ${v}（可选 none | flood）`);
        a.removeBg = v;
        break;
      }
      case '--despeckle':
        a.despeckle = true;
        break;
      case '--dither':
        a.dither = true;
        break;
      case '--board':
        a.board = parsePositiveInt(next(), '--board');
        break;
      case '--no-legend':
        a.legend = false;
        break;
      case '--smooth': {
        const v = (next() ?? '').toLowerCase();
        if (v !== 'none' && v !== 'gauss' && v !== 'guided' && v !== 'l0' && v !== 'l0soft') throw new Error(`--smooth 非法取值: ${v}（可选 none/gauss/guided/l0/l0soft）`);
        a.smooth = v as typeof a.smooth;
        break;
      }
      case '--smooth-sigma': {
        const raw = next();
        if (raw === undefined) throw new Error('--smooth-sigma 缺少取值');
        const v = Number(raw);
        if (!Number.isFinite(v) || v < 0) throw new Error(`--smooth-sigma 非法取值: ${raw}（需为非负数）`);
        a.smoothSigma = v;
        break;
      }
      case '--scale': {
        const v = (next() ?? '').toLowerCase();
        if (v !== 'area' && v !== 'box' && v !== 'dpid' && v !== 'contour' && v !== 'detail' && v !== 'adaptive') throw new Error(`--scale 非法取值: ${v}（可选 adaptive/detail/contour/area/box/dpid）`);
        a.scale = v as typeof a.scale;
        break;
      }
      case '--spatial-strength': {
        const raw = next();
        const v = Number(raw);
        if (!Number.isFinite(v) || v < 0) throw new Error(`--spatial-strength 非法取值: ${raw}（需为有限非负数）`);
        a.spatialStrength = v;
        break;
      }
      case '--spatial-top-k':
        a.spatialTopK = parsePositiveInt(next(), '--spatial-top-k');
        break;
      case '--cleanup-size':
        a.cleanupSize = parseNonNegativeInt(next(), '--cleanup-size');
        break;
      case '--no-spatial':
        a.spatial = false;
        break;
      case '--palette': {
        const v = (next() ?? '').toLowerCase();
        if (v !== 'mard291' && v !== 'mard221') throw new Error(`未知色卡: ${v}（可选 mard291 / mard221）`);
        a.palette = v;
        break;
      }
      case '--materials': {
        const v = next();
        if (v === undefined) throw new Error('--materials 缺少取值');
        a.materials = v;
        break;
      }
      case '-h':
      case '--help':
        printHelp();
        process.exit(0);
        break;
      case '-V':
      case '--version':
        console.log(VERSION);
        process.exit(0);
        break;
      default:
        if (t.startsWith('-')) unknown.push(t);
        else if (!a.input) a.input = t;
        break;
    }
  }
  if (a.composition?.mode === 'cover' && !a.boardSize && !a.customBoard) throw new Error('cover 需要 --board-size 指定目标板规');
  const scene = resolveSceneProfile(a.scene);
  if (a.quality && !argv.includes('--min-beads')) a.minBeads = resolveQualityProfile(a.quality, a.scene).minBeads ?? 0;
  if (!argv.includes('--smooth')) a.smooth = scene.smooth;
  if (!argv.includes('--scale')) a.scale = scene.scale;
  if (unknown.length) throw new Error(`未知参数: ${unknown.join(' ')}`);
  if (!a.input) throw new Error('缺少输入图片路径');
  if (!a.output && !a.materials) throw new Error('缺少输出路径，请用 -o 指定输出 PNG 或 --materials 指定清单');
  return a;
}

export async function convert(img: RgbaImage, args: ConvertArgs, render: (g: Grid) => Promise<Buffer>): Promise<Grid> {
  // --blur is legacy alias for --smooth gauss；颜色量化由统一 BeadOptions.colorQuantize 执行。
  const palette = args.palette === 'mard221' ? MARD221 : MARD291;
  const grid = generatePatternBead(img, {
    palette: palette as readonly Swatch[],
    maxSide: args.maxSide,
    fixed: args.boardSize || args.customBoard ? resolveBoardSize(args.boardSize, args.customBoard) : undefined,
    scene: args.scene,
    quality: args.quality,
    composition: args.composition,
    colorQuantize: { colors: args.colors },
    cropToSubject: args.crop,
    removeBg: args.removeBg,
    despeckle: args.despeckle,
    dither: args.dither,
    maxColors: args.maxColors,
    minBeads: args.minBeads,
    ...( (() => {
      const sigma = args.smoothSigma;
      if (args.blur !== undefined) {
        if (args.blur === false) return { smooth: 'none' as const };
        return { smooth: 'gauss' as const, smoothSigma: args.blur as number };
      }
      if (args.smooth === 'gauss') return { smooth: 'gauss' as const, smoothSigma: sigma ?? 1 };
      if (args.smooth === 'l0') return { smooth: 'l0' as const, smoothLambda: sigma ?? 0.02 };
      if (args.smooth === 'l0soft') return { smooth: 'l0' as const, smoothLambda: sigma ?? 0.005 };
      if (args.smooth === 'guided') return { smooth: 'guided' as const, smoothEps: sigma ?? 100, smoothRadius: 8 };
      return { smooth: 'none' as const };
    })() ),
    scale: args.scale,
    spatial: {
      enabled: args.spatial,
      ...(args.spatialStrength === undefined ? {} : { smoothness: args.spatialStrength }),
      topK: args.spatialTopK,
      cleanupMaxSize: args.cleanupSize,
    },
  });
  if (args.output) {
    const buf = await render(grid);
    await sharp(buf).toFile(args.output);
  }
  if (args.materials) {
    const rows = countGridMaterials(grid);
    const csv = ['code,hex,count', ...rows.map((r) => `${r.code},#${r.hex},${r.count}`)].join('\n');
    await writeFile(args.materials, Buffer.from(csv, 'utf8'));
  }
  // 打印摘要
  const rows = countGridMaterials(grid);
  console.log(`[mirrorpin] ${grid.cols}×${grid.rows} 格 · ${grid.colorCount} 色 · 豆合计 ${rows.reduce((s, r) => s + r.count, 0)}`);
  for (const r of rows.slice(0, 8)) console.log(`  ${r.code.padEnd(6)} #${r.hex.padEnd(7)} ×${r.count}`);
  return grid;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const img = await decode(args.input);
  await convert(img, args, (g) => {
    const rows = countGridMaterials(g);
    const total = rows.reduce((s, r) => s + r.count, 0);
    const paletteName = args.palette === 'mard221' ? 'MARD 221' : 'MARD 291';
    return renderPatternPng(g, {
      cell: 40,
      board: args.board,
      legend: args.legend,
      paletteName,
      title: `MirrorPin 拼豆图纸 · ${g.cols}×${g.rows} 格 · ${rows.length} 色 · 合计 ${total} 豆 · 色卡 ${paletteName}`,
    });
  });
  if (args.output) console.log(`输出图纸: ${args.output}`);
  if (args.materials) console.log(`材料清单: ${args.materials}`);
}

const invokedAsCli = process.argv[1]?.replace(/\\/g, '/').endsWith('/cli/index.ts')
  || process.argv[1]?.replace(/\\/g, '/').endsWith('/dist/cli.js');
if (invokedAsCli) {
  main().catch((e) => {
    console.error('错误:', (e as Error).message);
    process.exit(1);
  });
}
