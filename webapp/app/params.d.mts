import type { TopLevelOptions } from '../../src/board';
import type { QualityProfileId, QualityProfileOptions } from '../../src/product-profiles';

export const PARAMS_SCHEMA_VERSION: 2;

interface ProfileOverrides {
  maxColors?: number;
  spatialStrength?: number;
  cleanupSize?: number;
}

export interface SavedWebappParams {
  paramsSchemaVersion?: number;
  board?: string;
  palette?: string;
  quality?: string;
  removeBg?: boolean;
  profileOverrides?: ProfileOverrides;
  advanced?: {
    smooth?: string;
    smoothLambda?: number;
    scale?: string;
    maxColors?: number;
    dither?: boolean;
    despeckle?: boolean;
    renderCell?: number;
    renderBoard?: number;
    backgroundTolerance?: number;
    spatial?: {
      enabled?: boolean;
      smoothness?: number;
      cleanupMaxSize?: number;
    };
  };
}

export interface RestoredWebappFormState {
  board: '52x52' | '78x78' | '104x104' | '78x52';
  palette: 'mard221' | 'mard291';
  quality: 'standard' | 'less' | 'minimal';
  removeBg: boolean;
  smooth: 'l0' | 'weak' | 'guided' | 'gaussian' | 'off';
  scale: 'area' | 'dpid';
  maxColors: number | undefined;
  dither: boolean;
  despeckle: boolean;
  renderCell: number;
  renderBoard: number;
  backgroundTolerance: number;
  spatialEnabled: boolean;
  spatialStrength: number | undefined;
  cleanupSize: number | undefined;
}

type NumericField = 'maxColors' | 'spatialStrength' | 'cleanupSize' | 'renderCell' | 'renderBoard' | 'backgroundTolerance';
type FormValues = Omit<RestoredWebappFormState, NumericField> & Partial<Record<NumericField, number | string>>;

export function buildGenerationParams(form: FormValues, profile: QualityProfileOptions): TopLevelOptions & {
  quality: QualityProfileId;
  paramsSchemaVersion: typeof PARAMS_SCHEMA_VERSION;
  profileOverrides: ProfileOverrides;
};
export function parseOptionalPositiveInteger(value: unknown): number | undefined;
export function normalizeSavedFormState(saved: SavedWebappParams | undefined, resolveProfile: (id: QualityProfileId) => QualityProfileOptions): RestoredWebappFormState;
