import { requirePositiveInteger } from './options';

/** Half-open rectangle, in decoded source pixels or board cells as documented. */
export interface ImageRect { x: number; y: number; width: number; height: number }
export interface CompositionOptions {
  mode: 'contain' | 'cover';
  /** Optional manual selection in original, decoded image pixels. */
  crop?: ImageRect;
}
export interface CompositionLayout {
  mode: CompositionOptions['mode'];
  source: ImageRect;
  content: ImageRect;
}

/** The preview and generator use identical integer rounding and centering. */
export function resolveComposition(
  imageWidth: number, imageHeight: number, cols: number, rows: number,
  options: CompositionOptions = { mode: 'contain' },
): CompositionLayout {
  requirePositiveInteger('imageWidth', imageWidth);
  requirePositiveInteger('imageHeight', imageHeight);
  requirePositiveInteger('cols', cols);
  requirePositiveInteger('rows', rows);
  if (options.mode !== 'contain' && options.mode !== 'cover') throw new Error('composition.mode 必须为 contain 或 cover');
  const crop = options.crop ?? { x: 0, y: 0, width: imageWidth, height: imageHeight };
  const { x, y, width, height } = crop;
  if (![x, y, width, height].every(Number.isSafeInteger) || x < 0 || y < 0 || width <= 0 || height <= 0
    || x + width > imageWidth || y + height > imageHeight) throw new Error('composition.crop 必须是原图内的正尺寸整数像素框');
  const source = { ...crop };
  const content = { x: 0, y: 0, width: cols, height: rows };
  if (options.mode === 'contain') {
    const ratio = Math.min(cols / width, rows / height);
    content.width = Math.max(1, Math.round(width * ratio));
    content.height = Math.max(1, Math.round(height * ratio));
    content.x = Math.floor((cols - content.width) / 2);
    content.y = Math.floor((rows - content.height) / 2);
  } else {
    source.width = Math.max(1, Math.min(width, Math.round(height * cols / rows)));
    source.height = Math.max(1, Math.min(height, Math.round(width * rows / cols)));
    source.x += Math.floor((width - source.width) / 2);
    source.y += Math.floor((height - source.height) / 2);
  }
  return { mode: options.mode, source, content };
}
