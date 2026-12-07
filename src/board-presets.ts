export interface BoardDimensions { w: number; h: number }
export type BoardSpec = keyof typeof BOARD_PRESETS;

export const BOARD_PRESETS = {
  '52x52': { w: 52, h: 52, label: '52×52' },
  '78x78': { w: 78, h: 78, label: '78×78（单板）' },
  '104x104': { w: 104, h: 104, label: '104×104（双板）' },
  '78x52': { w: 78, h: 52, label: '78×52（非标）' },
  '116x116': { w: 116, h: 116, label: '116×116' },
  '145x145': { w: 145, h: 145, label: '145×145' },
} satisfies Record<string, BoardDimensions & { label: string }>;

// Bound Worker allocations (including the serialized result) before sampling.
export const MAX_CUSTOM_BOARD_CELLS = 262_144;

export function resolveBoardSize(board?: BoardSpec, customBoard?: BoardDimensions): BoardDimensions {
  if (customBoard !== undefined) {
    if (!customBoard || !Number.isSafeInteger(customBoard.w) || !Number.isSafeInteger(customBoard.h)
      || customBoard.w < 1 || customBoard.h < 1 || customBoard.w * customBoard.h > MAX_CUSTOM_BOARD_CELLS) {
      throw new Error(`customBoard 宽高必须为正整数，总格数不能超过 ${MAX_CUSTOM_BOARD_CELLS}`);
    }
    return { w: customBoard.w, h: customBoard.h };
  }
  if (!board || !Object.prototype.hasOwnProperty.call(BOARD_PRESETS, board)) throw new Error(`未知板规: ${board}`);
  const { w, h } = BOARD_PRESETS[board];
  return { w, h };
}
