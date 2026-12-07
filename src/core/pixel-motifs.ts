import { srgbToLinear } from './color';
import type { GridSamples } from './resample';
import type { RgbaImage, StructureDiagnostics } from './types';

interface Anchor {
  x: number; y: number; w: number; h: number; area: number;
  level: number;
  sx: number; sy: number; shear: number;
  red: number; blue: number;
  patch: Descriptor;
  ring?: Descriptor;
  context?: Descriptor;
}
interface Descriptor {
  values: Float32Array; chroma: Int16Array;
  mean: number; sigma: number; red: number; blue: number;
}
type Kind = 'patch' | 'ring';
interface Instance { a: Anchor; mirror: boolean }
interface Match { a: Anchor; b: Anchor; mirror: boolean; score: number; kind: Kind }
const side = 13;
const levels = [-72, 108, -136, 180, -195, 224];

function describe(values: Float32Array, chroma: Int16Array, red: number, blue: number): Descriptor {
  let sum = 0, square = 0;
  for (const v of values) { sum += v; square += v * v; }
  const mean = sum / values.length;
  return { values, chroma, mean, sigma: Math.sqrt(Math.max(0, square / values.length - mean * mean)),
    red: red / values.length, blue: blue / values.length };
}

/** Subpixel observations are used only for registration. Template colors
 * are subsequently voted from real source samples in a common grid frame. */
