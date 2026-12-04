export type BoardSpec = '52x52' | '78x78' | '104x104' | '78x52';

export const BOARD_PRESETS: Record<BoardSpec, { w: number; h: number; label: string }> = {
  '52x52': { w: 52, h: 52, label: '52×52' },
  '78x78': { w: 78, h: 78, label: '78×78（单板）' },
  '104x104': { w: 104, h: 104, label: '104×104（双板）' },
  '78x52': { w: 78, h: 52, label: '78×52（非标）' },
};
