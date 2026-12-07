import type { BoardAdvancedOptions, TopLevelOptions } from './board';

export type QualityProfileId = 'standard' | 'less' | 'minimal';
export type QualityProfileOptions = Pick<TopLevelOptions, 'minBeads' | 'advanced'>;

export const QUALITY_PROFILES: Readonly<Record<QualityProfileId, QualityProfileOptions>> = Object.freeze({
  standard: Object.freeze({
    minBeads: 0,
    advanced: Object.freeze({ spatial: Object.freeze({ smoothness: 0.35, cleanupConfidence: 0.25, cleanupMaxSize: 2 }) }),
  }),
  less: Object.freeze({
    minBeads: 5,
    advanced: Object.freeze({ spatial: Object.freeze({ smoothness: 0.48, cleanupConfidence: 0.32, cleanupMaxSize: 2 }) }),
  }),
  minimal: Object.freeze({
    minBeads: 10,
    advanced: Object.freeze({ maxColors: 48, spatial: Object.freeze({ smoothness: 0.62, cleanupConfidence: 0.42, cleanupMaxSize: 2 }) }),
  }),
});

export function resolveQualityProfile(profile: QualityProfileId, scene?: SceneId): QualityProfileOptions {
  const selected = QUALITY_PROFILES[profile];
  if (!selected) throw new Error(`未知质量档: ${String(profile)}`);
  if (scene !== undefined) {
    const base = resolveSceneProfile(scene);
    const { fraction, strength } = SCENE_QUALITY[profile];
    return {
      minBeads: selected.minBeads,
      advanced: {
        maxColors: Math.round(base.maxColors * fraction),
        spatial: { ...selected.advanced?.spatial, ...base.spatial, smoothness: base.spatial.smoothness * strength },
      },
    };
  }
  return {
    minBeads: selected.minBeads,
    advanced: {
      ...selected.advanced,
      spatial: selected.advanced?.spatial ? { ...selected.advanced.spatial } : undefined,
    },
  };
}

export type SceneId = 'illustration' | 'cartoon' | 'photo' | 'detailed';
export const DEFAULT_SCENE: SceneId = 'illustration';

const SCENE_QUALITY = {
  standard: { fraction: 1, strength: 1 },
  less: { fraction: 0.75, strength: 1.2 },
  minimal: { fraction: 0.5, strength: 1.5 },
} as const;

/** Scene chooses the sampler and edge softness. Explicit advanced settings win. */
export const SCENE_PROFILES = Object.freeze({
  illustration: Object.freeze({ maxColors: 96, smooth: 'none', scale: 'adaptive', spatial: Object.freeze({ smoothness: 2.0, edgeSigma: 0.11 }) }),
  cartoon: Object.freeze({ maxColors: 32, smooth: 'none', scale: 'contour', spatial: Object.freeze({ smoothness: 3.0, edgeSigma: 0.13 }) }),
  photo: Object.freeze({ maxColors: 80, smooth: 'none', scale: 'area', spatial: Object.freeze({ smoothness: 0.85, edgeSigma: 0.08 }) }),
  detailed: Object.freeze({ maxColors: 96, smooth: 'none', scale: 'detail', spatial: Object.freeze({ smoothness: 0.5, edgeSigma: 0.065 }) }),
} as const satisfies Record<SceneId, BoardAdvancedOptions>);

export function resolveSceneProfile(scene: SceneId = DEFAULT_SCENE) {
  if (!Object.prototype.hasOwnProperty.call(SCENE_PROFILES, scene)) throw new Error(`未知场景: ${String(scene)}`);
  const profile = SCENE_PROFILES[scene];
  return { ...profile, spatial: { ...profile.spatial } };
}
