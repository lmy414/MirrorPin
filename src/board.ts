// 前端顶层 API：一次设置一次导出，高级设置默认折叠。
// - 用户选：图片、板规、色卡、稀有色阈值、是否抠白底（其余底层参数内部固化）
// - 高级（折叠）：平滑/降采样/限色/抖动/阈值/渲染像素值

import type { ColorQuantizeOptions, RgbaImage, Grid, PipelineDiagnostics } from './core/types';
import type { CompositionOptions } from './core/composition';
import { DEFAULT_SCENE, type SceneId, type QualityProfileId } from './product-profiles';
import { generatePatternBead, type SmoothKind, type ScaleKind, type ProgressHook } from './beadpattern/core';
import type { SpatialQuantizeOptions } from './core/types';
import { MARD291, MARD221 } from './palettes/mard291';
import { resolveBoardSize, type BoardSpec, type BoardDimensions } from './board-presets';

export { BOARD_PRESETS, MAX_CUSTOM_BOARD_CELLS, resolveBoardSize, type BoardSpec, type BoardDimensions } from './board-presets';
export type PaletteId = 'mard291' | 'mard221';

export interface BoardAdvancedOptions {
  /** 统一 core 预处理 k-means 选项；默认不传则关闭。 */
  colorQuantize?: ColorQuantizeOptions;
  /** @deprecated 兼容旧 UI；内部转换为 colorQuantize.colors。 */
  colors?: number;
  /** 保边平滑。 */
  smooth?: SmoothKind;
  /** L0 的 λ，默认 0.02。 */
  smoothLambda?: number;
  /** gauss 的 σ，默认 1 */
  smoothSigma?: number;
  /** 引导滤波窗口半径，默认 8 */
  smoothRadius?: number;
  /** 引导滤波正则，默认 100 */
  smoothEps?: number;
  /** 降采样。 */
  scale?: ScaleKind;
  /** DPID 的 λ；0 退化为 area。 */
  dpidLambda?: number;
  /** 最终色号上限；省略时沿用场景值，0 取消上限。 */
  maxColors?: number;
  /** 是否抖动，默认 false；与 clean spatial 模式互斥。 */
  dither?: boolean;
  /** 空间优化；board 默认开启 clean profile。 */
  spatial?: Partial<SpatialQuantizeOptions>;
  /** 是否去杂点（despeckle, 阈值<2格），默认 false */
  despeckle?: boolean;
  /** flood 去背景 CIEDE2000 阈值，默认 12 */
  backgroundTolerance?: number;
  /** 渲染：每格像素，默认 40 */
  renderCell?: number;
  /** 渲染：板界周期，默认 29 */
  renderBoard?: number;
}

export type TopLevelOptions = ({ board: BoardSpec; customBoard?: BoardDimensions } | { board?: BoardSpec; customBoard: BoardDimensions }) & {
  /** 色卡，默认 mard221（标准色） */
  palette?: PaletteId;
  /** 稀有色合并阈值（用量 < minBeads 的色号并入邻近色），默认 0=不合并，前端可暴露为“无/5/10”三档 */
  minBeads?: number;
  /** 是否在源图阶段用安全置信度 flood 构建前景 mask，默认 false */
  removeBg?: boolean;
  /** 默认完整居中放入。传入 composition 时优先于旧版 cropToSubject。 */
  composition?: CompositionOptions;
  /** 人物插画（默认）、Q版简笔画或写实照片。 */
  scene?: SceneId;
  /** 在所选场景内进一步收紧用色，默认 standard。 */
  quality?: QualityProfileId;
  /** 兼容旧调用：显式 true 时收紧到前景包围框，默认 false。 */
  cropToSubject?: boolean;
  /** 高级设置（默认折叠，置空则取内部最优默认） */
  advanced?: BoardAdvancedOptions;
}

export interface GenerateResult {
  /** 内存网格（渲染与清单均由此派生） */
  grid: Grid;
  mode: 'cropped-and-filled' | 'auto-fit';
  diagnostics?: Partial<PipelineDiagnostics>;
}

export interface BoardGenerationRuntime {
  diagnostics?: Partial<PipelineDiagnostics>;
  onProgress?: ProgressHook;
  shouldCancel?: () => boolean;
}

/** 顶层生成：一次设置一次导出，高级设置默认折叠。 */
export function generateForBoard(img: RgbaImage, opts: TopLevelOptions, runtime: BoardGenerationRuntime = {}): GenerateResult {
  const spec = resolveBoardSize(opts.board, opts.customBoard);
  const palette = opts.palette === 'mard291' ? MARD291 : MARD221;
  const scene = opts.scene ?? DEFAULT_SCENE;
  const diagnostics = runtime.diagnostics ?? {};
  const a = opts.advanced;
  const colorQuantize = a?.colorQuantize ?? (a?.colors === undefined ? undefined : { colors: a.colors });
  const grid = generatePatternBead(img, {
    fixed: { w: spec.w, h: spec.h },
    composition: opts.composition,
    scene,
    cropToSubject: opts.cropToSubject,
    palette,
    quality: opts.quality,
    minBeads: opts.minBeads,
    profile: 'clean',
    smooth: a?.smooth,
    smoothLambda: a?.smoothLambda,
    smoothSigma: a?.smoothSigma,
    smoothRadius: a?.smoothRadius,
    smoothEps: a?.smoothEps,
    scale: a?.scale,
    dpidLambda: a?.dpidLambda,
    maxColors: a?.maxColors,
    dither: a?.dither,
    spatial: a?.spatial,
    despeckle: a?.despeckle,
    backgroundTolerance: a?.backgroundTolerance,
    removeBg: opts.removeBg ? 'flood' : 'none',
    colorQuantize,
    diagnostics,
    onProgress: runtime.onProgress,
    shouldCancel: runtime.shouldCancel,
  });

  return { grid, mode: opts.composition?.mode === 'cover' ? 'cropped-and-filled' : 'auto-fit', diagnostics };
}
