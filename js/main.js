// Pic2Line 主控制器：状态机 + 页面串联
import { renderLineArt } from './imageproc.js';
import { PaintEditor } from './editor.js';
import * as storage from './storage.js';
import { exportCanvas, canvasToDataURL } from './export.js';

const $ = (id) => document.getElementById(id);

const screens = {
  home: $('screen-home'),
  process: $('screen-process'),
  editor: $('screen-editor'),
};
function showScreen(name) {
  Object.entries(screens).forEach(([k, el]) => el.classList.toggle('active', k === name));
}

/* ---------- Toast ---------- */
let toastTimer = null;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
}

/* ---------- 本地设置（localStorage，全部带作品前缀 + try/catch） ---------- */
const LS_PREFIX = 'pic2line:';
function lsGet(key, fallback) {
  try {
    const v = localStorage.getItem(LS_PREFIX + key);
    return v === null ? fallback : v;
  } catch (_) { return fallback; }
}
function lsSet(key, value) {
  try { localStorage.setItem(LS_PREFIX + key, value); return true; } catch (_) { return false; }
}

/* 本地时间戳文件名：pic2line-YYYYMMDD-HHmmss.png（避免同名覆盖） */
function timestampName(prefix) {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${prefix || 'pic2line'}-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.png`;
}

/* ---------- 状态 ---------- */
const state = {
  sourceImage: null,     // HTMLImageElement
  lineResult: null,      // {canvas,width,height}
  editor: null,
  zoom: 1,
  panX: 0,
  panY: 0,
  currentDraftId: null, // 当前作品对应的草稿记录 id：多次保存同稿更新，不重复新增
  paintTool: 'brush',   // 上一个涂色工具（画笔/油漆桶/橡皮），吸管取色后自动切回
  gapClose: false,      // 油漆桶防漏色开关状态
};
function syncBackGuard() {
  const b = $('btn-editor-back');
  if (!b) return;
  const dirty = !!(state.editor && typeof state.editor.canUndo === 'function' && state.editor.canUndo());
  b.dataset.dirty = dirty ? '1' : '0';
}

/* ---------- 首页：样例 ---------- */
const SAMPLE_LIST = ['s1.webp', 's2.webp', 's3.webp', 's4.webp'];
function buildSamples() {
  const box = $('samples');
  box.innerHTML = '';
  SAMPLE_LIST.forEach((name) => {
    const item = document.createElement('button');
    item.className = 'sample-item';
    item.type = 'button';
    item.setAttribute('aria-label', '示例图片');
    const img = document.createElement('img');
    img.src = `./assets/samples/${name}`;
    img.alt = '示例';
    img.loading = 'lazy';
    item.appendChild(img);
    item.addEventListener('click', () => loadImageUrl(img.src));
    box.appendChild(item);
  });
}

/* ---------- 读图 ---------- */
function loadImageUrl(url) {
  const img = new Image();
  img.onload = () => onImageReady(img);
  img.onerror = () => toast('图片加载失败，换一张试试～');
  img.src = url;
}
function loadFile(file) {
  if (!file) return;
  const typeOk = !file.type || file.type.startsWith('image/');
  const extOk = /\.(png|jpe?g|webp|gif|bmp|heic|heif|avif)$/i.test(file.name || '');
  if (!typeOk && !extOk) {
    toast('只能选图片哦～');
    return;
  }
  // 用 objectURL 读图，省掉 base64 那一份内存；用完即释放
  let url = '';
  try { url = URL.createObjectURL(file); } catch (_) { url = ''; }
  if (!url) { toast('读取图片失败，换一张试试～'); return; }
  const img = new Image();
  img.onload = () => { try { URL.revokeObjectURL(url); } catch (_) {} onImageReady(img); };
  img.onerror = () => { try { URL.revokeObjectURL(url); } catch (_) {} toast('读取图片失败，换一张试试～'); };
  img.src = url;
}
function onImageReady(img) {
  const px = (img.naturalWidth || img.width || 0) * (img.naturalHeight || img.height || 0);
  if (px > 40000000) toast('这张图有点大，处理会稍慢哦～');
  state.sourceImage = img;
  state.zoom = 1;
  state.currentDraftId = null; // 换新图（含「以此图重绘」）：下一张作品另存新记录
  showScreen('process');
  const cmp = $('btn-compare');
  if (cmp) cmp.hidden = false;
  requestRender();
}

/* ---------- 处理页：参数与实时预览 ---------- */
let renderTimer = null;
const PREVIEW_MAX_EDGE = 720; // 拖滑杆时的低分辨率预览，保证流畅
const EDIT_MAX_EDGE = 1600;   // 进编辑器前的高清线稿
function currentParams(maxEdge) {
  const mode = document.querySelector('input[name=mode]:checked')?.value || 'line';
  return {
    maxEdge: maxEdge || EDIT_MAX_EDGE,
    radius: parseFloat($('radius').value),
    threshold: parseInt($('threshold').value, 10),
    mode,
    simplify: !!(document.querySelector('#simplify') && document.querySelector('#simplify').checked),
  };
}
function requestRender() {
  clearTimeout(renderTimer);
  // 预览只求快：先按 720 出图，点「开始涂色」时再按 1600 重渲染高清
  renderTimer = setTimeout(() => doRender(PREVIEW_MAX_EDGE), 140);
}
function doRender(maxEdge) {
  if (!state.sourceImage) {
    // 断点续涂回来时没有原图，但预览可复用已恢复的线稿
    if (state.lineResult) drawPreview(state.lineResult);
    return;
  }
  try {
    const res = renderLineArt(state.sourceImage, currentParams(maxEdge || PREVIEW_MAX_EDGE));
    state.lineResult = res;
    drawPreview(res);
  } catch (err) {
    console.error(err);
    toast('生成线稿失败，调一下参数试试～');
  }
}
function drawPreview(res) {
  const pv = $('preview-canvas');
  pv.width = res.width;
  pv.height = res.height;
  const ctx = pv.getContext('2d');
  ctx.clearRect(0, 0, res.width, res.height);
  ctx.drawImage(res.canvas, 0, 0);
}

/* ---------- 场景预设 ---------- */
const PRESETS = {
  sharp: { threshold: 62, radius: 1.1, mode: 'line', simplify: false },
  landscape: { threshold: 55, radius: 1.8, mode: 'line', simplify: true },
  sketch: { threshold: 78, radius: 1.4, mode: 'sketch', simplify: false },
};
function applyPreset(name) {
  const p = PRESETS[name];
  if (!p) return;
  $('threshold').value = String(p.threshold);
  $('threshold-val').textContent = String(p.threshold);
  $('radius').value = String(p.radius);
  $('radius-val').textContent = String(p.radius);
  const radio = document.querySelector(`input[name=mode][value="${p.mode}"]`);
  if (radio) radio.checked = true;
  const simp = $('simplify');
  if (simp) simp.checked = !!p.simplify;
  document.querySelectorAll('.preset').forEach((b) => {
    b.classList.toggle('active', b.dataset.preset === name);
  });
  requestRender();
}
function clearPresetActive() {
  document.querySelectorAll('.preset').forEach((b) => b.classList.remove('active'));
}

/* ---------- 按住对比原图 ---------- */
function showOriginalPreview() {
  const pv = $('preview-canvas');
  const res = state.lineResult;
  if (!pv || !state.sourceImage || !res) return;
  const w = res.width;
  const h = res.height;
  if (!(w > 0) || !(h > 0)) return;
  if (pv.width !== w) pv.width = w;
  if (pv.height !== h) pv.height = h;
  const ctx = pv.getContext('2d');
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  try { ctx.drawImage(state.sourceImage, 0, 0, w, h); } catch (_) {}
}
function restorePreview() {
  if (state.lineResult) drawPreview(state.lineResult);
}

/* ---------- 下载线稿 ---------- */
async function downloadLineArt() {
  let canvas = null;
  if (state.sourceImage) {
    try {
      const res = renderLineArt(state.sourceImage, currentParams(EDIT_MAX_EDGE));
      state.lineResult = res;
      drawPreview(res);
      canvas = res.canvas;
    } catch (err) {
      console.error(err);
      toast('生成线稿失败，调一下参数试试～');
      return;
    }
  } else if (state.lineResult) {
    canvas = state.lineResult.canvas;
  }
  if (!canvas) { toast('还没有线稿哦'); return; }
  const ok = await exportCanvas(canvas, timestampName());
  if (!ok) {
    showSaveFallback(canvas);
    toast('已生成线稿，长按图片即可保存～');
  } else {
    toast('线稿已下载～');
  }
}

/* ---------- 进入涂色 ---------- */
async function startColoring() {
  const btn = $('btn-start-color');
  if (btn && btn.disabled) return; // 防连点
  // 取消防抖窗口内的低清预览任务
  if (renderTimer) { clearTimeout(renderTimer); renderTimer = null; }
  if (!state.sourceImage && !state.lineResult) { toast('还没有线稿哦'); return; }
  // 先把按钮改成「生成中…」并让出一帧，UI 真正重绘后再做同步高清渲染（避免按钮像卡死）
  if (btn) {
    btn.dataset.label = btn.textContent;
    btn.disabled = true;
    btn.textContent = '生成中…';
  }
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  try {
    // 进编辑器前用 1600 重渲染一次高清线稿（滑杆预览用的是 720）
    if (state.sourceImage) {
      try {
        state.lineResult = renderLineArt(state.sourceImage, currentParams(EDIT_MAX_EDGE));
        drawPreview(state.lineResult);
      } catch (err) {
        console.error(err);
        toast('生成线稿失败，调一下参数试试～');
        return;
      }
    }
    if (!state.lineResult) { toast('还没有线稿哦'); return; }
    // 把线稿复制到 line-canvas
    const line = $('line-canvas');
    const src = state.lineResult.canvas;
    line.width = src.width;
    line.height = src.height;
    const lc = line.getContext('2d');
    lc.clearRect(0, 0, line.width, line.height);
    lc.drawImage(src, 0, 0);

    // 必须先显示编辑屏，line-canvas 才有有效 clientWidth（否则涂层尺寸/内联样式会按原始像素撑爆）
    showScreen('editor');

    // 重建编辑器
    if (state.editor) { try { state.editor.destroy(); } catch (_) {} }
    const color = $('color-canvas');
    state.editor = new PaintEditor({ lineCanvas: line, colorCanvas: color, container: $('canvas-wrap') });
    state.editor.setSource(line);
    state.editor.onPick(handlePickColor);
    state.editor.setGapClose(!!state.gapClose);
    syncGapButton();
    // 进入编辑页统一同步：工具栏高亮 + 当前颜色 + 编辑器内部工具，避免按钮高亮与实际不一致
    syncToolUI(state.paintTool || 'brush');
    selectColor(activeColor);
    state.editor.setSize(parseInt($('brush-size').value, 10));
    state.editor.onStateChange((s) => {
      $('btn-undo').disabled = !s.canUndo;
      $('btn-redo').disabled = !s.canRedo;
      syncBackGuard();
    });

    state.zoom = 1;
    state.panX = 0;
    state.panY = 0;
    applyZoom();
    maybeShowEditorHint();
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = btn.dataset.label || '开始涂色 →';
      delete btn.dataset.label;
    }
  }
}

/* ---------- 缩放 / 平移 ---------- */
function setZoomRaw(z) {
  state.zoom = Math.min(3, Math.max(1, Number(z) || 1));
}
function applyZoom() {
  const wrap = $('canvas-wrap');
  const stage = $('stage');
  const z = state.zoom;
  if (z <= 1.0001) { state.zoom = 1; state.panX = 0; state.panY = 0; }
  clampPan();
  wrap.style.transform = `translate(${state.panX}px, ${state.panY}px) scale(${state.zoom})`;
  if (stage) stage.classList.toggle('zoomed', state.zoom > 1.0001);
  $('zoom-val').textContent = `${Number(state.zoom.toFixed(1))}×`;
}
function clampPan() {
  const wrap = $('canvas-wrap');
  const stage = $('stage');
  if (!wrap || !stage || state.zoom <= 1) { state.panX = 0; state.panY = 0; return; }
  const vw = wrap.offsetWidth * state.zoom;
  const vh = wrap.offsetHeight * state.zoom;
  const mx = Math.max(0, (vw - stage.clientWidth) / 2 + 8);
  const my = Math.max(0, (vh - stage.clientHeight) / 2 + 8);
  state.panX = Math.min(mx, Math.max(-mx, state.panX));
  state.panY = Math.min(my, Math.max(-my, state.panY));
}
/**
 * 以屏幕点 (cx,cy) 为锚点缩放，保持该点下的像素不动（滚轮 / 双指捏合都用它）。
 */
function zoomAt(newZoom, cx, cy) {
  const wrap = $('canvas-wrap');
  if (!wrap) return;
  const oldZ = state.zoom;
  const z = Math.min(3, Math.max(1, Number(newZoom) || 1));
  if (Math.abs(z - oldZ) < 1e-4) return;
  const r = wrap.getBoundingClientRect();
  const centerX = r.left + r.width / 2;
  const centerY = r.top + r.height / 2;
  const ratio = z / oldZ;
  const newCenterX = cx - (cx - centerX) * ratio;
  const newCenterY = cy - (cy - centerY) * ratio;
  state.panX += newCenterX - centerX;
  state.panY += newCenterY - centerY;
  state.zoom = z;
  applyZoom();
}
function panBy(dx, dy) {
  if (state.zoom <= 1) return;
  state.panX += dx;
  state.panY += dy;
  applyZoom();
}
function resetView() {
  state.zoom = 1;
  state.panX = 0;
  state.panY = 0;
  applyZoom();
}
function setGestureActive(on) {
  const wrap = $('canvas-wrap');
  if (wrap) wrap.classList.toggle('no-trans', !!on);
}

/* ---------- 首页最近作品 ---------- */
async function refreshRecent() {
  const box = $('recent-list');
  let items = [];
  try { items = await storage.listDrafts(); } catch (_) { items = []; }
  box.innerHTML = '';
  if (!items || !items.length) {
    box.innerHTML = '<div class="recent-empty">还没有作品，做一张试试吧～</div>';
    return;
  }
  items.slice(0, 6).forEach((it) => {
    const cell = document.createElement('div');
    cell.className = 'recent-item';
    const img = document.createElement('img');
    img.src = it.thumb;
    img.alt = it.name || '作品';
    cell.appendChild(img);
    const canResume = !!it.hasResume;
    const cap = document.createElement('span');
    cap.className = 'recent-cap';
    cap.textContent = canResume ? '断点续涂' : '以此图重绘';
    cell.appendChild(cap);
    const del = document.createElement('button');
    del.className = 'del';
    del.textContent = '×';
    del.setAttribute('aria-label', '删除');
    del.addEventListener('click', async (e) => {
      e.stopPropagation();
      try { await storage.deleteDraft(it.id); } catch (_) {}
      refreshRecent();
    });
    cell.appendChild(del);
    cell.addEventListener('click', () => {
      if (canResume) resumeDraft(it.id);
      else if (it.thumb) loadImageUrl(it.thumb);
    });
    box.appendChild(cell);
  });
}

/* ---------- 断点续涂 ---------- */
function canvasToBlob(canvas) {
  return new Promise((resolve) => {
    try {
      if (!canvas || typeof canvas.toBlob !== 'function') { resolve(null); return; }
      canvas.toBlob((b) => resolve(b || null), 'image/png');
    } catch (_) { resolve(null); }
  });
}
function blobToImage(blob) {
  return new Promise((resolve, reject) => {
    let url = '';
    try { url = URL.createObjectURL(blob); } catch (e) { reject(e); return; }
    const img = new Image();
    img.onload = () => { try { URL.revokeObjectURL(url); } catch (_) {} resolve(img); };
    img.onerror = () => { try { URL.revokeObjectURL(url); } catch (_) {} reject(new Error('图片解码失败')); };
    img.src = url;
  });
}
async function resumeDraft(id) {
  let rec = null;
  try { rec = await storage.getDraft(id); } catch (_) { rec = null; }
  if (!rec) { toast('读取作品失败～'); return; }
  if (!rec.lineBlob || !rec.colorBlob) {
    if (rec.thumb) loadImageUrl(rec.thumb);
    else toast('这条作品没有可续涂的数据～');
    return;
  }
  try {
    const [lineImg, colorImg] = await Promise.all([blobToImage(rec.lineBlob), blobToImage(rec.colorBlob)]);
    const line = $('line-canvas');
    const lw = lineImg.naturalWidth || lineImg.width;
    const lh = lineImg.naturalHeight || lineImg.height;
    line.width = lw;
    line.height = lh;
    const lc = line.getContext('2d');
    lc.clearRect(0, 0, lw, lh);
    lc.drawImage(lineImg, 0, 0);

    showScreen('editor');
    if (state.editor) { try { state.editor.destroy(); } catch (_) {} }
    const color = $('color-canvas');
    state.editor = new PaintEditor({ lineCanvas: line, colorCanvas: color, container: $('canvas-wrap') });
    state.editor.setSource(line);
    state.editor.restoreColor(colorImg);
    state.editor.onPick(handlePickColor);
    state.editor.setGapClose(!!state.gapClose);
    syncGapButton();
    // 记下草稿 id：之后点保存直接更新这一条，不再新增
    state.currentDraftId = (typeof rec.id !== 'undefined' && rec.id !== null) ? rec.id : null;
    syncToolUI(state.paintTool || 'brush');
    selectColor(activeColor);
    state.editor.setSize(parseInt($('brush-size').value, 10));
    state.editor.onStateChange((s) => {
      $('btn-undo').disabled = !s.canUndo;
      $('btn-redo').disabled = !s.canRedo;
      syncBackGuard();
    });

    // 回到处理页时还能看到当前线稿
    const copy = document.createElement('canvas');
    copy.width = lw; copy.height = lh;
    copy.getContext('2d').drawImage(line, 0, 0);
    state.sourceImage = null;
    state.lineResult = { canvas: copy, width: lw, height: lh };

    state.zoom = 1; state.panX = 0; state.panY = 0;
    applyZoom();
    const cmp = $('btn-compare');
    if (cmp) cmp.hidden = true; // 断点续涂没有原图，不能对比
    toast('已恢复上次的涂色，接着画吧～');
    maybeShowEditorHint();
  } catch (err) {
    console.error(err);
    toast('恢复失败，改按缩略图重绘～');
    if (rec.thumb) loadImageUrl(rec.thumb);
  }
}

/* ---------- 保存作品 ---------- */
async function saveWork() {
  if (!state.editor) return;
  try {
    const merged = state.editor.toExportCanvas();
    const ok = await exportCanvas(merged, timestampName());
    // 存草稿：缩略图 + 线稿/涂层 PNG Blob（支持首页断点续涂）
    try {
      const thumb = thumbFromCanvas(merged, 512);
      const lineCanvas = $('line-canvas');
      let lineBlob = null;
      let colorBlob = null;
      try {
        lineBlob = await canvasToBlob(lineCanvas);
        colorBlob = await canvasToBlob($('color-canvas'));
      } catch (_) { /* Blob 生成失败则只存缩略图 */ }
      const payload = {
        name: '作品 ' + new Date().toLocaleString('zh-CN'),
        thumb,
        lineBlob,
        colorBlob,
        width: lineCanvas.width,
        height: lineCanvas.height,
      };
      // 同一幅作品多次保存 → 更新同一条草稿；否则新建
      let savedId = null;
      if (state.currentDraftId !== null && state.currentDraftId !== undefined) {
        savedId = await storage.updateDraft(state.currentDraftId, payload);
      }
      if (savedId === null || savedId === undefined) {
        savedId = await storage.saveDraft(payload);
      }
      if (savedId !== null && savedId !== undefined) state.currentDraftId = savedId;
      await storage.pruneDrafts(12); // 只保留最近 12 条，防止 IndexedDB 无限膨胀
      refreshRecent();
    } catch (_) {}
    if (ok) {
      toast('已保存，去下载看看～');
    } else {
      showSaveFallback(merged);
      toast('已生成图片，长按图片即可保存～');
    }
  } catch (err) {
    console.error(err);
    toast('保存失败，再试一次～');
  }
}
/** 自动下载失败时的兜底：弹出图片层，用户可长按保存到相册 */
function showSaveFallback(canvas) {
  try {
    const url = canvasToDataURL(canvas, 'image/png', 0.95);
    const mask = document.createElement('div');
    mask.className = 'save-mask';
    const card = document.createElement('div');
    card.className = 'save-card';
    const tip = document.createElement('p');
    tip.className = 'save-tip';
    tip.textContent = '长按图片保存到相册';
    const img = document.createElement('img');
    img.className = 'save-img';
    img.src = url;
    img.alt = '作品';
    const close = document.createElement('button');
    close.className = 'btn btn-primary';
    close.type = 'button';
    close.textContent = '完成';
    close.addEventListener('click', () => mask.remove());
    card.appendChild(tip); card.appendChild(img); card.appendChild(close);
    mask.appendChild(card);
    mask.addEventListener('click', (e) => { if (e.target === mask) mask.remove(); });
    document.body.appendChild(mask);
  } catch (_) { /* 兜底失败不再打扰 */ }
}
function thumbFromCanvas(canvas, maxEdge) {
  const scale = Math.min(1, maxEdge / Math.max(canvas.width, canvas.height));
  const w = Math.max(1, Math.round(canvas.width * scale));
  const h = Math.max(1, Math.round(canvas.height * scale));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(canvas, 0, 0, w, h);
  return canvasToDataURL(c, 'image/png', 0.9);
}

/* ---------- 色板 / 最近用色 ---------- */
const PALETTE = ['#0b0b0f', '#ffffff', '#0866ff', '#e5484d', '#f2a93b', '#f5d90a',
  '#30a46c', '#12a594', '#8e4ec6', '#e93d82', '#a18072', '#8d8d8d'];
let activeColor = '#0866ff';
const RECENT_KEY = 'recent_colors';
let recentColors = [];
function loadRecentColors() {
  let arr = [];
  try {
    const raw = lsGet(RECENT_KEY, '[]');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) arr = parsed;
  } catch (_) { arr = []; }
  recentColors = arr
    .filter((h) => typeof h === 'string' && /^#[0-9a-f]{6}$/i.test(h))
    .map((h) => h.toLowerCase())
    .slice(0, 5);
}
function saveRecentColors() {
  lsSet(RECENT_KEY, JSON.stringify(recentColors.slice(0, 5)));
}
function renderRecentColors() {
  const box = $('recent-colors');
  if (!box) return;
  box.innerHTML = '';
  recentColors.forEach((hex) => {
    const b = document.createElement('button');
    b.className = 'swatch' + (hex === activeColor ? ' active' : '');
    b.type = 'button';
    b.style.background = hex;
    b.dataset.color = hex;
    b.setAttribute('aria-label', '最近用色 ' + hex);
    b.addEventListener('click', () => selectColor(hex));
    box.appendChild(b);
  });
}
function rememberColor(hex) {
  if (typeof hex !== 'string') return;
  const c = hex.toLowerCase();
  if (!/^#[0-9a-f]{6}$/.test(c)) return;
  if (PALETTE.includes(c)) return; // 预设色不进「最近用色」
  recentColors = [c, ...recentColors.filter((x) => x !== c)].slice(0, 5);
  saveRecentColors();
  renderRecentColors();
}
function buildSwatches() {
  const box = $('swatches');
  box.innerHTML = '';
  PALETTE.forEach((hex, i) => {
    const b = document.createElement('button');
    b.className = 'swatch' + (i === 2 ? ' active' : '');
    b.type = 'button';
    b.style.background = hex;
    b.dataset.color = hex;
    b.setAttribute('aria-label', '颜色 ' + hex);
    b.addEventListener('click', () => selectColor(hex));
    box.appendChild(b);
  });
}
function selectColor(hex) {
  if (typeof hex !== 'string' || !/^#[0-9a-f]{6}$/i.test(hex)) hex = '#0866ff';
  activeColor = hex.toLowerCase();
  if (state.editor) state.editor.setColor(activeColor);
  $('custom-color').value = activeColor;
  document.querySelectorAll('.swatch').forEach((el) => {
    el.classList.toggle('active', el.dataset.color === activeColor);
  });
  rememberColor(activeColor);
}
/** 同步工具栏高亮与编辑器工具状态：进入编辑页/切工具都走这里，保证所见即所用 */
function syncToolUI(tool) {
  const valid = ['brush', 'bucket', 'eraser', 'eyedropper'];
  const t = valid.includes(tool) ? tool : 'brush';
  document.querySelectorAll('.tool[data-tool]').forEach((b) => {
    b.classList.toggle('active', b.dataset.tool === t);
  });
  if (t !== 'eyedropper') state.paintTool = t;
  if (state.editor) state.editor.setTool(t);
}
/** 吸管取色回调：成功则选中颜色并切回上一个涂色工具，透明区只轻提示 */
function handlePickColor(hex) {
  if (hex) {
    selectColor(hex);
    toast('已吸取 ' + hex + '，继续涂吧～');
    syncToolUI(state.paintTool || 'brush');
  } else {
    toast('这里还没有涂色哦～');
  }
}
/** 同步「防漏色」按钮激活态 */
function syncGapButton() {
  const b = $('btn-gap');
  if (!b) return;
  b.classList.toggle('active', !!state.gapClose);
  b.setAttribute('aria-pressed', state.gapClose ? 'true' : 'false');
}
/** 首次进入编辑页的轻提示（localStorage 记忆，失败不阻塞） */
function maybeShowEditorHint() {
  if (lsGet('hint_seen', '') === '1') return;
  lsSet('hint_seen', '1');
  setTimeout(() => toast('单指涂色 | 双指缩放拖动 | 点 1× 可一键复位'), 350);
}
/** 笔刷尺寸预览圈：拖动滑杆时中央浮现，直径随 size×zoom 变化，400ms 后淡出 */
let sizeHintTimer = null;
function showSizeHint(size) {
  const el = $('size-hint');
  if (!el) return;
  const d = Math.max(6, Math.round(size * state.zoom));
  el.style.width = d + 'px';
  el.style.height = d + 'px';
  const isWhite = /^#ffffff$/i.test(activeColor);
  el.style.borderColor = isWhite ? '#6b7280' : activeColor;
  el.classList.add('show');
  clearTimeout(sizeHintTimer);
  sizeHintTimer = setTimeout(() => el.classList.remove('show'), 400);
}

/* ---------- 事件绑定 ---------- */
function bind() {
  // 选图
  $('pick-btn').addEventListener('click', () => $('file-input').click());
  $('file-input').addEventListener('change', (e) => {
    const f = e.target.files && e.target.files[0];
    loadFile(f);
    e.target.value = '';
  });

  // 拖拽
  const dz = $('drop-zone');
  ['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => {
    e.preventDefault(); dz.classList.add('drag');
  }));
  ['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => {
    e.preventDefault(); dz.classList.remove('drag');
  }));
  dz.addEventListener('drop', (e) => {
    const f = e.dataTransfer?.files?.[0];
    loadFile(f);
  });
  dz.addEventListener('click', () => $('file-input').click());

  // 处理页
  $('btn-process-back').addEventListener('click', () => showScreen('home'));
  $('btn-change').addEventListener('click', () => { showScreen('home'); });
  $('btn-start-color').addEventListener('click', startColoring);
  $('btn-download-line').addEventListener('click', downloadLineArt);
  $('threshold').addEventListener('input', (e) => {
    $('threshold-val').textContent = e.target.value; clearPresetActive(); requestRender();
  });
  $('radius').addEventListener('input', (e) => {
    $('radius-val').textContent = e.target.value; clearPresetActive(); requestRender();
  });
  document.querySelectorAll('input[name=mode]').forEach((r) =>
    r.addEventListener('change', () => { clearPresetActive(); requestRender(); }));
  const simp = document.querySelector('#simplify');
  if (simp) simp.addEventListener('change', () => { clearPresetActive(); requestRender(); });
  document.querySelectorAll('.preset').forEach((b) => {
    b.addEventListener('click', () => { applyPreset(b.dataset.preset); b.blur(); });
  });
  // 按住对比原图：pointer 事件同时兼容手机长按与鼠标按住，不依赖 hover
  const cmpBtn = $('btn-compare');
  if (cmpBtn) {
    const startCmp = (e) => {
      if (!state.sourceImage) return;
      if (e && e.cancelable) e.preventDefault();
      showOriginalPreview();
    };
    const endCmp = () => restorePreview();
    cmpBtn.addEventListener('pointerdown', startCmp);
    cmpBtn.addEventListener('pointerup', endCmp);
    cmpBtn.addEventListener('pointercancel', endCmp);
    cmpBtn.addEventListener('pointerleave', endCmp);
    cmpBtn.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  // 编辑页
  $('btn-editor-back').addEventListener('click', () => {
    const dirty = !!(state.editor && typeof state.editor.canUndo === 'function' && state.editor.canUndo());
    if (dirty && !window.confirm('还有没保存的涂色，确定返回吗？')) return;
    // 断点续涂进入的作品没有原图（sourceImage=null），回到处理页调参只会「假死」，
    // 这种情况直接回首页并刷新最近作品。
    if (!state.sourceImage) {
      showScreen('home');
      refreshRecent();
      return;
    }
    showScreen('process');
    if (state.lineResult) drawPreview(state.lineResult);
  });
  document.querySelectorAll('.tool[data-tool]').forEach((btn) => {
    btn.addEventListener('click', () => {
      syncToolUI(btn.dataset.tool);
      btn.blur();
    });
  });
  $('btn-undo').addEventListener('click', () => { if (state.editor) state.editor.undo(); });
  $('btn-redo').addEventListener('click', () => { if (state.editor) state.editor.redo(); });
  $('btn-clear').addEventListener('click', () => {
    if (state.editor && window.confirm('确定清空所有涂色吗？')) state.editor.clear();
  });
  $('btn-save').addEventListener('click', saveWork);
  $('btn-gap').addEventListener('click', (e) => {
    state.gapClose = !state.gapClose;
    if (state.editor) state.editor.setGapClose(state.gapClose);
    syncGapButton();
    toast(state.gapClose ? '已开启防漏色：细小断口也能挡住' : '已关闭防漏色');
    if (e.currentTarget && e.currentTarget.blur) e.currentTarget.blur();
  });
  $('brush-size').addEventListener('input', (e) => {
    const size = parseInt(e.target.value, 10);
    $('brush-size-val').textContent = size + 'px';
    if (state.editor) state.editor.setSize(size);
    showSizeHint(size);
  });
  $('custom-color').addEventListener('input', (e) => {
    selectColor(e.target.value);
  });
  $('zoom-in').addEventListener('click', () => {
    const r = $('canvas-wrap').getBoundingClientRect();
    zoomAt(state.zoom + 0.5, r.left + r.width / 2, r.top + r.height / 2);
  });
  $('zoom-out').addEventListener('click', () => {
    const r = $('canvas-wrap').getBoundingClientRect();
    zoomAt(state.zoom - 0.5, r.left + r.width / 2, r.top + r.height / 2);
  });
  // 点击缩放值一键复位到 1×
  $('zoom-val').addEventListener('click', () => resetView());
  // 工具栏/缩放按钮点完即失焦：避免之后按空格平移时误触发按钮
  document.querySelectorAll('.toolbar .btn, .zoom .btn').forEach((b) => {
    b.addEventListener('click', () => { try { b.blur(); } catch (_) {} });
  });

  // 桌面快捷键（纯辅助，不影响触摸；编辑页激活且焦点不在输入控件时生效）
  window.addEventListener('keydown', (e) => {
    if (!state.editor || !screens.editor.classList.contains('active')) return;
    const el = document.activeElement;
    const tag = el && el.tagName ? el.tagName : '';
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(tag) || (el && el.isContentEditable)) return;
    const mod = e.ctrlKey || e.metaKey;
    const key = (e.key || '').toLowerCase();
    if (mod && key === 'z') {
      e.preventDefault();
      if (e.shiftKey) state.editor.redo(); else state.editor.undo();
      return;
    }
    if (mod && key === 'y') { e.preventDefault(); state.editor.redo(); return; }
    if (mod || e.altKey) return;
    const toolByKey = { b: 'brush', g: 'bucket', e: 'eraser', i: 'eyedropper' };
    if (toolByKey[key]) { e.preventDefault(); syncToolUI(toolByKey[key]); return; }
    if (e.key === '[' || e.key === ']') {
      e.preventDefault();
      const cur = parseInt($('brush-size').value, 10) || 8;
      const next = Math.min(40, Math.max(2, cur + (e.key === ']' ? 2 : -2)));
      $('brush-size').value = String(next);
      $('brush-size-val').textContent = next + 'px';
      if (state.editor) state.editor.setSize(next);
      showSizeHint(next);
    }
  });

  bindGestures();

  // 页面可见性：切后台暂停
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && state.editor) { /* 如需可暂停，当前无动画 */ }
  });
}

/* ---------- 手势：滚轮缩放 / 空格+左键或中键平移 / 双指捏合与拖拽 ---------- */
function bindGestures() {
  const stage = $('stage');
  if (!stage) return;
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

  // 滚轮：以鼠标位置为锚点缩放
  stage.addEventListener('wheel', (e) => {
    if (!state.editor) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
    zoomAt(state.zoom * factor, e.clientX, e.clientY);
  }, { passive: false });

  // 桌面：空格 + 左键 / 鼠标中键 拖拽平移
  let spaceDown = false;
  let panning = false;
  let panPointerId = null;
  let panLast = null;
  window.addEventListener('keydown', (e) => {
    if (e.code !== 'Space' || e.repeat) return;
    const tag = document.activeElement && document.activeElement.tagName;
    if (tag && /^(INPUT|TEXTAREA|SELECT)$/.test(tag)) return;
    spaceDown = true;
    if (state.editor) e.preventDefault(); // 编辑页里空格只用于平移，不触发聚焦按钮
  });
  window.addEventListener('keyup', (e) => { if (e.code === 'Space') spaceDown = false; });
  window.addEventListener('blur', () => { spaceDown = false; });

  // 平移监听挂在 stage 的捕获阶段：从画布边缘/空白处都能拖，且先于画布拦截，不会误画
  stage.addEventListener('pointerdown', (e) => {
    if (!state.editor) return;
    const isMiddle = e.button === 1;
    const isSpaceLeft = e.button === 0 && spaceDown;
    if (!isMiddle && !isSpaceLeft) return;
    if (e.cancelable) { e.preventDefault(); e.stopPropagation(); }
    if (typeof state.editor.cancelStroke === 'function') state.editor.cancelStroke();
    panning = true;
    panPointerId = e.pointerId;
    panLast = { x: e.clientX, y: e.clientY };
    setGestureActive(true);
    try { stage.setPointerCapture(e.pointerId); } catch (_) {}
  }, { capture: true, passive: false });
  window.addEventListener('pointermove', (e) => {
    if (!panning || e.pointerId !== panPointerId) return;
    const dx = e.clientX - panLast.x;
    const dy = e.clientY - panLast.y;
    panLast = { x: e.clientX, y: e.clientY };
    panBy(dx, dy);
    if (e.cancelable) e.preventDefault();
  }, { passive: false });
  const endPan = (e) => {
    if (panning && (!e || e.pointerId === panPointerId)) {
      panning = false; panPointerId = null; panLast = null; setGestureActive(false);
    }
  };
  window.addEventListener('pointerup', endPan);
  window.addEventListener('pointercancel', endPan);

  // 移动端：双指捏合缩放 + 双指拖拽平移；单指仍交给编辑器涂色
  const touches = new Map();
  let pinch = null;
  let paintLocked = false; // 本次手势周期内出现过双指 → 直到全部抬起前禁止继续涂色
  stage.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch' || !state.editor) return;
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touches.size >= 2) {
      if (e.cancelable) { e.preventDefault(); e.stopPropagation(); }
      if (typeof state.editor.cancelStroke === 'function') state.editor.cancelStroke();
      paintLocked = true;
      const pts = [...touches.values()];
      pinch = { startDist: Math.max(1, dist(pts[0], pts[1])), startZoom: state.zoom, lastMid: mid(pts[0], pts[1]) };
      setGestureActive(true);
    } else if (paintLocked) {
      // 上一根手指抬起后剩下的这根、或新落下的单指，在全部抬起前都不允许涂色
      if (e.cancelable) { e.preventDefault(); e.stopPropagation(); }
    }
  }, { capture: true, passive: false });
  window.addEventListener('pointermove', (e) => {
    if (!touches.has(e.pointerId)) return;
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (paintLocked) {
      // 手势锁定期：阻止编辑器继续把移动画成线
      if (e.cancelable) e.preventDefault();
      try { e.stopImmediatePropagation(); } catch (_) {}
    }
    if (!pinch || touches.size < 2) return;
    if (e.cancelable) e.preventDefault();
    const pts = [...touches.values()].slice(0, 2);
    const d = Math.max(1, dist(pts[0], pts[1]));
    const m = mid(pts[0], pts[1]);
    zoomAt(pinch.startZoom * (d / pinch.startDist), m.x, m.y);
    panBy(m.x - pinch.lastMid.x, m.y - pinch.lastMid.y);
    pinch.lastMid = m;
  }, { passive: false });
  const endTouch = (e) => {
    if (e.pointerType !== 'touch') return;
    touches.delete(e.pointerId);
    if (touches.size < 2) { pinch = null; setGestureActive(false); }
    if (touches.size === 0) paintLocked = false;
  };
  window.addEventListener('pointerup', endTouch);
  window.addEventListener('pointercancel', endTouch);
}

/* ---------- 启动 ---------- */
async function boot() {
  bind();
  buildSamples();
  loadRecentColors();
  buildSwatches();
  renderRecentColors();
  selectColor(activeColor);
  try { await storage.initStorage(); } catch (_) {}
  refreshRecent();
}
boot();
