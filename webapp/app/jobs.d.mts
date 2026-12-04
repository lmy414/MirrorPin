import type { Grid, PipelineDiagnostics } from '../../src/core/types';
import type { SavedWebappParams } from './params.mjs';

interface JobImage { name: string; type: string; blob: Blob }
interface JobMeta {
  algorithmVersion: string;
  name: string;
  board?: string;
  palette?: string;
  quality?: string;
  renderCell: number;
  renderBoard: number;
  elapsedMs: number;
  diagnostics?: Partial<PipelineDiagnostics>;
}

type JobOutcome =
  | { status: 'done'; grid: Grid; meta: JobMeta }
  | { status: 'error'; error: string }
  | { status: 'cancelled' };
type Job = { jobId: string; img: JobImage; params: SavedWebappParams } & ({ status: 'pending' } | JobOutcome);

export function createJob(jobId: string, img: JobImage, params: SavedWebappParams): Promise<void>;
export function getJob(jobId?: string): Promise<Job | undefined>;
export function getLegacyDraft(): Promise<{ img?: JobImage; params?: SavedWebappParams }>;
export function settleJob(jobId: string, outcome: JobOutcome): Promise<Job['status'] | undefined>;