function findAnchors(image: RgbaImage, alpha: Float32Array, dx: number, dy: number, allowRings: boolean) {
  const { width, height, data } = image, n = width * height;
  const light = new Uint8Array(n);
  for (let i = 0; i < n; i++) light[i] = alpha[i]! < 0.95 ? 0 :
    Math.round(0.2126 * data[i * 4]! + 0.7152 * data[i * 4 + 1]! + 0.0722 * data[i * 4 + 2]!);
  function sample(x: number, y: number) {
    const ix = Math.floor(x), iy = Math.floor(y), p = iy * width + ix;
    const fx = x - ix, fy = y - iy;
    if (ix < 0 || iy < 0 || ix + 1 >= width || iy + 1 >= height ||
        Math.min(alpha[p]!, alpha[p + 1]!, alpha[p + width]!, alpha[p + width + 1]!) < 0.95) return NaN;
    return (1 - fy) * (light[p]! * (1 - fx) + light[p + 1]! * fx) +
      fy * (light[p + width]! * (1 - fx) + light[p + width + 1]! * fx);
  }
  function descriptor(cx: number, cy: number, rx: number, ry: number, shear = 0, filter = false) {
    const values = new Float32Array(side * side);
    const chroma = new Int16Array(side * side * 2);
    let r = 0, b = 0;
    for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) {
      const oy = (2 * j / (side - 1) - 1) * ry;
      const y = cy + oy, x = cx + (2 * i / (side - 1) - 1) * rx + shear * oy;
      const ox = filter ? 0.68 * rx / (side - 1) : 0, hy = 0.68 * ry / (side - 1);
      const v = filter ? (sample(x - ox, y - hy) + sample(x + ox, y - hy) +
        sample(x - ox, y + hy) + sample(x + ox, y + hy)) / 4 : sample(x, y);
      if (!Number.isFinite(v)) return;
      values[j * side + i] = v;
      const p = (Math.round(y) * width + Math.round(x)) * 4;
      const k = 2 * (j * side + i);
      chroma[k] = data[p]! - data[p + 1]!; chroma[k + 1] = data[p + 2]! - data[p + 1]!;
      r += chroma[k]!; b += chroma[k + 1]!;
    }
    return describe(values, chroma, r, b);
  }
  function closedRing(cx: number, cy: number, sx: number, sy: number, shear: number, sign: number) {
    // Every ray must cross a crest and return to the surround. A clipped
    // rim, crescent or ordinary catchlight cannot authorize a partial copy.
    const center = sign * sample(cx, cy);
    for (let i = 0; i < 8; i++) {
      const angle = i * Math.PI / 4, vy = Math.sin(angle) * sy, vx = Math.cos(angle) * sx + shear * vy;
      let peak = -Infinity;
      for (const r of [0.8, 1.1, 1.4, 1.7]) peak = Math.max(peak, sign * sample(cx + r * vx, cy + r * vy));
      const outside = sign * sample(cx + 2.5 * vx, cy + 2.5 * vy);
      if (!(peak - center > 35 && peak - outside > 26)) return;
    }
    return descriptor(cx, cy, 2.18 * sx, 2.18 * sy, shear);
  }
  const queue = new Int32Array(n), eligible = new Uint8Array(n);
  const anchors: Anchor[] = [];
  for (const level of levels) {
    const sign = Math.sign(level);
    for (let i = 0; i < n; i++) eligible[i] = Number(alpha[i]! >= 0.95 && sign * light[i]! > level);
    const found: Anchor[] = [];
    for (let start = 0; start < n; start++) {
      if (!eligible[start]) continue;
      let end = 1, minX = width, minY = height, maxX = 0, maxY = 0;
      let sumX = 0, sumY = 0, xx = 0, xy = 0, yy = 0;
      queue[0] = start; eligible[start] = 0;
      for (let k = 0; k < end; k++) {
        const p = queue[k]!, x = p % width, y = Math.floor(p / width);
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minY = Math.min(minY, y); maxY = Math.max(maxY, y);
        sumX += x; sumY += y; xx += x * x; xy += x * y; yy += y * y;
        // Eight-connectivity also keeps both arcs of a fine digital rim.
        for (let j = Math.max(0, y - 1); j <= Math.min(height - 1, y + 1); j++) {
          for (let i = Math.max(0, x - 1); i <= Math.min(width - 1, x + 1); i++) {
            const q = j * width + i;
            if (eligible[q]) { eligible[q] = 0; queue[end++] = q; }
          }
        }
      }
      const w = maxX - minX + 1, h = maxY - minY + 1;
      if (end < Math.max(5, dx * dy * 0.25) || w < 3 || h < 3 ||
          w > dx * 18 || h > dy * 14 || w < h * 0.28 || h < w * 0.22 || end < w * h * 0.16) continue;
      if (!allowRings && (w < 2.5 * dx || h < 1.8 * dy)) continue;
      const cx = sumX / end, cy = sumY / end;
      const varY = Math.max(0.1, yy / end - cy * cy), cov = xy / end - cx * cy;
      const shear = Math.max(-0.42, Math.min(0.42, cov / varY));
      const sx = Math.sqrt(Math.max(0.1, xx / end - cx * cx - 2 * shear * cov + shear * shear * varY));
      const sy = Math.sqrt(varY);
      // Interpolate the four extreme isocontour crossings. Integer bounding
      // boxes jump by a source pixel when a feature translates by a fraction.
      if (!minX || !minY || maxX === width - 1 || maxY === height - 1) continue;
      let left = minX, right = maxX, top = minY, bottom = maxY, red = 0, blue = 0;
      for (let k = 0; k < end; k++) {
        const p = queue[k]!, px = p % width, py = Math.floor(p / width);
        const fraction = (q: number) => Math.min(1, (sign * light[p]! - level) /
          Math.max(1, sign * (light[p]! - light[q]!)));
        if (px === minX) left = Math.min(left, px - fraction(p - 1));
        if (px === maxX) right = Math.max(right, px + fraction(p + 1));
        if (py === minY) top = Math.min(top, py - fraction(p - width));
        if (py === maxY) bottom = Math.max(bottom, py + fraction(p + width));
        red += data[p * 4]! - data[p * 4 + 1]!; blue += data[p * 4 + 2]! - data[p * 4 + 1]!;
      }
      const x = (right + left) / 2, y = (bottom + top) / 2;
      const patch = descriptor(x, y, (right - left) * 0.60 + dx * 0.75, (bottom - top) * 0.60 + dy * 0.75, 0, true);
      if (!patch || patch.sigma < 22) continue;
      const ring = allowRings && w < 8 * dx && h < 8 * dy ? closedRing(cx, cy, sx, sy, shear, sign) : undefined;
      found.push({ x: x + 0.5, y: y + 0.5, w: right - left, h: bottom - top, area: end, level, sx, sy, shear,
        red: red / end, blue: blue / end, patch,
        ...(ring ? { ring, context: descriptor(cx, cy, w * 1.8, h * 1.8), x: cx + 0.5, y: cy + 0.5 } : {}) });
    }
    // Keep the cost bounded on dense photographic textures. Prefer marks
    // spanning several beads and carrying strong local contrast.
    const priority = (a: Anchor) => a.patch.sigma * Math.min(8, Math.sqrt(a.area / (dx * dy))) + (a.ring ? 300 : 0);
    found.sort((a, b) => priority(b) - priority(a));
    anchors.push(...found.slice(0, 120));
  }
  return anchors;
}

