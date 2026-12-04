import { describe, expect, it } from 'vitest';
import { resolveQualityProfile } from '../src/product-profiles';
import {
  PARAMS_SCHEMA_VERSION,
  buildGenerationParams,
  normalizeSavedFormState,
  parseOptionalPositiveInteger,
} from '../webapp/app/params.mjs';

describe('Webapp parameter persistence', () => {
  it('treats blank and nonpositive max-color sentinels as unlimited', () => {
    expect(parseOptionalPositiveInteger('')).toBeUndefined();
    expect(parseOptionalPositiveInteger('-1')).toBeUndefined();
    expect(parseOptionalPositiveInteger('0')).toBeUndefined();
    expect(parseOptionalPositiveInteger('48')).toBe(48);
    expect(parseOptionalPositiveInteger('2.5')).toBeUndefined();
    expect(parseOptionalPositiveInteger('not-a-number')).toBeUndefined();
  });

  it('migrates legacy advanced values to valid 0.3 defaults while preserving primary choices', () => {
    const state = normalizeSavedFormState({
      board: '104x104',
      palette: 'mard291',
      quality: 'less',
      removeBg: false,
      advanced: {
        smooth: 'guided',
        scale: 'area',
        maxColors: -1,
        renderCell: 41,
        renderBoard: 31,
        backgroundTolerance: 15,
        spatial: { enabled: false, smoothness: 0.5, cleanupMaxSize: 1 },
      },
    }, resolveQualityProfile);

    expect(state).toMatchObject({
      board: '104x104',
      palette: 'mard291',
      quality: 'less',
      removeBg: false,
      smooth: 'guided',
      scale: 'area',
      maxColors: undefined,
      renderCell: 40,
      renderBoard: 29,
      backgroundTolerance: 15,
      spatialEnabled: false,
      spatialStrength: 0.5,
      cleanupSize: 1,
    });
  });

  it('restores explicit advanced values written by the current parameter schema', () => {
    const state = normalizeSavedFormState({
      paramsSchemaVersion: PARAMS_SCHEMA_VERSION,
      board: '78x52',
      palette: 'mard221',
      quality: 'minimal',
      removeBg: true,
      profileOverrides: { maxColors: 36, spatialStrength: 0.55, cleanupSize: 1 },
      advanced: {
        smooth: 'l0',
        smoothLambda: 0.005,
        scale: 'dpid',
        maxColors: 36,
        dither: true,
        despeckle: true,
        renderCell: 44,
        renderBoard: 31,
        backgroundTolerance: 18,
        spatial: { enabled: false, smoothness: 0.55, cleanupMaxSize: 1 },
      },
    }, resolveQualityProfile);

    expect(state).toEqual({
      board: '78x52',
      palette: 'mard221',
      quality: 'minimal',
      removeBg: true,
      smooth: 'weak',
      scale: 'dpid',
      maxColors: 36,
      dither: true,
      despeckle: true,
      renderCell: 44,
      renderBoard: 31,
      backgroundTolerance: 18,
      spatialEnabled: false,
      spatialStrength: 0.55,
      cleanupSize: 1,
    });
  });

  it.each([
    ['standard', 0.35, 0, undefined, 0.25],
    ['less', 0.48, 5, undefined, 0.32],
    ['minimal', 0.62, 10, 48, 0.42],
  ] as const)('builds the %s request from its quality profile', (quality, strength, minBeads, maxColors, confidence) => {
    const form = normalizeSavedFormState({ quality }, resolveQualityProfile);
    const params = buildGenerationParams(form, resolveQualityProfile(quality));
    expect(params.minBeads).toBe(minBeads);
    expect(params.advanced?.maxColors).toBe(maxColors);
    expect(params.advanced?.spatial).toEqual({ enabled: true, smoothness: strength, cleanupMaxSize: 2, cleanupConfidence: confidence });
    expect(normalizeSavedFormState(params, resolveQualityProfile).spatialStrength).toBeUndefined();
  });

  it('keeps explicit overrides across quality changes and reloads', () => {
    const form = normalizeSavedFormState(undefined, resolveQualityProfile);
    const customized = buildGenerationParams({ ...form, maxColors: '0', spatialStrength: '0.35', cleanupSize: '1' }, resolveQualityProfile('standard'));
    const restored = normalizeSavedFormState(customized, resolveQualityProfile);
    const minimal = buildGenerationParams({ ...restored, quality: 'minimal' }, resolveQualityProfile('minimal'));
    expect(minimal.minBeads).toBe(10);
    expect(minimal.advanced?.maxColors).toBe(0);
    expect(minimal.advanced?.spatial).toEqual({ enabled: true, smoothness: 0.35, cleanupMaxSize: 1, cleanupConfidence: 0.42 });
  });

  it('migrates old prefilled values back to profile defaults', () => {
    const restored = normalizeSavedFormState({
      paramsSchemaVersion: 1, quality: 'minimal',
      advanced: { maxColors: 48, spatial: { smoothness: 0.35, cleanupMaxSize: 2 }, renderCell: 44 },
    }, resolveQualityProfile);
    expect(restored).toMatchObject({ maxColors: undefined, spatialStrength: undefined, cleanupSize: undefined, renderCell: 44 });
    expect(buildGenerationParams(restored, resolveQualityProfile(restored.quality)).advanced?.spatial?.smoothness).toBe(0.62);
  });

  it('disables spatial optimization for dithering in submitted and restored parameters', () => {
    const form = normalizeSavedFormState(undefined, resolveQualityProfile);
    const params = buildGenerationParams({ ...form, dither: true }, resolveQualityProfile('standard'));
    expect(params.advanced).toMatchObject({ dither: true, spatial: { enabled: false } });
    expect(normalizeSavedFormState({ advanced: { dither: true, spatial: { enabled: true } } }, resolveQualityProfile))
      .toMatchObject({ dither: true, spatialEnabled: false });
  });
});
