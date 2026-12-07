(function () {
  'use strict';

  const api = window.MirrorPinAlgo;
  if (!api) {
    document.body.textContent = '算法资源加载失败，请重新打开小工具。';
    return;
  }

  const ALGORITHM_VERSION = api.ALGORITHM_VERSION || '0.6.0';
  const countGridMaterials = api.countGridMaterials || function () { return []; };
  const runGeneration = typeof api.runGeneration === 'function' ? api.runGeneration : null;
  const resolveQualityProfile = api.resolveQualityProfile || function () { return {}; };
  const resolveSceneProfile = api.resolveSceneProfile || function (scene) {
    const fallback = { illustration: 96, detailed: 96, cartoon: 32, photo: 80 };
    return { maxColors: fallback[scene] || 96 };
  };
  const DEFAULT_SCENE = api.DEFAULT_SCENE || 'illustration';
  const MAX_CUSTOM_BOARD_CELLS = api.MAX_CUSTOM_BOARD_CELLS || 262144;
  const BOARD_PRESETS = api.BOARD_PRESETS || {
    '52x52': { w: 52, h: 52 },
    '78x78': { w: 78, h: 78 },
    '104x104': { w: 104, h: 104 },
    '116x116': { w: 116, h: 116 },
    '145x145': { w: 145, h: 145 },
    '78x52': { w: 78, h: 52 },
  };
  const MARD221 = api.MARD221 || [];
  const MARD291 = api.MARD291 || MARD221;
  const resolveComposition = api.resolveComposition || function (iw, ih, cols, rows, opts) {
    const mode = opts && opts.mode === 'cover' ? 'cover' : 'contain';
    const crop = (opts && opts.crop) || { x: 0, y: 0, width: iw, height: ih };
    const source = { x: crop.x, y: crop.y, width: crop.width, height: crop.height };
    const content = { x: 0, y: 0, width: cols, height: rows };
    if (mode === 'contain') {
      const r = Math.min(cols / crop.width, rows / crop.height);
      content.width = Math.max(1, Math.round(crop.width * r));
      content.height = Math.max(1, Math.round(crop.height * r));
      content.x = Math.floor((cols - content.width) / 2);
      content.y = Math.floor((rows - content.height) / 2);
    } else {
      source.width = Math.max(1, Math.min(crop.width, Math.round(crop.height * cols / rows)));
      source.height = Math.max(1, Math.min(crop.height, Math.round(crop.width * rows / cols)));
      source.x += Math.floor((crop.width - source.width) / 2);
      source.y += Math.floor((crop.height - source.height) / 2);
    }
    return { mode: mode, source: source, content: content };
  };

  const STAGE_LABELS = {
    prepare: '准备构图与前景',
    resample: '提取轮廓并采样',
    candidates: '匹配 MARD 色卡',
    optimize: '色块平滑去杂',
    cleanup: '清理杂点与控色',
    done: '渲染图纸',
  };

  const SCENE_LABELS = {
    illustration: '人物 / 动漫',
    detailed: '精细立绘',
    cartoon: 'Q 版 / 简笔画',
    photo: '写实照片',
  };

  const RESAMPLE_LABELS = {
    detail: '精细分层采样',
    contour: '轮廓描边采样',
    area: '面积采样',
    dpid: 'DPID 采样',
  };

  const SMOOTH_MAP = {
    l0: { smooth: 'l0', smoothLambda: 0.02 },
    weak: { smooth: 'l0', smoothLambda: 0.005 },
    guided: { smooth: 'guided', smoothEps: 100, smoothRadius: 8 },
    gaussian: { smooth: 'gauss', smoothSigma: 1 },
    off: { smooth: 'none' },
  };

  const state = {
    file: null,
    previewUrl: null,
    sourceCanvas: null,
    sourceWidth: 0,
    sourceHeight: 0,
    crop: null,
    cropDrag: null,
    cropScale: 1,
    grid: null,
    originalGrid: null,
    undoStack: [],
    meta: null,
    worker: null,
    requestId: '',
    generating: false,
    viewMode: 'pattern',
    comparePercent: 50,
    zoom: 1,
    tool: 'view',
    brush: null,
    highlightCode: null,
  };

  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => Array.from(document.querySelectorAll(selector));

  function on(selector, event, handler) {
    const el = $(selector);
    if (el && typeof el.addEventListener === 'function') {
      el.addEventListener(event, handler);
    }
  }

  function setStatus(id, message, kind) {
    const el = $('#' + id);
    if (!el) return;
    el.textContent = message;
    if (el.dataset) el.dataset.kind = kind || '';
  }

  function setSwitch(button, onState) {
    if (!button) return;
    if (button.classList) button.classList.toggle('is-on', onState);
    if (typeof button.setAttribute === 'function') button.setAttribute('aria-checked', String(onState));
  }

  function switchValue(id) {
    const el = $('#' + id);
    return Boolean(el && typeof el.getAttribute === 'function' && el.getAttribute('aria-checked') === 'true');
  }

  function optionalPositiveInt(id) {
    const el = $('#' + id);
    if (!el || typeof el.value !== 'string') return undefined;
    const raw = el.value.trim();
    if (raw === '') return undefined;
    const value = Number(raw);
    return Number.isInteger(value) && value > 0 ? value : undefined;
  }

  function optionalNonNegativeInt(id) {
    const el = $('#' + id);
    if (!el || typeof el.value !== 'string') return undefined;
    const raw = el.value.trim();
    if (raw === '') return undefined;
    const value = Number(raw);
    return Number.isInteger(value) && value >= 0 ? value : undefined;
  }

  function numberValue(id, fallback) {
    const el = $('#' + id);
    if (!el || typeof el.value !== 'string') return fallback;
    const raw = el.value.trim();
    if (raw === '') return fallback;
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 ? value : fallback;
  }

  function nonNegativeValue(id, fallback) {
    const el = $('#' + id);
    if (!el || typeof el.value !== 'string') return fallback;
    const raw = el.value.trim();
    if (raw === '') return fallback;
    const value = Number(raw);
    return Number.isFinite(value) && value >= 0 ? value : fallback;
  }

  function selectedValue(name, fallback) {
    const selected = document.querySelector('input[name="' + name + '"]:checked');
    return selected && selected.value ? selected.value : fallback;
  }

  function currentCustomBoard() {
    const w = optionalPositiveInt('custom-board-w') || 87;
    const h = optionalPositiveInt('custom-board-h') || 116;
    const clampedW = Math.max(8, Math.min(512, w));
    const clampedH = Math.max(8, Math.min(512, h));
    if (clampedW * clampedH > MAX_CUSTOM_BOARD_CELLS) {
      const ratio = Math.sqrt(MAX_CUSTOM_BOARD_CELLS / (clampedW * clampedH));
      return { w: Math.max(8, Math.floor(clampedW * ratio)), h: Math.max(8, Math.floor(clampedH * ratio)) };
    }
    return { w: clampedW, h: clampedH };
  }

  function currentBoardSpec() {
    const id = selectedValue('board', '78x78');
    if (id === 'custom') return currentCustomBoard();
    return BOARD_PRESETS[id] || BOARD_PRESETS['78x78'];
  }

  function syncCustomBoardRow() {
    const row = $('#custom-board-row');
    if (row) row.hidden = selectedValue('board', '78x78') !== 'custom';
  }

  function currentCompositionOption() {
    const mode = selectedValue('composition-mode', 'contain');
    if (state.crop) {
      return {
        mode: mode,
        crop: {
          x: state.crop.x,
          y: state.crop.y,
          width: state.crop.width,
          height: state.crop.height,
        },
      };
    }
    return { mode: mode };
  }

  function collectParams() {
    const board = selectedValue('board', '78x78');
    const paletteEl = $('#palette-select');
    const palette = paletteEl && paletteEl.value ? paletteEl.value : 'mard221';
    const scene = selectedValue('scene', DEFAULT_SCENE);
    const complexity = selectedValue('complexity', 'standard');
    const isRich = complexity === 'rich';
    const quality = isRich ? 'standard' : complexity;
    const removeBg = switchValue('remove-bg-toggle');
    const dither = switchValue('dither-toggle');
    const despeckle = switchValue('despeckle-toggle');
    const composition = currentCompositionOption();

    const smoothEl = $('#smooth-select');
    const smoothChoice = smoothEl && smoothEl.value ? smoothEl.value : 'auto';
    const scaleEl = $('#scale-select');
    const scaleChoice = scaleEl && scaleEl.value ? scaleEl.value : 'auto';
    const explicitMinBeads = optionalNonNegativeInt('min-beads');
    const explicitMaxColors = optionalNonNegativeInt('max-colors');
    const explicitPreprocessColors = optionalPositiveInt('preprocess-colors');
    const renderCell = numberValue('render-cell', 40);
    const renderBoard = nonNegativeValue('render-board', 29);
    const bgTolerance = nonNegativeValue('bg-tolerance', 12);

    // 仅传递用户显式修改的算法覆盖项，避免覆盖场景默认（例如人物场景的 contour 采样）
    const advanced = {
      dither: dither,
      spatial: isRich ? { enabled: !dither, smoothness: 0.9, edgeSigma: 0.08 } : { enabled: !dither },
      renderCell: renderCell,
      renderBoard: renderBoard,
    };

    if (smoothChoice !== 'auto' && SMOOTH_MAP[smoothChoice]) {
      Object.assign(advanced, SMOOTH_MAP[smoothChoice]);
    }
    if (scaleChoice !== 'auto') {
      advanced.scale = scaleChoice === 'box' ? 'area' : scaleChoice;
    }
    if (explicitPreprocessColors !== undefined) {
      advanced.colors = explicitPreprocessColors;
    }
    if (explicitMaxColors !== undefined) {
      advanced.maxColors = explicitMaxColors;
    } else if (isRich) {
      advanced.maxColors = 0;
    }
    if (despeckle) {
      advanced.despeckle = true;
    }
    if (removeBg || bgTolerance !== 12) {
      advanced.backgroundTolerance = bgTolerance;
    }

    const params = {
      palette: palette,
      scene: scene,
      quality: quality,
      removeBg: removeBg,
      composition: composition,
      advanced: advanced,
    };

    if (board === 'custom') {
      params.customBoard = currentCustomBoard();
    } else {
      params.board = board;
    }

    if (explicitMinBeads !== undefined) {
      params.minBeads = explicitMinBeads;
    }
    return params;
  }

  function updateVersionLabels() {
    const versionEl = $('#version-line');
    if (versionEl) versionEl.textContent = '算法内核 v' + ALGORITHM_VERSION;
    const footerEl = $('#footer-line');
    if (footerEl) footerEl.textContent = 'MirrorPin · 算法内核 v' + ALGORITHM_VERSION + ' · 图片与结果只留在当前设备';
  }

  function updateQualityLabels() {
    const scene = selectedValue('scene', DEFAULT_SCENE);
    const sceneProfile = resolveSceneProfile(scene);
    const maxBase = sceneProfile && sceneProfile.maxColors ? sceneProfile.maxColors : 32;
    const std = resolveQualityProfile('standard', scene);
    const less = resolveQualityProfile('less', scene);
    const min = resolveQualityProfile('minimal', scene);
    const stdColors = (std && std.advanced && std.advanced.maxColors) || maxBase;
    const lessColors = (less && less.advanced && less.advanced.maxColors) || Math.round(maxBase * 0.75);
    const minColors = (min && min.advanced && min.advanced.maxColors) || Math.round(maxBase * 0.5);

    const stdEl = $('#quality-copy-standard');
    const lessEl = $('#quality-copy-less');
    const minEl = $('#quality-copy-minimal');
    if (stdEl) stdEl.textContent = '≤' + stdColors + ' 色 · 留高光';
    if (lessEl) lessEl.textContent = '≤' + lessColors + ' 色 · 少于 5 豆合并';
    if (minEl) minEl.textContent = '≤' + minColors + ' 色 · 少于 10 豆合并';
  }

  function updateChoiceState() {
    $$('.choice-card').forEach((card) => {
      const input = card.querySelector('input');
      if (card.classList) card.classList.toggle('selected', Boolean(input && input.checked));
    });
  }

  function updateGenerateState() {
    const ready = Boolean(state.file) && !state.generating;
    const cta = $('#generate-cta');
    if (cta) cta.disabled = !ready;
    if (state.file && !state.generating) {
      setStatus('generate-status', '构图与参数已就绪，点击即可本地生成。');
    }
  }

  function decodeBlobToCanvas(blob) {
    if (typeof createImageBitmap === 'function') {
      return createImageBitmap(blob).then((bmp) => {
        const canvas = document.createElement('canvas');
        canvas.width = bmp.width;
        canvas.height = bmp.height;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(bmp, 0, 0);
        if (typeof bmp.close === 'function') bmp.close();
        return canvas;
      });
    }
    return new Promise((resolve, reject) => {
      const image = new Image();
      const url = URL.createObjectURL(blob);
      image.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(image, 0, 0);
        URL.revokeObjectURL(url);
        resolve(canvas);
      };
      image.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('图片解码失败。'));
      };
      image.src = url;
    });
  }

  function extractRgbaFromCanvas(canvas) {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return {
      width: canvas.width,
      height: canvas.height,
      data: new Uint8ClampedArray(imageData.data),
    };
  }

  function clampCropRect(rect, imgW, imgH) {
    const minSize = Math.min(imgW, imgH, Math.max(8, Math.round(Math.min(imgW, imgH) * 0.08)));
    let w = Math.max(minSize, Math.min(imgW, Math.round(rect.width)));
    let h = Math.max(minSize, Math.min(imgH, Math.round(rect.height)));
    let x = Math.max(0, Math.min(imgW - w, Math.round(rect.x)));
    let y = Math.max(0, Math.min(imgH - h, Math.round(rect.y)));
    return { x: x, y: y, width: w, height: h };
  }

  function isFullImageCrop(rect, imgW, imgH) {
    return !rect || (rect.x === 0 && rect.y === 0 && rect.width === imgW && rect.height === imgH);
  }

  function updateCompositionPreview() {
    const box = $('#composition-box');
    if (!state.sourceCanvas || !state.sourceWidth || !state.sourceHeight) {
      if (box) box.hidden = true;
      return;
    }
    if (box) box.hidden = false;

    const imgW = state.sourceWidth;
    const imgH = state.sourceHeight;
    const spec = currentBoardSpec();
    const compOpt = currentCompositionOption();
    const layout = resolveComposition(imgW, imgH, spec.w, spec.h, compOpt);

    const resetBtn = $('#crop-reset');
    const customCrop = !isFullImageCrop(state.crop, imgW, imgH);
    if (resetBtn) resetBtn.hidden = !customCrop;

    const dimsEl = $('#crop-dims');
    if (dimsEl) {
      dimsEl.textContent = customCrop
        ? (state.crop.width + '×' + state.crop.height + ' px')
        : ('整图 ' + imgW + '×' + imgH);
    }

    const layoutPill = $('#board-layout-pill');
    if (layoutPill) {
      layoutPill.textContent = '占 ' + layout.content.width + '×' + layout.content.height + ' / ' + spec.w + '×' + spec.h;
    }

    const noteEl = $('#composition-note');
    if (noteEl) {
      if (layout.mode === 'contain') {
        const padded = layout.content.width < spec.w || layout.content.height < spec.h;
        noteEl.textContent = padded
          ? '完整放入整张选区，边缘留白自动设为空格、不计入采购清单。'
          : '选区比例与板子一致，刚好完整铺满，无裁切。';
      } else {
        const cropped = layout.source.width < (state.crop ? state.crop.width : imgW)
          || layout.source.height < (state.crop ? state.crop.height : imgH);
        noteEl.textContent = cropped
          ? '按板规比例居中铺满，红框内为实际进入生成的区域。'
          : '已按板规比例铺满整板。';
      }
    }

    drawCropCanvas(layout);
    drawBoardPreviewCanvas(layout, spec);
  }

  function drawCropCanvas(layout) {
    const canvas = $('#crop-canvas');
    if (!canvas || !state.sourceCanvas || typeof canvas.getContext !== 'function') return;
    const imgW = state.sourceWidth;
    const imgH = state.sourceHeight;
    const maxDisplayW = 420;
    const maxDisplayH = 300;
    const scale = Math.min(maxDisplayW / imgW, maxDisplayH / imgH, 1);
    const dw = Math.max(1, Math.round(imgW * scale));
    const dh = Math.max(1, Math.round(imgH * scale));
    state.cropScale = scale;

    canvas.width = dw;
    canvas.height = dh;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, dw, dh);
    ctx.drawImage(state.sourceCanvas, 0, 0, dw, dh);

    const activeRect = state.crop || { x: 0, y: 0, width: imgW, height: imgH };
    const sx = layout.source.x * scale;
    const sy = layout.source.y * scale;
    const sw = layout.source.width * scale;
    const sh = layout.source.height * scale;

    // 暗化不在最终生成源框内的区域
    ctx.save();
    ctx.fillStyle = 'rgba(20, 16, 14, 0.45)';
    ctx.beginPath();
    ctx.rect(0, 0, dw, dh);
    ctx.rect(sx, sy, sw, sh);
    ctx.fill('evenodd');
    ctx.restore();

    // 若 cover 模式在手选框内二次收紧，用虚线标出手动选区外框
    if (state.crop && layout.mode === 'cover') {
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 4]);
      ctx.strokeRect(
        activeRect.x * scale + 0.5,
        activeRect.y * scale + 0.5,
        Math.max(1, activeRect.width * scale - 1),
        Math.max(1, activeRect.height * scale - 1),
      );
      ctx.restore();
    }

    // 最终实际取景红框
    const bx = activeRect.x * scale;
    const by = activeRect.y * scale;
    const bw = Math.max(2, activeRect.width * scale);
    const bh = Math.max(2, activeRect.height * scale);

    ctx.save();
    ctx.strokeStyle = '#e85d4c';
    ctx.lineWidth = 2;
    ctx.strokeRect(sx + 1, sy + 1, Math.max(1, sw - 2), Math.max(1, sh - 2));

    // 三分辅助线
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.lineWidth = 1;
    for (let i = 1; i <= 2; i++) {
      ctx.beginPath();
      ctx.moveTo(sx + (sw * i) / 3, sy);
      ctx.lineTo(sx + (sw * i) / 3, sy + sh);
      ctx.moveTo(sx, sy + (sh * i) / 3);
      ctx.lineTo(sx + sw, sy + (sh * i) / 3);
      ctx.stroke();
    }

    // 四角可拖拽手柄（作用在手动选区上）
    const handle = 9;
    const corners = [
      [bx, by],
      [bx + bw, by],
      [bx, by + bh],
      [bx + bw, by + bh],
    ];
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#e85d4c';
    ctx.lineWidth = 2;
    corners.forEach((pt) => {
      const hx = Math.max(handle / 2 + 1, Math.min(dw - handle / 2 - 1, pt[0]));
      const hy = Math.max(handle / 2 + 1, Math.min(dh - handle / 2 - 1, pt[1]));
      ctx.fillRect(hx - handle / 2, hy - handle / 2, handle, handle);
      ctx.strokeRect(hx - handle / 2, hy - handle / 2, handle, handle);
    });
    ctx.restore();
  }

  function drawBoardPreviewCanvas(layout, spec) {
    const canvas = $('#board-preview-canvas');
    if (!canvas || !state.sourceCanvas || typeof canvas.getContext !== 'function') return;
    const maxEdge = 188;
    const ratio = spec.w / spec.h;
    const w = ratio >= 1 ? maxEdge : Math.max(40, Math.round(maxEdge * ratio));
    const h = ratio >= 1 ? Math.max(40, Math.round(maxEdge / ratio)) : maxEdge;
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = '#f5f3ef';
    ctx.fillRect(0, 0, w, h);

    // 绘制落板实际图像区域
    const dx = (layout.content.x / spec.w) * w;
    const dy = (layout.content.y / spec.h) * h;
    const dw = (layout.content.width / spec.w) * w;
    const dh = (layout.content.height / spec.h) * h;

    ctx.drawImage(
      state.sourceCanvas,
      layout.source.x,
      layout.source.y,
      layout.source.width,
      layout.source.height,
      dx,
      dy,
      dw,
      dh,
    );

    // 淡红板界示意（每 29 格）
    const boardInterval = nonNegativeValue('render-board', 29);
    if (boardInterval > 0) {
      ctx.strokeStyle = 'rgba(200, 40, 40, 0.35)';
      ctx.lineWidth = 1;
      for (let gx = boardInterval; gx < spec.w; gx += boardInterval) {
        const px = Math.round((gx / spec.w) * w) + 0.5;
        ctx.beginPath();
        ctx.moveTo(px, 0);
        ctx.lineTo(px, h);
        ctx.stroke();
      }
      for (let gy = boardInterval; gy < spec.h; gy += boardInterval) {
        const py = Math.round((gy / spec.h) * h) + 0.5;
        ctx.beginPath();
        ctx.moveTo(0, py);
        ctx.lineTo(w, py);
        ctx.stroke();
      }
    }
  }

  function pointerToImageCoords(canvas, event) {
    const rect = canvas.getBoundingClientRect();
    const nx = rect.width > 0 ? (event.clientX - rect.left) / rect.width : 0;
    const ny = rect.height > 0 ? (event.clientY - rect.top) / rect.height : 0;
    return {
      x: Math.max(0, Math.min(state.sourceWidth, nx * state.sourceWidth)),
      y: Math.max(0, Math.min(state.sourceHeight, ny * state.sourceHeight)),
    };
  }

  function detectCropHandle(pt, box) {
    const tol = Math.max(12, 18 / (state.cropScale || 1));
    const left = Math.abs(pt.x - box.x) <= tol;
    const right = Math.abs(pt.x - (box.x + box.width)) <= tol;
    const top = Math.abs(pt.y - box.y) <= tol;
    const bottom = Math.abs(pt.y - (box.y + box.height)) <= tol;
    if (top && left) return 'nw';
    if (top && right) return 'ne';
    if (bottom && left) return 'sw';
    if (bottom && right) return 'se';
    if (top && pt.x > box.x && pt.x < box.x + box.width) return 'n';
    if (bottom && pt.x > box.x && pt.x < box.x + box.width) return 's';
    if (left && pt.y > box.y && pt.y < box.y + box.height) return 'w';
    if (right && pt.y > box.y && pt.y < box.y + box.height) return 'e';
    if (pt.x >= box.x && pt.x <= box.x + box.width && pt.y >= box.y && pt.y <= box.y + box.height) {
      return isFullImageCrop(state.crop, state.sourceWidth, state.sourceHeight) ? 'new' : 'move';
    }
    return 'new';
  }

  function bindCropInteraction() {
    const canvas = $('#crop-canvas');
    if (!canvas || typeof canvas.addEventListener !== 'function') return;

    canvas.addEventListener('pointerdown', (event) => {
      if (!state.sourceCanvas) return;
      event.preventDefault();
      if (typeof canvas.setPointerCapture === 'function') {
        try { canvas.setPointerCapture(event.pointerId); } catch (_) {}
      }
      const pt = pointerToImageCoords(canvas, event);
      const base = state.crop || { x: 0, y: 0, width: state.sourceWidth, height: state.sourceHeight };
      const mode = detectCropHandle(pt, base);
      state.cropDrag = {
        pointerId: event.pointerId,
        mode: mode,
        startPt: pt,
        startBox: { x: base.x, y: base.y, width: base.width, height: base.height },
      };
    });

    canvas.addEventListener('pointermove', (event) => {
      if (!state.cropDrag || state.cropDrag.pointerId !== event.pointerId) return;
      event.preventDefault();
      const pt = pointerToImageCoords(canvas, event);
      const drag = state.cropDrag;
      const b = drag.startBox;
      const imgW = state.sourceWidth;
      const imgH = state.sourceHeight;
      let x0 = b.x;
      let y0 = b.y;
      let x1 = b.x + b.width;
      let y1 = b.y + b.height;
      const dx = pt.x - drag.startPt.x;
      const dy = pt.y - drag.startPt.y;

      if (drag.mode === 'new') {
        x0 = Math.min(drag.startPt.x, pt.x);
        y0 = Math.min(drag.startPt.y, pt.y);
        x1 = Math.max(drag.startPt.x, pt.x);
        y1 = Math.max(drag.startPt.y, pt.y);
      } else if (drag.mode === 'move') {
        const nx = Math.max(0, Math.min(imgW - b.width, b.x + dx));
        const ny = Math.max(0, Math.min(imgH - b.height, b.y + dy));
        state.crop = clampCropRect({ x: nx, y: ny, width: b.width, height: b.height }, imgW, imgH);
        updateCompositionPreview();
        return;
      } else {
        if (drag.mode.indexOf('w') >= 0) x0 = Math.min(x1 - 8, Math.max(0, pt.x));
        if (drag.mode.indexOf('e') >= 0) x1 = Math.max(x0 + 8, Math.min(imgW, pt.x));
        if (drag.mode.indexOf('n') >= 0) y0 = Math.min(y1 - 8, Math.max(0, pt.y));
        if (drag.mode.indexOf('s') >= 0) y1 = Math.max(y0 + 8, Math.min(imgH, pt.y));
      }

      if (x1 - x0 >= 8 && y1 - y0 >= 8) {
        const clamped = clampCropRect({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 }, imgW, imgH);
        state.crop = isFullImageCrop(clamped, imgW, imgH) ? null : clamped;
        updateCompositionPreview();
      }
    });

    const endDrag = (event) => {
      if (!state.cropDrag || state.cropDrag.pointerId !== event.pointerId) return;
      state.cropDrag = null;
    };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
  }

  function showSelectedFile(file) {
    if (!file || !/^image\/(png|jpeg|webp)$/.test(file.type)) {
      setStatus('upload-status', '请选择 PNG、JPG 或 WebP 图片。', 'error');
      return;
    }
    state.file = file;
    state.crop = null;
    if (state.previewUrl && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(state.previewUrl);
    state.previewUrl = URL.createObjectURL(file);

    const preview = $('#source-preview');
    if (preview) {
      preview.src = state.previewUrl;
      preview.hidden = false;
    }
    const summary = $('#file-summary');
    if (summary) {
      summary.textContent = file.name;
      summary.hidden = false;
    }
    const mark = $('.upload-mark');
    if (mark && mark.classList) mark.classList.add('is-selected');
    setStatus('upload-status', '正在读取图片尺寸……');
    updateGenerateState();

    decodeBlobToCanvas(file).then((canvas) => {
      if (state.file !== file) return;
      state.sourceCanvas = canvas;
      state.sourceWidth = canvas.width;
      state.sourceHeight = canvas.height;
      setStatus('upload-status', '已载入 ' + canvas.width + ' × ' + canvas.height + ' 像素，可在下方确认构图或拖动红框局部裁图。', 'success');
      updateCompositionPreview();
    }).catch((err) => {
      if (state.file !== file) return;
      state.sourceCanvas = null;
      state.sourceWidth = 0;
      state.sourceHeight = 0;
      setStatus('upload-status', '图片预览解码失败：' + (err && err.message ? err.message : '请换一张图重试。'), 'error');
    });
  }

  function cloneGrid(grid) {
    return {
      rows: grid.rows,
      cols: grid.cols,
      colorCount: grid.colorCount,
      cells: grid.cells.map((row) => row.map((c) => ({ code: c.code, hex: c.hex, external: Boolean(c.external) }))),
    };
  }

  function recountGridColors(grid) {
    const set = new Set();
    for (let y = 0; y < grid.rows; y += 1) {
      for (let x = 0; x < grid.cols; x += 1) {
        const cell = grid.cells[y][x];
        if (!cell.external && cell.code) set.add(cell.code);
      }
    }
    grid.colorCount = set.size;
  }

  function pushUndoSnapshot() {
    if (!state.grid) return;
    state.undoStack.push(cloneGrid(state.grid));
    if (state.undoStack.length > 30) state.undoStack.shift();
    updateHistoryButtons();
  }

  function updateHistoryButtons() {
    const undoBtn = $('#edit-undo');
    const resetBtn = $('#edit-reset');
    if (undoBtn) undoBtn.disabled = state.undoStack.length === 0;
    if (resetBtn) resetBtn.disabled = state.undoStack.length === 0;
  }

  function hexToRgb(hex) {
    const clean = String(hex || '000000').replace('#', '');
    return {
      r: parseInt(clean.slice(0, 2), 16) || 0,
      g: parseInt(clean.slice(2, 4), 16) || 0,
      b: parseInt(clean.slice(4, 6), 16) || 0,
    };
  }

  function colorDistance(hexA, hexB) {
    const a = hexToRgb(hexA);
    const b = hexToRgb(hexB);
    if (typeof api.ciede2000 === 'function' && typeof api.srgbToLab === 'function') {
      return api.ciede2000(api.srgbToLab(a), api.srgbToLab(b));
    }
    return Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b);
  }

  function findNearestUsedMaterial(sourceRow, materials) {
    let best = null;
    let bestDist = Infinity;
    for (let i = 0; i < materials.length; i += 1) {
      const candidate = materials[i];
      if (candidate.code === sourceRow.code) continue;
      const d = colorDistance(sourceRow.hex, candidate.hex);
      if (d < bestDist || (d === bestDist && candidate.count > (best ? best.count : -1))) {
        bestDist = d;
        best = candidate;
      }
    }
    return best;
  }

  function mergeColorInGrid(sourceCode, targetRow) {
    if (!state.grid || !targetRow || sourceCode === targetRow.code) return;
    pushUndoSnapshot();
    let replaced = 0;
    for (let y = 0; y < state.grid.rows; y += 1) {
      for (let x = 0; x < state.grid.cols; x += 1) {
        const cell = state.grid.cells[y][x];
        if (!cell.external && cell.code === sourceCode) {
          cell.code = targetRow.code;
          cell.hex = targetRow.hex;
          replaced += 1;
        }
      }
    }
    recountGridColors(state.grid);
    if (state.highlightCode === sourceCode) state.highlightCode = targetRow.code;
    renderResult();
    setStatus('save-status', '已将 ' + sourceCode + '（' + replaced + ' 豆）并入最相近色 ' + targetRow.code + '，可点上方「撤销」恢复。', 'success');
  }

  // 与 src/render/node.ts 保持一致的图纸渲染器，支持可选临时高亮遮罩（导出时传 highlightCode: null）
  function renderNativePatternCanvas(grid, options) {
    const opts = options || {};
    const cell = opts.cell || 40;
    const board = opts.board === undefined ? 29 : opts.board;
    const gutter = opts.gutter || 42;
    const codeFont = opts.codeFont || 14;
    const coordFont = opts.coordFont || 12;
    const showCodes = opts.showCodes !== false;
    const showCoords = opts.showCoords !== false;
    const highlightCode = opts.highlightCode || null;
    const width = gutter + grid.cols * cell + 6;
    const height = gutter + grid.rows * cell + 6;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    const fontFamily = 'Arial, Helvetica, sans-serif';

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = codeFont + 'px ' + fontFamily;

    const textColor = (hex) => {
      const rgb = hexToRgb(hex);
      const luminance = 0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b;
      return luminance > 140 ? '#000000' : '#ffffff';
    };

    for (let y = 0; y < grid.rows; y += 1) {
      for (let x = 0; x < grid.cols; x += 1) {
        const cellData = grid.cells[y][x];
        const x0 = gutter + x * cell;
        const y0 = gutter + y * cell;
        if (cellData.external) {
          ctx.fillStyle = (x + y) % 2 === 0 ? '#f5f5f5' : '#ededed';
          ctx.fillRect(x0, y0, cell, cell);
          continue;
        }
        const dimmed = highlightCode && cellData.code !== highlightCode;
        ctx.save();
        if (dimmed) ctx.globalAlpha = 0.2;
        ctx.fillStyle = '#' + cellData.hex;
        ctx.fillRect(x0, y0, cell, cell);
        if (showCodes && cellData.code) {
          ctx.fillStyle = textColor(cellData.hex);
          ctx.fillText(cellData.code, x0 + cell / 2, y0 + cell / 2);
        }
        ctx.restore();
        if (highlightCode && cellData.code === highlightCode) {
          ctx.strokeStyle = '#e85d4c';
          ctx.lineWidth = Math.max(2, Math.round(cell * 0.08));
          ctx.strokeRect(x0 + 1, y0 + 1, cell - 2, cell - 2);
        }
      }
    }

    const line = (x, y, lineWidth, lineHeight, color) => {
      ctx.fillStyle = color;
      ctx.fillRect(x, y, lineWidth, lineHeight);
    };
    for (let x = 0; x <= grid.cols; x += 1) {
      const major = x % 10 === 0;
      const isBoard = board > 0 && x % board === 0;
      line(gutter + x * cell, gutter, isBoard ? 3 : major ? 2 : 1, grid.rows * cell, isBoard ? '#c82828' : major ? '#6e6e6e' : '#cdcdcd');
    }
    for (let y = 0; y <= grid.rows; y += 1) {
      const major = y % 10 === 0;
      const isBoard = board > 0 && y % board === 0;
      line(gutter, gutter + y * cell, grid.cols * cell, isBoard ? 3 : major ? 2 : 1, isBoard ? '#c82828' : major ? '#6e6e6e' : '#cdcdcd');
    }

    if (showCoords) {
      ctx.fillStyle = '#464646';
      ctx.font = coordFont + 'px ' + fontFamily;
      ctx.textBaseline = 'alphabetic';
      for (let x = 0; x < grid.cols; x += 1) {
        if (x !== 0 && (x + 1) % 5 !== 0) continue;
        ctx.fillText(String(x + 1), gutter + x * cell + cell / 2, 14);
      }
      ctx.textBaseline = 'middle';
      for (let y = 0; y < grid.rows; y += 1) {
        if (y !== 0 && (y + 1) % 5 !== 0) continue;
        ctx.fillText(String(y + 1), 14, gutter + y * cell + cell / 2);
      }
    }
    return canvas;
  }

  function drawCompareCanvas(canvas) {
    const grid = state.grid;
    const cell = 14;
    const width = grid.cols * cell;
    const height = grid.rows * cell;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const ctx = canvas.getContext('2d');

    // 右侧（底图）：拼豆图纸色块
    for (let y = 0; y < grid.rows; y += 1) {
      for (let x = 0; x < grid.cols; x += 1) {
        const c = grid.cells[y][x];
        ctx.fillStyle = c.external ? ((x + y) % 2 === 0 ? '#f3f1ed' : '#e8e5df') : ('#' + c.hex);
        ctx.fillRect(x * cell, y * cell, cell, cell);
      }
    }
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.08)';
    ctx.lineWidth = 1;
    for (let x = 0; x <= grid.cols; x += 1) {
      ctx.beginPath();
      ctx.moveTo(x * cell + 0.5, 0);
      ctx.lineTo(x * cell + 0.5, height);
      ctx.stroke();
    }
    for (let y = 0; y <= grid.rows; y += 1) {
      ctx.beginPath();
      ctx.moveTo(0, y * cell + 0.5);
      ctx.lineTo(width, y * cell + 0.5);
      ctx.stroke();
    }

    // 左侧（裁剪蒙版）：原图精准对齐到 composition.content
    const splitX = Math.round((state.comparePercent / 100) * width);
    if (state.sourceCanvas && splitX > 0) {
      const comp = (state.meta && state.meta.composition) || resolveComposition(
        state.sourceWidth || state.sourceCanvas.width,
        state.sourceHeight || state.sourceCanvas.height,
        grid.cols,
        grid.rows,
        (state.meta && state.meta.compositionInput) || { mode: 'contain' },
      );
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, splitX, height);
      ctx.clip();
      ctx.fillStyle = '#f5f3ef';
      ctx.fillRect(0, 0, splitX, height);
      ctx.drawImage(
        state.sourceCanvas,
        comp.source.x,
        comp.source.y,
        comp.source.width,
        comp.source.height,
        comp.content.x * cell,
        comp.content.y * cell,
        comp.content.width * cell,
        comp.content.height * cell,
      );
      ctx.restore();
    }

    // 分割线与标签
    ctx.fillStyle = '#e85d4c';
    ctx.fillRect(Math.max(0, splitX - 1), 0, 3, height);
    ctx.fillStyle = 'rgba(20, 18, 16, 0.65)';
    ctx.fillRect(10, 10, 52, 24);
    ctx.fillRect(Math.max(70, width - 62), 10, 52, 24);
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 12px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('原图', 36, 22);
    ctx.fillText('图纸', Math.max(96, width - 36), 22);

    return canvas;
  }

  function formatNumber(value) {
    return Number(value).toLocaleString('zh-CN');
  }

  function gridSummary(grid) {
    return grid.cols + ' × ' + grid.rows + ' 格';
  }

  function renderMaterialsCanvas(materials) {
    const padding = 56;
    const width = 1400;
    const titleHeight = 118;
    const headerHeight = 54;
    const rowHeight = 54;
    const height = titleHeight + headerHeight + materials.length * rowHeight + padding;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    const palette = state.meta.palette === 'mard291' ? 'MARD 291' : 'MARD 221';
    const total = materials.reduce((sum, row) => sum + row.count, 0);

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#1f1b18';
    ctx.font = '700 32px Arial, Helvetica, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillText('MirrorPin 材料清单', padding, 42);
    ctx.fillStyle = '#77706a';
    ctx.font = '18px Arial, Helvetica, sans-serif';
    ctx.fillText(gridSummary(state.grid) + ' · ' + palette + ' · ' + materials.length + ' 色 · 合计 ' + formatNumber(total) + ' 豆 · 内核 v' + ALGORITHM_VERSION, padding, 86);

    const headerY = titleHeight;
    ctx.fillStyle = '#f3efeb';
    ctx.fillRect(0, headerY, width, headerHeight);
    ctx.fillStyle = '#665f59';
    ctx.font = '700 18px Arial, Helvetica, sans-serif';
    ctx.fillText('色号', padding, headerY + headerHeight / 2);
    ctx.fillText('色值', 260, headerY + headerHeight / 2);
    ctx.textAlign = 'right';
    ctx.fillText('用量（豆）', width - padding, headerY + headerHeight / 2);
    ctx.textAlign = 'left';

    materials.forEach((row, index) => {
      const y = headerY + headerHeight + index * rowHeight;
      if (index % 2 === 1) {
        ctx.fillStyle = '#fbfaf8';
        ctx.fillRect(0, y, width, rowHeight);
      }
      ctx.strokeStyle = '#e8e2dc';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padding, y + rowHeight);
      ctx.lineTo(width - padding, y + rowHeight);
      ctx.stroke();

      ctx.fillStyle = '#' + row.hex;
      ctx.fillRect(260, y + 13, 28, 28);
      ctx.strokeStyle = '#bcb5ae';
      ctx.strokeRect(260, y + 13, 28, 28);
      ctx.fillStyle = '#26211d';
      ctx.font = '700 22px Arial, Helvetica, sans-serif';
      ctx.fillText(row.code, padding, y + rowHeight / 2);
      ctx.fillStyle = '#6f6862';
      ctx.font = '20px Arial, Helvetica, sans-serif';
      ctx.fillText('#' + row.hex, 310, y + rowHeight / 2);
      ctx.textAlign = 'right';
      ctx.fillStyle = '#26211d';
      ctx.font = '700 20px Arial, Helvetica, sans-serif';
      ctx.fillText(formatNumber(row.count), width - padding, y + rowHeight / 2);
      ctx.textAlign = 'left';
    });
    return canvas;
  }

  function makeFullCanvas(highlightCode) {
    return renderNativePatternCanvas(state.grid, {
      cell: state.meta.renderCell,
      board: state.meta.renderBoard,
      showCodes: true,
      showCoords: true,
      codeFont: 14,
      coordFont: 12,
      highlightCode: highlightCode || null,
    });
  }

  function syncBrushBar(materials) {
    const bar = $('#paint-palette-bar');
    if (!bar) return;
    bar.hidden = state.viewMode !== 'pattern' || state.tool !== 'paint';
    if (!state.brush && materials.length > 0) {
      state.brush = { code: materials[0].code, hex: materials[0].hex };
    }
    const swatchEl = $('#active-brush-swatch');
    const codeEl = $('#active-brush-code');
    if (swatchEl && state.brush) swatchEl.style.backgroundColor = '#' + state.brush.hex;
    if (codeEl) codeEl.textContent = state.brush ? state.brush.code : '未选色';

    const select = $('#brush-all-select');
    if (select && select.options && select.options.length === 0) {
      const list = state.meta && state.meta.palette === 'mard291' ? MARD291 : MARD221;
      list.forEach((sw) => {
        const opt = document.createElement('option');
        opt.value = sw.code + '|' + sw.hex;
        opt.textContent = sw.code + ' (#' + sw.hex + ')';
        select.appendChild(opt);
      });
    }
    if (select && state.brush) {
      select.value = state.brush.code + '|' + state.brush.hex;
    }

    const usedWrap = $('#used-swatches');
    if (usedWrap) {
      setChildren(usedWrap, null);
      materials.slice(0, 36).forEach((row) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'swatch-pill' + (state.brush && state.brush.code === row.code ? ' is-selected' : '');
        const dot = document.createElement('span');
        dot.className = 'swatch-dot';
        dot.style.backgroundColor = '#' + row.hex;
        btn.append(dot, document.createTextNode(row.code));
        btn.addEventListener('click', () => {
          state.brush = { code: row.code, hex: row.hex };
          syncBrushBar(materials);
        });
        usedWrap.appendChild(btn);
      });
    }
  }

  function syncHighlightBanner(materials) {
    const banner = $('#highlight-banner');
    const label = $('#highlight-label');
    if (!banner || !label) return;
    if (!state.highlightCode || state.viewMode !== 'pattern') {
      banner.hidden = true;
      return;
    }
    const found = materials.find((m) => m.code === state.highlightCode);
    if (!found) {
      state.highlightCode = null;
      banner.hidden = true;
      return;
    }
    label.textContent = '已高亮 ' + found.code + '（共 ' + formatNumber(found.count) + ' 豆）· 导出 PNG 时不会保留遮罩';
    banner.hidden = false;
  }

  function applyZoomToCanvas(canvas, holder) {
    if (!canvas || !holder) return;
    if (state.zoom > 1) {
      if (holder.classList) holder.classList.add('is-zoomed');
      const baseW = Math.max(300, (holder.clientWidth || 340) - 24);
      canvas.style.width = Math.round(baseW * state.zoom) + 'px';
    } else {
      if (holder.classList) holder.classList.remove('is-zoomed');
      canvas.style.width = '';
    }
  }

  function handlePatternCanvasClick(canvas, event) {
    if (!state.grid || state.viewMode !== 'pattern') return;
    const gutter = 42;
    const cell = state.meta.renderCell;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const px = ((event.clientX - rect.left) / rect.width) * canvas.width;
    const py = ((event.clientY - rect.top) / rect.height) * canvas.height;
    const gx = Math.floor((px - gutter) / cell);
    const gy = Math.floor((py - gutter) / cell);
    if (gx < 0 || gx >= state.grid.cols || gy < 0 || gy >= state.grid.rows) return;
    const target = state.grid.cells[gy][gx];

    if (state.tool === 'view') {
      if (target.external || !target.code) {
        state.highlightCode = null;
      } else {
        state.highlightCode = state.highlightCode === target.code ? null : target.code;
      }
      renderResult();
      return;
    }

    if (state.tool === 'eyedropper') {
      if (!target.external && target.code) {
        state.brush = { code: target.code, hex: target.hex };
        setEditTool('paint');
        setStatus('save-status', '已吸取色号 ' + target.code + '，现在轻点豆格即可点改。', 'success');
      }
      return;
    }

    if (state.tool === 'paint') {
      if (!state.brush) return;
      if (!target.external && target.code === state.brush.code) return;
      pushUndoSnapshot();
      state.grid.cells[gy][gx] = { code: state.brush.code, hex: state.brush.hex, external: false };
      recountGridColors(state.grid);
      renderResult();
      return;
    }

    if (state.tool === 'erase') {
      if (target.external) return;
      pushUndoSnapshot();
      state.grid.cells[gy][gx] = { code: '', hex: '', external: true };
      recountGridColors(state.grid);
      renderResult();
    }
  }

  function renderResultCanvas(materials) {
    const holder = $('#pattern-preview');
    if (!holder || !state.grid) return;
    const editBar = $('#edit-bar');
    const compareBar = $('#compare-controls');
    const zoomGroup = $('#zoom-group');
    const tip = $('#canvas-tip');

    if (editBar) editBar.hidden = state.viewMode !== 'pattern';
    if (compareBar) compareBar.hidden = state.viewMode !== 'compare';
    if (zoomGroup) zoomGroup.hidden = state.viewMode !== 'pattern';

    if (state.viewMode === 'compare') {
      const compareCanvas = document.createElement('canvas');
      compareCanvas.style.touchAction = 'none';
      drawCompareCanvas(compareCanvas);
      let draggingCompare = false;
      const updateFromPointer = (event) => {
        const rect = compareCanvas.getBoundingClientRect();
        if (!rect.width) return;
        const pct = Math.max(0, Math.min(100, Math.round(((event.clientX - rect.left) / rect.width) * 100)));
        state.comparePercent = pct;
        const slider = $('#compare-slider');
        if (slider) slider.value = String(pct);
        drawCompareCanvas(compareCanvas);
      };
      compareCanvas.addEventListener('pointerdown', (event) => {
        event.preventDefault();
        draggingCompare = true;
        if (typeof compareCanvas.setPointerCapture === 'function') {
          try { compareCanvas.setPointerCapture(event.pointerId); } catch (_) {}
        }
        updateFromPointer(event);
      });
      compareCanvas.addEventListener('pointermove', (event) => {
        if (!draggingCompare) return;
        event.preventDefault();
        updateFromPointer(event);
      });
      compareCanvas.addEventListener('pointerup', () => { draggingCompare = false; });
      compareCanvas.addEventListener('pointercancel', () => { draggingCompare = false; });
      setChildren(holder, compareCanvas);
      if (holder.classList) holder.classList.remove('is-zoomed');
      if (tip) tip.textContent = '拖动滑块或直接在画面上左右滑动，逐格核对五官轮廓与构图位置。';
      return;
    }

    // 保留原尺寸 backing store，确保长按保存和相册接口始终拿到高清图纸
    const preview = makeFullCanvas(state.highlightCode);
    preview.addEventListener('click', (event) => handlePatternCanvasClick(preview, event));
    setChildren(holder, preview);
    applyZoomToCanvas(preview, holder);

    if (tip) {
      if (state.tool === 'paint') tip.textContent = '当前为「点改画笔」：放大到 2×/3× 后轻点任意豆格可精细修五官或高光。';
      else if (state.tool === 'eyedropper') tip.textContent = '当前为「吸管取色」：轻点图纸上任意豆格即可吸取对应色号。';
      else if (state.tool === 'erase') tip.textContent = '当前为「橡皮擦」：轻点豆格可清为空白背景格（不计入材料清单）。';
      else tip.textContent = '提示：点击豆格或下方材料表可高亮定位；切换到「点改画笔」可轻触微调细节。';
    }
    syncHighlightBanner(materials);
  }

  function renderResult() {
    const grid = state.grid;
    if (!grid) return;
    const materials = countGridMaterials(grid);
    const total = materials.reduce((sum, row) => sum + row.count, 0);
    const palette = state.meta.palette === 'mard291' ? 'MARD 291' : 'MARD 221';
    const resolvedScene = (state.meta.diagnostics && state.meta.diagnostics.resolvedScene) || state.meta.scene;
    const sceneName = SCENE_LABELS[resolvedScene] || SCENE_LABELS[state.meta.scene] || '人物 / 动漫';
    const resampleName = state.meta.diagnostics && state.meta.diagnostics.resampleMethod
      ? (RESAMPLE_LABELS[state.meta.diagnostics.resampleMethod] || state.meta.diagnostics.resampleMethod)
      : '';
    const compMode = state.meta.composition && state.meta.composition.mode === 'cover' ? '居中铺满' : '完整放入';

    const summaryEl = $('#result-summary');
    if (summaryEl) {
      summaryEl.innerHTML = '<strong>' + grid.cols + ' × ' + grid.rows + '</strong><span>格</span><span>·</span><strong>'
        + materials.length + '</strong><span>色</span><span>·</span><span>合计</span><strong>' + formatNumber(total)
        + '</strong><span>豆</span><span>·</span><span>' + palette + '</span><span>·</span><span>' + sceneName
        + (resampleName ? ('（' + resampleName + '）') : '') + ' / ' + compMode + '</span>';
    }

    const gapBanner = $('#tone-gap-banner');
    const gapText = $('#tone-gap-text');
    const gap = state.meta.diagnostics && state.meta.diagnostics.neutralToneGap;
    if (gapBanner && gapText) {
      if (gap && state.meta.palette === 'mard221') {
        gapText.textContent = '检测到当前画面暗灰发色处于 MARD 221 色阶跨度区（' + gap.darkerCode + ' → ' + gap.pivotCode + ' → ' + gap.lighterCode + '），切换到 MARD 291 可进一步增加暗部层次。';
        gapBanner.hidden = false;
      } else {
        gapBanner.hidden = true;
      }
    }
    const countBadge = $('#material-count');
    if (countBadge) countBadge.textContent = materials.length + ' 色 · ' + formatNumber(total) + ' 豆';

    syncBrushBar(materials);
    renderResultCanvas(materials);
    updateHistoryButtons();

    const tbody = $('#material-table tbody');
    if (tbody) {
      setChildren(tbody, null);
      materials.forEach((row) => {
        const tr = document.createElement('tr');
        if (state.highlightCode === row.code && tr.classList) tr.classList.add('is-highlighted');
        tr.addEventListener('click', () => {
          state.viewMode = 'pattern';
          syncViewTabs();
          state.highlightCode = state.highlightCode === row.code ? null : row.code;
          renderResult();
        });

        const code = document.createElement('td');
        code.textContent = row.code;

        const color = document.createElement('td');
        const swatch = document.createElement('span');
        swatch.className = 'swatch';
        swatch.style.backgroundColor = '#' + row.hex;
        swatch.title = '#' + row.hex;
        color.appendChild(swatch);
        color.appendChild(document.createTextNode(' #' + row.hex));

        const count = document.createElement('td');
        count.textContent = formatNumber(row.count);

        const actionTd = document.createElement('td');
        const mergeBtn = document.createElement('button');
        mergeBtn.type = 'button';
        mergeBtn.className = 'merge-btn';
        const nearest = findNearestUsedMaterial(row, materials);
        mergeBtn.textContent = nearest ? ('并入 ' + nearest.code) : '单色';
        mergeBtn.disabled = !nearest;
        mergeBtn.addEventListener('click', (event) => {
          event.stopPropagation();
          if (nearest) mergeColorInGrid(row.code, nearest);
        });
        actionTd.appendChild(mergeBtn);

        tr.append(code, color, count, actionTd);
        tbody.appendChild(tr);
      });
    }

    const textEl = $('#materials-text');
    if (textEl) {
      textEl.value = ['code,hex,count'].concat(materials.map((row) => row.code + ',#' + row.hex + ',' + row.count)).join('\n');
    }
    const matPreview = $('#materials-image-preview');
    if (matPreview) {
      setChildren(matPreview, null);
      matPreview.hidden = true;
    }
    const resultSection = $('#result-section');
    if (resultSection) resultSection.hidden = false;
  }

  function syncViewTabs() {
    const pTab = $('#view-tab-pattern');
    const cTab = $('#view-tab-compare');
    if (pTab) {
      pTab.classList.toggle('is-active', state.viewMode === 'pattern');
      pTab.setAttribute('aria-selected', String(state.viewMode === 'pattern'));
    }
    if (cTab) {
      cTab.classList.toggle('is-active', state.viewMode === 'compare');
      cTab.setAttribute('aria-selected', String(state.viewMode === 'compare'));
    }
  }

  function setEditTool(tool) {
    state.tool = tool;
    if (tool !== 'view') state.highlightCode = null;
    $$('.tool-chip').forEach((btn) => {
      if (btn.classList) btn.classList.toggle('is-active', btn.dataset.tool === tool);
    });
    if (state.grid) renderResult();
  }

  async function saveCanvasToAlbum(canvas, statusId, label) {
    setStatus(statusId, '正在准备' + label + '……');
    try {
      const data = canvas.toDataURL('image/png');
      const miniTool = window.xhs && window.xhs.miniTool;
      if (!miniTool || typeof miniTool.writeTempFile !== 'function' || typeof miniTool.saveImageToPhotosAlbum !== 'function') {
        setStatus(statusId, '当前环境未提供相册接口，请长按下方' + label + '预览保存。');
        return;
      }
      const temp = await miniTool.writeTempFile({ data: data });
      await miniTool.saveImageToPhotosAlbum({ filePath: temp.filePath });
      setStatus(statusId, label + '已保存到相册。', 'success');
    } catch (error) {
      setStatus(statusId, '保存失败：' + (error && error.message ? error.message : '请稍后重试。'), 'error');
    }
  }

  async function saveImage() {
    if (!state.grid) return;
    const button = $('#save-image');
    button.disabled = true;
    try {
      await saveCanvasToAlbum(makeFullCanvas(null), 'save-status', '图纸');
    } finally {
      button.disabled = false;
    }
  }

  function setChildren(el, child) {
    if (!el) return;
    while (el.firstChild) el.removeChild(el.firstChild);
    if (child) el.appendChild(child);
  }

  function readXhsClientVersion() {
    const xhs = window.xhs;
    const launchOptions = xhs && xhs.launchOptions;
    const env = launchOptions && launchOptions.miniToolEnv;
    const buildVersion = Number(env && env.buildVersion) || 0;
    return buildVersion ? Math.floor(buildVersion / 1000) : 0;
  }

  function canUseDedicatedWorker() {
    if (typeof Worker !== 'function') return false;
    const clientVer = readXhsClientVersion();
    // 小红书容器仅客户端 9.53+（9530）支持 Dedicated Worker；低版本走主线程兜底
    if (clientVer > 0 && clientVer < 9530) return false;
    return true;
  }

  async function saveMaterials() {
    if (!state.grid) return;
    const button = $('#save-materials');
    button.disabled = true;
    try {
      const canvas = renderMaterialsCanvas(countGridMaterials(state.grid));
      const holder = $('#materials-image-preview');
      setChildren(holder, canvas);
      holder.hidden = false;
      await saveCanvasToAlbum(canvas, 'materials-save-status', '材料清单');
    } finally {
      button.disabled = false;
    }
  }

  function copyMaterialsText() {
    const textarea = $('#materials-text');
    if (!textarea || !textarea.value) return;
    try {
      if (typeof textarea.focus === 'function') textarea.focus();
      if (typeof textarea.select === 'function') textarea.select();
      if (typeof textarea.setSelectionRange === 'function') {
        textarea.setSelectionRange(0, textarea.value.length);
      }
    } catch (_) {}
    setStatus('copy-status', '已全选采购清单文本，请长按文本框或按 Ctrl+C / ⌘C 复制。', 'success');
  }

  function setProgressUI(visible, percent) {
    const wrap = $('#progress-wrap');
    const fill = $('#progress-fill');
    const track = wrap ? wrap.querySelector('.progress-track') : null;
    if (wrap) wrap.hidden = !visible;
    const pct = Math.max(0, Math.min(100, Math.round(percent || 0)));
    if (fill && fill.style) fill.style.width = pct + '%';
    if (track && typeof track.setAttribute === 'function') track.setAttribute('aria-valuenow', String(pct));
  }

  function cancelGeneration() {
    if (!state.worker || !state.requestId) return;
    try {
      state.worker.postMessage({ type: 'cancel', requestId: state.requestId });
    } catch (_) {}
    setStatus('generate-status', '正在取消生成……');
  }

  function runInMainThread(requestId, image, params) {
    return new Promise((resolve, reject) => {
      if (!runGeneration) {
        reject(new Error('当前环境不支持后台线程且缺少主线程回退入口。'));
        return;
      }
      const run = () => {
        try {
          runGeneration(
            { type: 'generate', requestId: requestId, img: image, params: params },
            (message) => {
              if (!message || message.requestId !== state.requestId) return;
              if (message.type === 'progress') {
                const stageName = STAGE_LABELS[message.stage] || message.stage;
                setProgressUI(true, message.progress);
                setStatus('generate-status', '正在本地生成：' + stageName + ' · ' + message.progress + '%');
              } else if (message.type === 'done') {
                resolve(message);
              } else if (message.type === 'error') {
                reject(new Error(message.message));
              } else if (message.type === 'cancelled') {
                reject(new Error('生成已取消'));
              }
            },
          );
        } catch (err) {
          reject(err);
        }
      };
      if (typeof setTimeout === 'function') setTimeout(run, 0);
      else run();
    });
  }

  function runInWorker(requestId, image, params) {
    return new Promise((resolve, reject) => {
      let worker;
      try {
        worker = new Worker('./assets/algo.worker.js');
      } catch (err) {
        reject({ fallback: true, error: err });
        return;
      }
      state.worker = worker;
      let settled = false;
      let receivedAny = false;
      const cleanup = () => {
        if (state.worker === worker) state.worker = null;
        try {
          if (typeof worker.offTerminate === 'function') worker.offTerminate();
        } catch (_) {}
        try { worker.terminate(); } catch (_) {}
      };
      if (typeof worker.onTerminate === 'function') {
        try {
          worker.onTerminate((reason) => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(new Error(reason === 'system' ? '页面后台超时，已暂停生成，请重新点击生成。' : '生成已取消'));
          });
        } catch (_) {}
      }
      worker.onmessage = (event) => {
        const message = event.data;
        if (!message || message.requestId !== state.requestId) return;
        receivedAny = true;
        if (message.type === 'progress') {
          const stageName = STAGE_LABELS[message.stage] || message.stage;
          setProgressUI(true, message.progress);
          setStatus('generate-status', '正在本地生成：' + stageName + ' · ' + message.progress + '%');
        } else if (message.type === 'done') {
          settled = true;
          cleanup();
          resolve(message);
        } else if (message.type === 'error') {
          settled = true;
          cleanup();
          reject(new Error(message.message));
        } else if (message.type === 'cancelled') {
          settled = true;
          cleanup();
          reject(new Error('生成已取消'));
        }
      };
      worker.onerror = (event) => {
        if (settled) return;
        settled = true;
        cleanup();
        const err = new Error((event && event.message) || 'Worker 运行失败');
        if (!receivedAny && runGeneration) reject({ fallback: true, error: err });
        else reject(err);
      };
      try {
        worker.postMessage({ type: 'generate', requestId: requestId, img: image, params: params });
      } catch (err) {
        if (!settled) {
          settled = true;
          cleanup();
          if (runGeneration) reject({ fallback: true, error: err });
          else reject(err);
        }
      }
    });
  }

  async function generate() {
    if (!state.file || state.generating) return;
    state.generating = true;
    const button = $('#generate-cta');
    const cancelBtn = $('#cancel-cta');
    const labelEl = $('#generate-label');
    const resultSection = $('#result-section');

    if (button) button.disabled = true;
    if (cancelBtn) cancelBtn.hidden = !canUseDedicatedWorker();
    if (labelEl) labelEl.textContent = '正在本地生成……';
    setProgressUI(true, 4);
    setStatus('generate-status', '正在解码图片并准备生成，请保持页面打开。');
    if (resultSection) resultSection.hidden = true;

    try {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const canvas = state.sourceCanvas || await decodeBlobToCanvas(state.file);
      state.sourceCanvas = canvas;
      state.sourceWidth = canvas.width;
      state.sourceHeight = canvas.height;
      const image = extractRgbaFromCanvas(canvas);
      const params = collectParams();
      const requestId = 'minitool-' + Date.now() + '-' + Math.random().toString(36).slice(2);
      state.requestId = requestId;

      let result;
      if (canUseDedicatedWorker()) {
        try {
          result = await runInWorker(requestId, image, params);
        } catch (err) {
          if (err && err.fallback && runGeneration) {
            if (cancelBtn) cancelBtn.hidden = true;
            result = await runInMainThread(requestId, image, params);
          } else {
            throw (err && err.error) || err;
          }
        }
      } else {
        result = await runInMainThread(requestId, image, params);
      }

      setProgressUI(true, 100);
      state.grid = cloneGrid(result.grid);
      state.originalGrid = cloneGrid(result.grid);
      state.undoStack = [];
      state.highlightCode = null;
      state.brush = null;
      state.viewMode = 'pattern';
      state.zoom = 1;
      state.tool = 'view';

      const brushSelect = $('#brush-all-select');
      if (brushSelect) setChildren(brushSelect, null);

      state.meta = {
        palette: params.palette,
        scene: params.scene,
        compositionInput: params.composition,
        composition: result.diagnostics && result.diagnostics.composition ? result.diagnostics.composition : null,
        renderCell: params.advanced.renderCell,
        renderBoard: params.advanced.renderBoard,
        elapsedMs: result.elapsedMs,
        diagnostics: result.diagnostics,
        algorithmVersion: result.algorithmVersion || ALGORITHM_VERSION,
      };

      syncViewTabs();
      $$('#zoom-group .seg-btn').forEach((btn) => btn.classList && btn.classList.toggle('is-active', btn.dataset.zoom === '1'));
      $$('.tool-chip').forEach((btn) => btn.classList && btn.classList.toggle('is-active', btn.dataset.tool === 'view'));

      renderResult();
      const elapsedText = result.elapsedMs ? ('（耗时 ' + (result.elapsedMs / 1000).toFixed(2) + ' 秒）') : '';
      setStatus('generate-status', '生成完成' + elapsedText + '，可查看图纸、对比原图或微调色号。', 'success');
      if (resultSection && typeof resultSection.scrollIntoView === 'function') {
        resultSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    } catch (error) {
      if (state.worker) {
        state.worker.terminate();
        state.worker = null;
      }
      const msg = error && error.message ? error.message : '请更换图片后重试。';
      const isCancel = msg.indexOf('取消') >= 0;
      setStatus('generate-status', isCancel ? '已取消生成，可调整参数后重试。' : ('生成失败：' + msg), isCancel ? '' : 'error');
    } finally {
      state.generating = false;
      setProgressUI(false, 0);
      if (cancelBtn) cancelBtn.hidden = true;
      if (button) button.disabled = !state.file;
      if (labelEl) labelEl.textContent = state.grid ? '重新生成图纸' : '生成拼豆图纸';
    }
  }

  function bindToggle(id) {
    const button = $('#' + id);
    if (!button || typeof button.addEventListener !== 'function') return;
    button.addEventListener('click', () => setSwitch(button, !switchValue(id)));
  }

  on('#upload-input', 'change', (event) => showSelectedFile(event.target && event.target.files && event.target.files[0]));
  on('#upload-zone', 'dragover', (event) => {
    event.preventDefault();
    const zone = $('#upload-zone');
    if (zone && zone.classList) zone.classList.add('is-dragging');
  });
  on('#upload-zone', 'dragleave', () => {
    const zone = $('#upload-zone');
    if (zone && zone.classList) zone.classList.remove('is-dragging');
  });
  on('#upload-zone', 'drop', (event) => {
    event.preventDefault();
    const zone = $('#upload-zone');
    if (zone && zone.classList) zone.classList.remove('is-dragging');
    showSelectedFile(event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0]);
  });

  $$("input[type='radio']").forEach((input) => {
    input.addEventListener('change', () => {
      updateChoiceState();
      if (input.name === 'scene') updateQualityLabels();
      if (input.name === 'board') syncCustomBoardRow();
      if (input.name === 'board' || input.name === 'composition-mode') updateCompositionPreview();
    });
  });

  on('#custom-board-w', 'input', () => updateCompositionPreview());
  on('#custom-board-h', 'input', () => updateCompositionPreview());
  on('#switch-mard291', 'click', () => {
    const sel = $('#palette-select');
    if (sel) sel.value = 'mard291';
    generate();
  });

  on('#crop-reset', 'click', () => {
    state.crop = null;
    updateCompositionPreview();
  });
  on('#render-board', 'input', () => updateCompositionPreview());

  bindToggle('remove-bg-toggle');
  bindToggle('dither-toggle');
  bindToggle('despeckle-toggle');

  on('#generate-cta', 'click', generate);
  on('#cancel-cta', 'click', cancelGeneration);
  on('#save-image', 'click', saveImage);
  on('#save-materials', 'click', saveMaterials);
  on('#copy-materials', 'click', copyMaterialsText);
  on('#edit-again', 'click', () => {
    const resultSection = $('#result-section');
    if (resultSection) resultSection.hidden = true;
    if (typeof window.scrollTo === 'function') window.scrollTo(0, 0);
    setStatus('generate-status', state.file ? '参数已就绪，可以重新生成。' : '选择图片后即可生成。');
  });

  on('#view-tab-pattern', 'click', () => {
    state.viewMode = 'pattern';
    syncViewTabs();
    if (state.grid) renderResult();
  });
  on('#view-tab-compare', 'click', () => {
    state.viewMode = 'compare';
    syncViewTabs();
    if (state.grid) renderResult();
  });
  on('#compare-slider', 'input', (event) => {
    state.comparePercent = Number(event.target.value);
    if (state.grid && state.viewMode === 'compare') {
      const canvas = $('#pattern-preview canvas');
      if (canvas) drawCompareCanvas(canvas);
      else renderResultCanvas(countGridMaterials(state.grid));
    }
  });

  $$('#zoom-group .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.zoom = Number(btn.dataset.zoom) || 1;
      $$('#zoom-group .seg-btn').forEach((b) => b.classList && b.classList.toggle('is-active', b === btn));
      if (state.grid && state.viewMode === 'pattern') renderResultCanvas(countGridMaterials(state.grid));
    });
  });

  $$('.tool-chip').forEach((btn) => {
    btn.addEventListener('click', () => setEditTool(btn.dataset.tool || 'view'));
  });

  on('#brush-all-select', 'change', (event) => {
    const parts = String(event.target.value || '').split('|');
    if (parts.length === 2) {
      state.brush = { code: parts[0], hex: parts[1] };
      if (state.grid) syncBrushBar(countGridMaterials(state.grid));
    }
  });

  on('#highlight-clear', 'click', () => {
    state.highlightCode = null;
    if (state.grid) renderResult();
  });

  on('#edit-undo', 'click', () => {
    if (!state.undoStack.length) return;
    state.grid = state.undoStack.pop();
    renderResult();
  });

  on('#edit-reset', 'click', () => {
    if (!state.originalGrid) return;
    state.grid = cloneGrid(state.originalGrid);
    state.undoStack = [];
    state.highlightCode = null;
    renderResult();
    setStatus('save-status', '已还原为最初生成的图纸。');
  });

  bindCropInteraction();
  updateVersionLabels();
  updateChoiceState();
  syncCustomBoardRow();
  updateQualityLabels();
  updateGenerateState();
})();