function similarity(a: Descriptor, b: Descriptor, mirror: boolean, ring: boolean, exact: boolean) {
  if (Math.abs(a.mean - b.mean) > (ring ? 22 : 15) || Math.abs(a.red - b.red) + Math.abs(a.blue - b.blue) > 16 ||
      Math.min(a.sigma, b.sigma) < Math.max(a.sigma, b.sigma) * (ring ? 0.69 : 0.80)) return 0;
  const minimum = ring ? 0.84 : exact ? 0.988 : 0.945;
  const quadrants = [0, 0, 0, 0];
  let residual = 0, chromaOutliers = 0;
  const limit = 2 * (1 - minimum) * a.values.length;
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    const from = y * side + x, to = y * side + (mirror ? side - 1 - x : x);
    const u = (a.values[from]! - a.mean) / a.sigma;
    const v = (b.values[to]! - b.mean) / b.sigma;
    const tint = Math.abs(a.chroma[2 * from]! - b.chroma[2 * to]!) +
      Math.abs(a.chroma[2 * from + 1]! - b.chroma[2 * to + 1]!);
    if (tint > 26 && ++chromaOutliers > 0.07 * a.values.length) return 0;
    const d = (u - v) ** 2;
    residual += d;
    if (residual > limit) return 0;
    quadrants[Number(y >= side / 2) * 2 + Number(x >= side / 2)]! += d;
  }
  // Global correlation alone can hide an occluder in one quadrant.
  if (Math.max(...quadrants) > limit * 0.53) return 0;
  return 1 - residual / (2 * a.values.length);
}

function matchAnchors(anchors: Anchor[], exact: boolean) {
  const matches: Match[] = [];
  for (let i = 0; i < anchors.length; i++) for (let j = i + 1; j < anchors.length; j++) {
    const a = anchors[i]!, b = anchors[j]!;
    if (a.level !== b.level || Math.abs(a.red - b.red) + Math.abs(a.blue - b.blue) > 11 ||
        Math.min(a.w, b.w) < 0.82 * Math.max(a.w, b.w) ||
        Math.min(a.h, b.h) < 0.82 * Math.max(a.h, b.h) || Math.min(a.area, b.area) < 0.70 * Math.max(a.area, b.area) ||
        (Math.abs(a.x - b.x) < 1.4 * a.w && Math.abs(a.y - b.y) < 1.4 * a.h)) continue;
    for (const kind of ['patch', 'ring'] as const) {
      const u = a[kind], v = b[kind];
      if (!u || !v) continue;
      const plain = similarity(u, v, false, kind === 'ring', exact);
      const flipped = similarity(u, v, true, kind === 'ring', exact);
      if (plain || flipped) {
        let mirror = flipped > plain;
        // A nearly symmetric closed rim admits either orientation. Read the
        // handedness from the surround without authorizing it for painting.
        if (kind === 'ring' && plain && flipped && Math.abs(plain - flipped) < 0.05 && a.context && b.context) {
          let preference = 0;
          for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
            const k = y * side + x;
            preference += (a.context.values[k]! - a.context.mean) *
              (b.context.values[y * side + side - 1 - x]! - b.context.values[k]!);
          }
          mirror = preference > 0;
        }
        matches.push({ a, b, kind, mirror, score: mirror ? flipped : plain });
        break;
      }
    }
  }
  return matches;
}

/** Phase is measured in source coordinates. Integrate all matched instances
 * at one lattice phase, then map the same discrete prototype back to each
 * nearest cell center. Unverified surroundings retain their own samples. */
