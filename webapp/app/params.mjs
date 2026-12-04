export const PARAMS_SCHEMA_VERSION = 2;

const BOARD_IDS = new Set(['52x52', '78x78', '104x104', '78x52']);
const PALETTE_IDS = new Set(['mard221', 'mard291']);
const QUALITY_IDS = new Set(['standard', 'less', 'minimal']);
const SMOOTH_MAP = {
  l0: { smooth: 'l0', smoothLambda: 0.02 }, weak: { smooth: 'l0', smoothLambda: 0.005 },
  guided: { smooth: 'guided', smoothEps: 100, smoothRadius: 8 }, gaussian: { smooth: 'gauss', smoothSigma: 1 }, off: { smooth: 'none' },
};

export function parseOptionalPositiveInteger(value) {
  const raw = String(value ?? '').trim();
  if (raw === '') return undefined;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function finiteAtLeast(value, minimum, fallback) {
  const raw = String(value ?? '').trim();
  const parsed = raw === '' ? NaN : Number(raw);
  return Number.isFinite(parsed) && parsed >= minimum ? parsed : fallback;
}

function optionalIntegerAtLeast(value, minimum) {
  const parsed = finiteAtLeast(value, minimum);
  return Number.isInteger(parsed) ? parsed : undefined;
}

export function buildGenerationParams(form, profile) {
  const profileOverrides = {
    maxColors: optionalIntegerAtLeast(form.maxColors, 0),
    spatialStrength: finiteAtLeast(form.spatialStrength, 0),
    cleanupSize: optionalIntegerAtLeast(form.cleanupSize, 1),
  };
  const { maxColors, spatialStrength, cleanupSize } = profileOverrides;
  return {
    paramsSchemaVersion: PARAMS_SCHEMA_VERSION,
    board: form.board,
    palette: form.palette,
    quality: form.quality,
    minBeads: profile.minBeads,
    removeBg: form.removeBg,
    profileOverrides,
    advanced: {
      ...profile.advanced,
      ...SMOOTH_MAP[form.smooth],
      scale: form.scale,
      maxColors: maxColors ?? profile.advanced?.maxColors,
      dither: form.dither,
      despeckle: form.despeckle,
      renderCell: parseOptionalPositiveInteger(form.renderCell) ?? 40,
      renderBoard: parseOptionalPositiveInteger(form.renderBoard) ?? 29,
      backgroundTolerance: finiteAtLeast(form.backgroundTolerance, 0, 12),
      spatial: {
        ...profile.advanced?.spatial,
        enabled: form.spatialEnabled && !form.dither,
        ...(spatialStrength === undefined ? {} : { smoothness: spatialStrength }),
        ...(cleanupSize === undefined ? {} : { cleanupMaxSize: cleanupSize }),
      },
    },
  };
}

function inferSmooth(advanced) {
  if (advanced?.smooth === 'l0') return advanced.smoothLambda <= 0.005 ? 'weak' : 'l0';
  if (advanced?.smooth === 'gauss') return 'gaussian';
  if (advanced?.smooth === 'none') return 'off';
  return 'guided';
}

export function normalizeSavedFormState(saved = {}, resolveProfile) {
  const advanced = saved?.advanced ?? {};
  const spatial = advanced.spatial ?? {};
  const quality = QUALITY_IDS.has(saved.quality) ? saved.quality : 'standard';
  const currentSchema = saved?.paramsSchemaVersion === PARAMS_SCHEMA_VERSION;
  const supportsRenderOptions = currentSchema || saved?.paramsSchemaVersion === 1;
  const profileMaxColors = resolveProfile(quality).advanced?.maxColors;
  // Schema 1 saved the effective values, including the prefilled spatial controls.
  const overrides = currentSchema ? saved.profileOverrides : {
    maxColors: advanced.maxColors === profileMaxColors ? undefined : parseOptionalPositiveInteger(advanced.maxColors),
    spatialStrength: spatial.smoothness === 0.35 ? undefined : spatial.smoothness,
    cleanupSize: spatial.cleanupMaxSize === 2 ? undefined : spatial.cleanupMaxSize,
  };
  const dither = advanced.dither === true;

  return {
    board: BOARD_IDS.has(saved.board) ? saved.board : '78x78',
    palette: PALETTE_IDS.has(saved.palette) ? saved.palette : 'mard221',
    quality,
    removeBg: saved.removeBg !== false,
    smooth: inferSmooth(advanced),
    scale: advanced.scale === 'dpid' ? 'dpid' : 'area',
    maxColors: optionalIntegerAtLeast(overrides?.maxColors, 0),
    dither,
    despeckle: advanced.despeckle === true,
    renderCell: supportsRenderOptions ? parseOptionalPositiveInteger(advanced.renderCell) ?? 40 : 40,
    renderBoard: supportsRenderOptions ? parseOptionalPositiveInteger(advanced.renderBoard) ?? 29 : 29,
    backgroundTolerance: finiteAtLeast(advanced.backgroundTolerance, 0, 12),
    spatialEnabled: spatial.enabled !== false && !dither,
    spatialStrength: finiteAtLeast(overrides?.spatialStrength, 0),
    cleanupSize: optionalIntegerAtLeast(overrides?.cleanupSize, 1),
  };
}
