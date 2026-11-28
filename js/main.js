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

/* ---------- 状态 ---------- */
const state = {
  sourceImage: null,     // HTMLImageElement
  lineResult: null,      // {canvas,width,height}
  editor: null,
  zoom: 1,
};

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
  showScreen('process');
  requestRender();
}

/* ---------- 处理页：参数与实时预览 ---------- */
let renderTimer = null;
function currentParams() {
  const mode = document.querySelector('input[name=mode]:checked')?.value || 'line';
  return {
    maxEdge: 1600,
    radius: parseFloat($('radius').value),
    threshold: parseInt($('threshold').value, 10),
    mode,
    simplify: !!(document.querySelector('#simplify') && document.querySelector('#simplify').checked),
  };
}
function requestRender() {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(doRender, 140);
}
function doRender() {
  if (!state.sourceImage) return;
  try {
    const res = renderLineArt(state.sourceImage, currentParams());
    state.lineResult = res;
    const pv = $('preview-canvas');
    pv.width = res.width;
    pv.height = res.height;
    const ctx = pv.getContext('2d');
    ctx.clearRect(0, 0, res.width, res.height);
    ctx.drawImage(res.canvas, 0, 0);
  } catch (err) {
    console.error(err);
    toast('生成线稿失败，调一下参数试试～');
  }
}

/* ---------- 进入涂色 ---------- */
function startColoring() {
  // 先用最新参数同步重渲染一次，避免在 140ms 防抖窗口内点进来拿到上一张线稿
  if (renderTimer) { clearTimeout(renderTimer); renderTimer = null; }
  if (state.sourceImage) doRender();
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
  state.editor.setTool('brush');
  state.editor.setColor('#0866ff');
  state.editor.setSize(parseInt($('brush-size').value, 10));
  state.editor.onStateChange((s) => {
    $('btn-undo').disabled = !s.canUndo;
    $('btn-redo').disabled = !s.canRedo;
  });

  state.zoom = 1;
  applyZoom();
}

/* ---------- 缩放 ---------- */
function applyZoom() {
  const wrap = $('canvas-wrap');
  wrap.style.transform = `scale(${state.zoom})`;
  $('zoom-val').textContent = `${state.zoom}×`;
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
    const cap = document.createElement('span');
    cap.className = 'recent-cap';
    cap.textContent = '以此图重绘';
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
      if (it.thumb) loadImageUrl(it.thumb);
    });
    box.appendChild(cell);
  });
}

/* ---------- 保存作品 ---------- */
async function saveWork() {
  if (!state.editor) return;
  try {
    const merged = state.editor.toExportCanvas();
    const ok = await exportCanvas(merged, '涂色魔法书.png');
    // 存草稿缩略图（长边 512）
    try {
      const thumb = thumbFromCanvas(merged, 512);
      await storage.saveDraft({ name: '作品 ' + new Date().toLocaleString('zh-CN'), thumb });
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

/* ---------- 色板 ---------- */
const PALETTE = ['#0b0b0f', '#ffffff', '#0866ff', '#e5484d', '#f2a93b', '#f5d90a',
  '#30a46c', '#12a594', '#8e4ec6', '#e93d82', '#a18072', '#8d8d8d'];
let activeColor = '#0866ff';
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
  activeColor = hex;
  if (state.editor) state.editor.setColor(hex);
  $('custom-color').value = /^#[0-9a-f]{6}$/i.test(hex) ? hex : '#0866ff';
  document.querySelectorAll('.swatch').forEach((el) => {
    el.classList.toggle('active', el.dataset.color === hex);
  });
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
  $('threshold').addEventListener('input', (e) => {
    $('threshold-val').textContent = e.target.value; requestRender();
  });
  $('radius').addEventListener('input', (e) => {
    $('radius-val').textContent = e.target.value; requestRender();
  });
  document.querySelectorAll('input[name=mode]').forEach((r) =>
    r.addEventListener('change', requestRender));
  const simp = document.querySelector('#simplify');
  if (simp) simp.addEventListener('change', requestRender);

  // 编辑页
  $('btn-editor-back').addEventListener('click', () => showScreen('process'));
  document.querySelectorAll('.tool[data-tool]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tool[data-tool]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      if (state.editor) state.editor.setTool(btn.dataset.tool);
    });
  });
  $('btn-undo').addEventListener('click', () => { if (state.editor) state.editor.undo(); });
  $('btn-redo').addEventListener('click', () => { if (state.editor) state.editor.redo(); });
  $('btn-clear').addEventListener('click', () => {
    if (state.editor && window.confirm('确定清空所有涂色吗？')) state.editor.clear();
  });
  $('btn-save').addEventListener('click', saveWork);
  $('brush-size').addEventListener('input', (e) => {
    if (state.editor) state.editor.setSize(parseInt(e.target.value, 10));
  });
  $('custom-color').addEventListener('input', (e) => {
    activeColor = e.target.value;
    if (state.editor) state.editor.setColor(e.target.value);
    document.querySelectorAll('.swatch').forEach((el) => el.classList.remove('active'));
  });
  $('zoom-in').addEventListener('click', () => { state.zoom = Math.min(3, state.zoom + 0.5); applyZoom(); });
  $('zoom-out').addEventListener('click', () => { state.zoom = Math.max(1, state.zoom - 0.5); applyZoom(); });

  // 页面可见性：切后台暂停
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && state.editor) { /* 如需可暂停，当前无动画 */ }
  });
}

/* ---------- 启动 ---------- */
async function boot() {
  bind();
  buildSamples();
  buildSwatches();
  try { await storage.initStorage(); } catch (_) {}
  refreshRecent();
}
boot();
