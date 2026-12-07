// 活动版主线程入口：保留材料统计、色卡数据、构图预览、质量/场景档位和版本，并提供无 Worker 环境下的主线程兜底生成。
import { runWorkerGeneration, type WorkerGenerateMessage, type WorkerOutboundMessage } from '../src/worker-protocol';

export { countGridMaterials } from '../src/core/materials';
export { ALGORITHM_VERSION } from '../src/version';
export { BOARD_PRESETS, MAX_CUSTOM_BOARD_CELLS, resolveBoardSize, type BoardSpec, type BoardDimensions } from '../src/board-presets';
export { MARD221, MARD291 } from '../src/palettes/mard291';
export { ciede2000, srgbToLab } from '../src/beadpattern/ciede2000';
export {
  SCENE_PROFILES,
  DEFAULT_SCENE,
  resolveSceneProfile,
  type SceneId,
  QUALITY_PROFILES,
  resolveQualityProfile,
} from '../src/product-profiles';
export {
  resolveComposition,
  type CompositionOptions,
  type CompositionLayout,
  type ImageRect,
} from '../src/core/composition';
export type { TopLevelOptions as BoardOptions } from '../src/board';
export type { PipelineDiagnostics, StructureDiagnostics, NeutralToneGap } from '../src/core/types';

export function runGeneration(
  message: WorkerGenerateMessage,
  post: (message: WorkerOutboundMessage) => void,
): void {
  runWorkerGeneration(message, undefined, post);
}
