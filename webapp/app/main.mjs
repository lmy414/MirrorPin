import {
  ALGORITHM_VERSION,
  BOARD_PRESETS,
  countGridMaterials,
  renderPatternImage,
  resolveQualityProfile,
} from './algo.mjs';
import { buildGenerationParams, normalizeSavedFormState } from './params.mjs';
import { createJob, getJob, getLegacyDraft, settleJob } from './jobs.mjs';

const STAGE_LABELS = {
  prepare: '准备图片与前景', resample: '重采样到拼豆网格', candidates: '计算候选色',
  optimize: '空间颜色优化', cleanup: '清理小区域与颜色预算', done: '生成完成',
};
const query = new URLSearchParams(location.search);
const pageJobId = query.get('job') || undefined;
const ERROR_MESSAGES = {
  storage: '无法访问浏览器本地存储，请返回后重试。',
  image: '未找到上传的图片，请返回重新选择。',
  result: '没有可展示的图纸，请重新生成。',
};

function pageUrl(page, jobId) {
  return `./${page}.html${jobId ? `?job=${encodeURIComponent(jobId)}` : ''}`;
}
function goToError(issue, jobId) {
  const url = new URL(pageUrl('error', jobId), location.href);
  url.searchParams.set('issue', issue);
  location.href = url.href;
}
function bindBackLinks(jobId) {
  if (!jobId) return;
  document.querySelectorAll('a[href="./index.html"]').forEach((link) => {
    link.href = pageUrl('index', jobId);
  });
}
function bindJob(page, jobId) {
  if (!pageJobId) history.replaceState(null, '', pageUrl(page, jobId));
  bindBackLinks(jobId);
}
function val(selector) { return document.querySelector(selector)?.value; }
function toggleOn(id) { return document.getElementById(id)?.getAttribute('aria-checked') === 'true'; }
function selectedQuality() { return val('input[name="complexity"]:checked') || 'standard'; }
function field(id) { return document.getElementById(id)?.value; }
function collectParams() {
  const quality = selectedQuality();
  return buildGenerationParams({
    board: val('input[name="board-preset"]:checked') || '78x78',
    palette: val('#palette-select') || 'mard221',
    quality,
    removeBg: toggleOn('remove-bg-toggle'),
    smooth: val('input[name="smooth"]:checked') || 'guided',
    scale: val('input[name="scale"]:checked') || 'area',
    maxColors: field('max-colors'),
    dither: toggleOn('dither-toggle'),
    despeckle: toggleOn('despeckle-toggle'),
    renderCell: field('render-cell'),
    renderBoard: field('render-board'),
    backgroundTolerance: field('bg-tolerance'),
    spatialEnabled: toggleOn('spatial-toggle'),
    spatialStrength: field('spatial-strength'),
    cleanupSize: field('cleanup-size'),
  }, resolveQualityProfile(quality));
}
function showQualityDefaults() {
  const { advanced } = resolveQualityProfile(selectedQuality());
  document.getElementById('spatial-strength').placeholder = String(advanced.spatial.smoothness);
  document.getElementById('cleanup-size').placeholder = String(advanced.spatial.cleanupMaxSize);
  document.getElementById('max-colors').placeholder = String(advanced.maxColors ?? '不限');
}
async function decodeImage(blob) {
  const bmp = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = bmp.width; canvas.height = bmp.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  const data = ctx.getImageData(0, 0, bmp.width, bmp.height).data;
  bmp.close();
  return { width: canvas.width, height: canvas.height, data: new Uint8ClampedArray(data) };
}
function setToggle(button, next) {
  if (!button) return;
  button.setAttribute('aria-checked', String(next));
  button.classList.toggle('bg-primary', next); button.classList.toggle('bg-muted', !next);
  const knob = button.querySelector('span');
  if (knob) { knob.classList.toggle(button.classList.contains('h-6') ? 'translate-x-5' : 'translate-x-4', next); knob.classList.toggle('translate-x-0', !next); }
}
function checkRadio(name, value) {
  const input = document.querySelector(`input[name="${name}"][value="${value}"]`);
  if (input) input.checked = true;
}
function setInputValue(id, value) {
  const input = document.getElementById(id);
  if (input) input.value = value === undefined ? '' : String(value);
}
function restoreFormState(saved) {
  const state = normalizeSavedFormState(saved, resolveQualityProfile);
  checkRadio('board-preset', state.board);
  checkRadio('complexity', state.quality);
  checkRadio('smooth', state.smooth);
  checkRadio('scale', state.scale);
  const palette = document.getElementById('palette-select'); if (palette) palette.value = state.palette;
  setToggle(document.getElementById('remove-bg-toggle'), state.removeBg);
  setToggle(document.getElementById('spatial-toggle'), state.spatialEnabled);
  setToggle(document.getElementById('dither-toggle'), state.dither);
  setToggle(document.getElementById('despeckle-toggle'), state.despeckle);
  setInputValue('spatial-strength', state.spatialStrength);
  setInputValue('cleanup-size', state.cleanupSize);
  setInputValue('max-colors', state.maxColors);
  setInputValue('render-cell', state.renderCell);
  setInputValue('render-board', state.renderBoard);
  setInputValue('bg-tolerance', state.backgroundTolerance);
  showQualityDefaults();
}
function resetFormGroup(button) {
  const group = button.closest('.space-y-2');
  if (!group) return;
  group.querySelectorAll('input[type="radio"]').forEach((input) => { input.checked = input.dataset.default === 'true'; });
  group.querySelectorAll('input:not([type="radio"])[data-default]').forEach((input) => { input.value = input.dataset.default ?? ''; });
  group.querySelectorAll('[role="switch"][data-default]').forEach((toggle) => setToggle(toggle, toggle.dataset.default === 'true'));
}
function showUpload(blob, name) {
  const empty = document.getElementById('upload-empty');
  const filled = document.getElementById('upload-filled');
  const zone = document.getElementById('upload-zone');
  empty?.classList.add('hidden'); filled?.classList.remove('hidden'); filled?.classList.add('flex');
  zone?.classList.remove('border-dashed'); zone?.classList.add('border-solid');
  const nameEl = filled?.querySelector('p.truncate'); if (nameEl) nameEl.textContent = name;
  const thumb = filled?.querySelector('div.h-20');
  if (thumb) { thumb.innerHTML = ''; const image = document.createElement('img'); image.className = 'h-full w-full object-cover'; image.src = URL.createObjectURL(blob); thumb.appendChild(image); image.onload = () => URL.revokeObjectURL(image.src); }
  const sizeEl = filled?.querySelector('p.text-xs');
  createImageBitmap(blob).then((bmp) => { if (sizeEl) sizeEl.textContent = `${bmp.width} × ${bmp.height} px`; bmp.close(); });
  const cta = document.getElementById('generate-cta'); if (cta) cta.disabled = false;
}
function bootIndex() {
  const fileInput = document.getElementById('upload-input');
  const zone = document.getElementById('upload-zone');
  const cta = document.getElementById('generate-cta');
  if (!cta) return;
  let draft;
  zone?.addEventListener('click', (event) => { if (event.target !== fileInput) fileInput?.click(); });
  zone?.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); fileInput?.click(); } });
  fileInput?.addEventListener('change', () => { const file = fileInput.files?.[0]; if (file) showUpload(file, file.name); });
  document.querySelector('#upload-filled button')?.addEventListener('click', (event) => { event.stopPropagation(); fileInput?.click(); });
  const exclusiveSwitches = { 'spatial-toggle': 'dither-toggle', 'dither-toggle': 'spatial-toggle' };
  document.querySelectorAll('.toggle-switch').forEach((button) => button.addEventListener('click', () => {
    const next = button.getAttribute('aria-checked') !== 'true';
    setToggle(button, next);
    if (next && exclusiveSwitches[button.id]) {
      setToggle(document.getElementById(exclusiveSwitches[button.id]), false);
    }
  }));
  document.querySelectorAll('.reset-link').forEach((button) => button.addEventListener('click', () => resetFormGroup(button)));
  document.querySelectorAll('input[name="complexity"]').forEach((input) => input.addEventListener('change', showQualityDefaults));
  showQualityDefaults();
  const advancedToggle = document.getElementById('advanced-toggle');
  const advancedBody = document.getElementById('advanced-body');
  advancedToggle?.addEventListener('click', () => advancedBody?.classList.toggle('hidden'));
  (async () => {
    draft = await getJob(pageJobId) ?? (pageJobId ? undefined : await getLegacyDraft());
    if (draft?.img?.blob && !fileInput?.files?.[0]) showUpload(draft.img.blob, draft.img.name);
    if (draft?.params) restoreFormState(draft.params);
  })().catch((error) => console.warn('无法恢复本地编辑内容', error));
  cta.addEventListener('click', async () => {
    const file = fileInput?.files?.[0];
    const img = file ? { name: file.name, type: file.type, blob: file } : draft?.img;
    if (!img?.blob) return;
    cta.disabled = true;
    try {
      const jobId = crypto.randomUUID();
      await createJob(jobId, img, collectParams());
      location.href = pageUrl('generating', jobId);
    } catch {
      goToError('storage', pageJobId);
    }
  });
}
function bootGenerating() {
  const summary = document.querySelector('[data-region="loading"] .mirrorpin-mono');
  const stage = document.getElementById('generation-stage');
  const percentOutput = document.getElementById('generation-percent');
  const progress = document.getElementById('generation-progress');
  const progressFill = document.getElementById('generation-progress-fill');
  const progressNodes = Array.from(document.querySelectorAll('.mirrorpin-progress-node'));
  const stageOrder = Object.keys(STAGE_LABELS);
  const updateProgress = (stageId, value) => {
    const bounded = Math.max(0, Math.min(100, Math.round(value)));
    const currentIndex = Math.max(0, stageOrder.indexOf(stageId));
    if (stage) stage.textContent = STAGE_LABELS[stageId] ?? stageId;
    if (percentOutput) percentOutput.textContent = `${bounded}%`;
    progress?.setAttribute('aria-valuenow', String(bounded));
    progressFill?.style.setProperty('--progress', `${bounded}%`);
    progressNodes.forEach((node, index) => {
      const state = index < currentIndex || stageId === 'done'
        ? 'complete'
        : index === currentIndex
          ? 'current'
          : 'pending';
      node.dataset.state = state;
      if (state === 'current') node.setAttribute('aria-current', 'step');
      else node.removeAttribute('aria-current');
    });
  };
  updateProgress('prepare', 0);
  let worker = null;
  let jobId = pageJobId;
  const requestId = crypto.randomUUID();
  let cancelled = false;
  const goToOutcome = (status) => {
    if (status === 'done') location.href = pageUrl('result', jobId);
    else if (status === 'error') location.href = pageUrl('error', jobId);
    else if (status === 'cancelled') location.href = pageUrl('index', jobId);
    else goToError('image', jobId);
  };
  document.getElementById('cancel-generate')?.addEventListener('click', async (event) => {
    event.preventDefault();
    if (cancelled) return;
    cancelled = true;
    worker?.postMessage({ type: 'cancel', requestId }); worker?.terminate(); worker = null;
    try {
      if (jobId) await settleJob(jobId, { status: 'cancelled' });
      location.href = pageUrl('index', jobId);
    } catch {
      goToError('storage', jobId);
    }
  });
  (async () => {
    const job = await getJob(jobId);
    if (cancelled) return;
    if (!job) return goToError('image', jobId);
    ({ jobId } = job);
    bindJob('generating', jobId);
    if (job.status !== 'pending') return goToOutcome(job.status);
    const { img: savedImage, params } = job;
    const spec = BOARD_PRESETS[params.board] ?? BOARD_PRESETS['78x78'];
    if (summary) summary.textContent = `${spec.label.split('（')[0]} · ${params.palette === 'mard291' ? 'MARD 291' : 'MARD 221'} · ${params.quality ?? 'standard'} · ${params.removeBg ? '抠白底' : '保留背景'}`;
    let result;
    try {
      const rgba = await decodeImage(savedImage.blob);
      if (cancelled) return;
      worker = new Worker(new URL('./algo.worker.mjs', import.meta.url), { type: 'module' });
      result = await new Promise((resolve, reject) => {
        worker.onmessage = (event) => {
          const message = event.data;
          if (message.requestId !== requestId) return;
          if (message.type === 'progress') updateProgress(message.stage, message.progress);
          else if (message.type === 'done') { updateProgress('done', 100); resolve(message); }
          else if (message.type === 'cancelled') reject(new Error('生成已取消'));
          else if (message.type === 'error') reject(new Error(message.message));
        };
        worker.onerror = (event) => reject(new Error(event.message || 'Worker 运行失败'));
        worker.postMessage({ type: 'generate', requestId, img: rgba, params }, [rgba.data.buffer]);
      });
    } catch (error) {
      if (!cancelled) {
        const status = await settleJob(jobId, { status: 'error', error: error instanceof Error ? error.message : String(error) });
        if (!cancelled) goToOutcome(status);
      }
      return;
    } finally {
      worker?.terminate(); worker = null;
    }
    if (cancelled) return;
    const status = await settleJob(jobId, {
      status: 'done', grid: result.grid,
      meta: {
        algorithmVersion: result.algorithmVersion, name: savedImage.name.replace(/\.[^.]+$/, ''),
        board: params.board, palette: params.palette, quality: params.quality,
        renderCell: params.advanced?.renderCell ?? 40, renderBoard: params.advanced?.renderBoard ?? 29,
        elapsedMs: result.elapsedMs, diagnostics: result.diagnostics,
      },
    });
    if (!cancelled) goToOutcome(status);
  })().catch(() => { if (!cancelled) goToError('storage', jobId); });
}
function fmt(value) { return Number(value).toLocaleString('zh-CN'); }
function fmtMs(ms) { return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`; }
function canvasFromRgba(rgba) {
  const canvas = document.createElement('canvas'); canvas.width = rgba.width; canvas.height = rgba.height;
  canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba.data), rgba.width, rgba.height), 0, 0); return canvas;
}
function downloadBlob(blob, filename) { const a = document.createElement('a'); a.download = filename; a.href = URL.createObjectURL(blob); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); }
function bootResult() {
  (async () => {
    const job = await getJob(pageJobId);
    if (job?.status !== 'done') { goToError('result', job?.jobId ?? pageJobId); return; }
    const { grid, meta, jobId } = job;
    bindJob('result', jobId);
    const materials = countGridMaterials(grid); const total = materials.reduce((sum, row) => sum + row.count, 0);
    const diagnostics = meta.diagnostics ?? {}; const paletteLabel = meta.palette === 'mard291' ? 'MARD 291' : 'MARD 221';
    const info = document.querySelector('[data-region="info-bar"] p');
    if (info) info.textContent = `${grid.cols} × ${grid.rows} 格 · ${materials.length} 色 · 合计 ${fmt(total)} 豆 · ${paletteLabel} · ${fmtMs(meta.elapsedMs ?? 0)} · v${meta.algorithmVersion ?? ALGORITHM_VERSION}`;
    const panel = document.createElement('div'); panel.id = 'optimization-diagnostics'; panel.className = 'mirrorpin-status p-4 text-sm text-muted-foreground';
    panel.textContent = `优化：${diagnostics.colorCountBefore ?? '—'} → ${diagnostics.colorCountAfter ?? grid.colorCount} 色；单格碎片 ${percent(diagnostics.singletonRatioBefore)} → ${percent(diagnostics.singletonRatioAfter)}；小区域 ${percent(diagnostics.smallComponentRatioBefore)} → ${percent(diagnostics.smallComponentRatioAfter)}。`;
    document.querySelector('[data-region="info-bar"]')?.appendChild(panel);
    const svg = document.querySelector('#pattern-preview svg');
    if (svg) { const previewCell = Math.max(6, Math.min(16, Math.floor(600 / grid.cols))); const canvas = canvasFromRgba(renderPatternImage(grid, { cell: previewCell, board: meta.renderBoard ?? 29, gutter: previewCell * 2, showCodes: false, showCoords: false })); canvas.style.maxWidth = '100%'; canvas.style.height = 'auto'; svg.replaceWith(canvas); }
    const tbody = document.querySelector('#material-list tbody');
    if (tbody) tbody.innerHTML = materials.map((row) => `<tr><td class="py-2.5 font-medium">${row.code}</td><td class="py-2.5"><span class="inline-block h-5 w-5 rounded-sm border border-border" style="background-color:#${row.hex}"></span></td><td class="py-2.5 text-right mirrorpin-mono">${fmt(row.count)}</td></tr>`).join('');
    const totalEl = document.querySelector('#material-list tfoot .mirrorpin-mono'); if (totalEl) totalEl.textContent = fmt(total);
    document.getElementById('download-png')?.addEventListener('click', () => canvasFromRgba(renderPatternImage(grid, { cell: meta.renderCell ?? 40, board: meta.renderBoard ?? 29, showCodes: true, showCoords: true })).toBlob((blob) => blob && downloadBlob(blob, `${meta.name || 'pattern'}_pattern.png`), 'image/png'));
    document.getElementById('download-csv')?.addEventListener('click', () => downloadBlob(new Blob([['code,hex,count', ...materials.map((row) => `${row.code},#${row.hex},${row.count}`)].join('\n')], { type: 'text/csv;charset=utf-8' }), `${meta.name || 'pattern'}_materials.csv`));
  })().catch(() => goToError('storage', pageJobId));
}
function percent(value) { return typeof value === 'number' ? `${(value * 100).toFixed(1)}%` : '—'; }
async function bootError() {
  bindBackLinks(pageJobId);
  const target = document.querySelector('.mirrorpin-body') ?? document.querySelector('main p');
  if (!target) return;
  const issue = query.get('issue');
  if (Object.prototype.hasOwnProperty.call(ERROR_MESSAGES, issue)) {
    target.textContent = ERROR_MESSAGES[issue];
    return;
  }
  try {
    const job = await getJob(pageJobId);
    if (job?.status === 'error') {
      target.textContent = job.error;
      bindJob('error', job.jobId);
    }
  } catch {
    target.textContent = ERROR_MESSAGES.storage;
  }
}
const page = location.pathname.split('/').pop() || 'index.html';
if (page.includes('result')) bootResult(); else if (page.includes('generating')) bootGenerating(); else if (page.includes('error')) bootError(); else bootIndex();
