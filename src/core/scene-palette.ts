import { ciede2000, srgbToLab } from '../beadpattern/ciede2000';
import { hexToRgb } from './color';
import type { PaletteCandidates } from './palette-candidates';
import type { GridSamples } from './resample';
import type { Swatch } from './types';

/** Reduce the material list before spatial optimization. Removing a frequently
 * used color or a visually distinct accent costs more than merging two close
 * shades. The palette is small (221/291), independent of source resolution. */
export function selectScenePalette(
  samples: GridSamples, candidates: PaletteCandidates, palette: readonly Swatch[], cap: number, minimum: number,
): readonly Swatch[] {
  const counts = new Uint32Array(palette.length);
  let valid = 0;
  for (let i = 0; i < samples.coverage.length; i++) {
    if (samples.coverage[i]! >= 0.5) { counts[candidates.labels[i * candidates.topK]!]!++; valid++; }
  }
  const active = palette.map((_, i) => i).filter(i => counts[i]! > 0);
  const limit = cap || palette.length;
  if (!active.length || (!cap && minimum <= 1)) return palette;
  const detailed = !!samples.structure?.materialTones;
  if (!detailed && active.length <= limit && !active.some(i => counts[i]! < minimum)) return active.map(i => palette[i]!);
  const labs = palette.map(color => srgbToLab(hexToRgb(color.hex)));
  const nearest = new Int32Array(palette.length);
  const squaredDistance = new Float64Array(palette.length);
  const findNeighbor = (from: number) => {
    let best = Infinity;
    for (const to of active) {
      if (from === to) continue;
      const distance = ciede2000(labs[from]!, labs[to]!);
      if (distance < best) { best = distance; nearest[from] = to; }
    }
    squaredDistance[from] = best * best;
  };
  for (const from of active) findNeighbor(from);
  const lowUse = Math.max(4, Math.floor(valid * 0.003));
  while (active.length > 1) {
    const rare = active.filter(i => counts[i]! < minimum);
    let choices = rare.length ? rare : active;
    if (active.length <= limit && !rare.length) {
      if (!detailed) break;
      // Separate source tones can land on nearly identical physical swatches.
      // Keep the more frequent material and the absolute white/black endpoints.
      choices = active.filter(i => counts[i]! <= lowUse && counts[i]! <= counts[nearest[i]!]! &&
        squaredDistance[i]! < 2.6 ** 2 && !/^(FFFFFF|000000)$/i.test(palette[i]!.hex));
      if (!choices.length) break;
    }
    let bestLoss = Infinity, remove = -1;
    for (const from of choices) {
      const loss = counts[from]! * squaredDistance[from]!;
      if (loss < bestLoss) { bestLoss = loss; remove = from; }
    }
    counts[nearest[remove]!]! += counts[remove]!;
    active.splice(active.indexOf(remove), 1);
    for (const from of active) if (nearest[from] === remove) findNeighbor(from);
  }
  return active.length ? active.map(i => palette[i]!) : palette;
}