export function alignSourceMotifs(image: RgbaImage, alpha: Float32Array, grid: GridSamples, exact = false) {
  const dx = image.width / grid.width, dy = image.height / grid.height;
  const motifs: NonNullable<StructureDiagnostics['motifs']>[number][] = [];
  let alignedInstances = 0, canonicalCells = 0;
  if (Math.min(dx, dy) < 1.5) return { canonicalGroups: 0, alignedInstances, canonicalCells, motifs };
  const matches = matchAnchors(findAnchors(image, alpha, dx, dy, !exact), exact);
  const stars = { patch: new Map<Anchor, Match[]>(), ring: new Map<Anchor, Match[]>() };
  for (const m of matches) for (const a of [m.a, m.b]) {
    const byAnchor = stars[m.kind];
    if (!byAnchor.has(a)) byAnchor.set(a, []);
    byAnchor.get(a)!.push(m);
  }
  const proposals = (['patch', 'ring'] as const).flatMap(kind =>
    [...stars[kind]].map(([a, edges]) => ({ kind, a, edges,
      weight: a.w * a.h * Math.min(6, edges.length + 1) * Math.max(...edges.map(e => e.score)) ** 4 })));
  proposals.sort((a, b) => b.weight - a.weight);
  const reserved = new Uint8Array(grid.coverage.length);
  const { width, height, data } = image;
  let nextId = 0;
  if (grid.regionIds) for (const id of grid.regionIds) nextId = Math.max(nextId, id + 1);
  else nextId = grid.coverage.length;
  const palette = new Map<number, number>();
  for (const { a, kind, edges } of proposals) {
    if (reserved[Math.floor(a.y / dy) * grid.width + Math.floor(a.x / dx)]) continue;
    const group: Instance[] = [{ a, mirror: false }];
    // Validate each member directly against the same prototype anchor.
    for (const m of edges) group.push({ a: m.a === a ? m.b : m.a, mirror: m.mirror });
    const ring = kind === 'ring', rx = Math.max(1, Math.ceil(a.w / (2 * dx) + (ring ? 0 : 0.45)));
    const ry = Math.max(1, Math.ceil(a.h / (2 * dy) + (ring ? 0 : 0.45)));
    const members: (Instance & { gx: number; gy: number })[] = [];
    for (const inst of group) {
      const gx = Math.floor(inst.a.x / dx), gy = Math.floor(inst.a.y / dy);
      if (gx < rx || gx + rx >= grid.width || gy < ry || gy + ry >= grid.height ||
          members.some(m => Math.abs(m.gx - gx) <= 2 * rx && Math.abs(m.gy - gy) <= 2 * ry)) continue;
      let available = true;
      for (let y = gy - ry; y <= gy + ry && available; y++) for (let x = gx - rx; x <= gx + rx; x++) {
        if (reserved[y * grid.width + x] || grid.coverage[y * grid.width + x]! < 0.95) { available = false; break; }
      }
      if (available) members.push({ ...inst, gx, gy });
    }
    if (members.length < 2 || members[0]!.a !== a) continue;
    const meanX = members.reduce((s, m) => s + (ring ? m.a.sx : m.a.w), 0) / members.length;
    const meanY = members.reduce((s, m) => s + (ring ? m.a.sy : m.a.h), 0) / members.length;
    const phaseX = ring ? 0 : members.reduce((s, m) => s + (m.gx + 0.5 - m.a.x / dx) * (m.mirror ? -1 : 1), 0) / members.length;
    const phaseY = ring ? 0 : members.reduce((s, m) => s + m.gy + 0.5 - m.a.y / dy, 0) / members.length;
    const paint: { cells: number[]; rgb: number }[] = [];
    for (let j = -ry; j <= ry; j++) for (let i = -rx; i <= rx; i++) {
      const bins = new Map<number, { votes: number; red: number; green: number; blue: number }>();
      const condensed = ring && Math.min(meanX / dx, meanY / dy) < 0.80;
      const glint = condensed && !i && !j;
      let lo = 255, hi = 0, minRed = Infinity, maxRed = -Infinity, minBlue = Infinity, maxBlue = -Infinity;
      for (const m of members) {
        let sum = 0, sumRed = 0, sumBlue = 0, min = 255, max = 0;
        const samples: { value: number; rgb: number; weight: number }[] = [];
        for (let sy = -2; sy <= 2; sy++) for (let sx = -2; sx <= 2; sx++) {
          const v = glint ? sy * 0.70 * m.a.sy : (j + phaseY + sy * 0.19) * dy * (ring ? m.a.sy : m.a.h) / meanY;
          const u = glint ? sx * 0.70 * m.a.sx : (i + phaseX + sx * 0.19) * dx * (ring ? m.a.sx : m.a.w) / meanX;
          const x = Math.floor(m.a.x + (m.mirror ? -u : u) + (ring ? v * m.a.shear : 0)), y = Math.floor(m.a.y + v);
          if (x < 0 || x >= width || y < 0 || y >= height || alpha[y * width + x]! < 0.95) continue;
          const k = (y * width + x) * 4, r = data[k]!, g = data[k + 1]!, b = data[k + 2]!;
          const value = 0.2126 * r + 0.7152 * g + 0.0722 * b;
          sum += value;
          sumRed += r - g; sumBlue += b - g;
          min = Math.min(min, value); max = Math.max(max, value);
          samples.push({ value, rgb: (r << 16) | (g << 8) | b, weight: 7 - Math.abs(sx) - Math.abs(sy) });
        }
        if (samples.length !== 25) { hi = Infinity; break; }
        lo = Math.min(lo, sum / 25); hi = Math.max(hi, sum / 25);
        minRed = Math.min(minRed, sumRed / 25); maxRed = Math.max(maxRed, sumRed / 25);
        minBlue = Math.min(minBlue, sumBlue / 25); maxBlue = Math.max(maxBlue, sumBlue / 25);
        if (condensed) samples.sort((s, t) => Math.sign(a.level) * (t.value - s.value));
        let chosen = glint ? samples.slice(0, 4) : condensed ? samples.slice(6) : samples;
        if (!condensed && max - min >= 70) {
          const endpoints = samples.filter(s => s.value <= min + (max - min) * 0.24 || s.value >= max - (max - min) * 0.24);
          if (endpoints.length >= 17) chosen = endpoints;
        }
        for (const s of chosen) {
          const r = s.rgb >>> 16, g = s.rgb >>> 8 & 255, b = s.rgb & 255;
          const key = Math.min(r, g, b) >= 251 ? -1 : s.rgb & 0xf0f0f0;
          let bin = bins.get(key);
          if (!bin) { bin = { votes: 0, red: 0, green: 0, blue: 0 }; bins.set(key, bin); }
          bin.votes += s.weight;
          bin.red += s.weight * r; bin.green += s.weight * g; bin.blue += s.weight * b;
        }
      }
      if (hi - lo > 38 || maxRed - minRed + maxBlue - minBlue > 24) continue;
      // Outside a certified rim only the adjacent dark/light support can
      // be shared. Protect a locally different eyelid, hair or face edge.
      if (ring && (Math.abs(i) * dx > 2.45 * meanX + dx * 0.35 || Math.abs(j) * dy > 2.45 * meanY + dy * 0.35)) continue;
      let best = -1, votes = 0;
      for (const bin of bins.values()) if (bin.votes > votes) {
        votes = bin.votes;
        best = (Math.round(bin.red / votes) << 16) | (Math.round(bin.green / votes) << 8) | Math.round(bin.blue / votes);
      }
      if (best < 0) continue;
      paint.push({ rgb: best, cells: members.map(m => (m.gy + j) * grid.width + m.gx + (m.mirror ? -i : i)) });
    }
    if (!paint.length || (!ring && paint.length !== (2 * rx + 1) * (2 * ry + 1))) continue;
    grid.regionIds ??= Int32Array.from(grid.coverage, (v, p) => v > 0 ? p : -1);
    for (const { cells, rgb } of paint) {
      if (!palette.has(rgb)) palette.set(rgb, nextId++);
      const color = [srgbToLinear(rgb >>> 16), srgbToLinear(rgb >>> 8 & 255), srgbToLinear(rgb & 255)];
      for (const p of cells) {
        grid.regionIds[p] = palette.get(rgb)!;
        grid.linearRgb.set(color, p * 3);
        reserved[p] = 1;
      }
    }
    canonicalCells += paint.length * members.length;
    alignedInstances += members.length;
    motifs.push({ kind, instances: members.map(m => ({ x: m.a.x, y: m.a.y, mirrored: m.mirror })) });
  }
  return { canonicalGroups: motifs.length, alignedInstances, canonicalCells, motifs };
}
