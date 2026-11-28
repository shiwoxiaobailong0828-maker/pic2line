# Pic2Line 模块契约（CONTRACT）

> 所有模块为原生 ES Module（`<script type="module">`），**零第三方依赖、零构建**。
> 本文件最初用于子代理分工；后续统一迭代由主控修改，各模块对外导出签名保持向后兼容。
> 代码风格：现代 JS，`const/let`，无分号也可但全文件统一；所有导出函数必须做参数校验与异常兜底。
> 目标环境：小米浏览器（现代 Chromium/WebKit 内核）、手机触摸 + 桌面鼠标。

---

## DOM 约定（已存在于 index.html，勿改）

- 处理页：`#preview-canvas`（canvas）、`#threshold`（range 1–100）、`#radius`（range .5–3 step .1）、`input[name=mode]`（radio，value `line`/`sketch`）、`#simplify`（checkbox）、`.preset[data-preset]`（sharp/landscape/sketch）、`#btn-compare`、`#btn-download-line`
- 编辑页：`#line-canvas`、`#color-canvas`（两者同尺寸叠放）、`#canvas-wrap`（父容器，可被 CSS transform 缩放）、`#stage`、`#size-hint`、`#btn-gap`、`#recent-colors`、`#brush-size-val`、`button#zoom-val`

---

## 1) `js/imageproc.js`  — 线稿化（子代理 A）

```js
// 纯函数（可在 Node 里单测，不碰 DOM）
export function toGray(data /*Uint8ClampedArray RGBA*/, w, h) -> Float32Array  // 长度 w*h，0..255
export function gaussianBlur(gray /*Float32Array*/, w, h, radius /*0.5..3*/) -> Float32Array
export function sobel(gray, w, h) -> Float32Array   // 梯度幅值 0..255 已归一
export function binarize(mag, w, h, threshold /*0..255*/) -> Uint8ClampedArray // RGBA：线=黑(0,0,0,255) 底=白(255,255,255,255)
export function denoise(rgba, w, h) -> Uint8ClampedArray // 简单去孤立点/开运算

// DOM 包装：source 可为 HTMLImageElement / HTMLCanvasElement / ImageBitmap
export function renderLineArt(source, opts) 
// opts: { maxEdge=1600, radius=1.4, threshold=55, mode='line'|'sketch', simplify=false }
// 返回 { canvas, width, height }；canvas 为 HTMLCanvasElement，含最终图（line=白底黑线；sketch=灰度）
```

要求：
- 必须**分离纯函数与 DOM 包装**，纯函数用于 Node 单测。
- Sobel 前后做好归一化；binarize 的 threshold 越小 → 黑线越多（符合直觉）。
- 大图先降采样到长边 ≤ `maxEdge`。
- 再写 `js/_selftest/imageproc.test.mjs`：构造一张「左黑右白」的合成边缘图（如 64×64，左半 0 右半 255），断言 `sobel` 在分界处数值显著大于内部；断言 `binarize` 在分界处产生黑线像素。`node js/_selftest/imageproc.test.mjs` 打印 `ALL PASS` 退出码 0。

---

## 2) `js/editor.js` + `js/history.js` — 涂色引擎（子代理 B）

```js
import { History } from './history.js'   // 你实现
export class PaintEditor {
  constructor({ lineCanvas, colorCanvas, container })
  setSource(lineCanvas /*HTMLCanvasElement*/)  // 用其尺寸初始化 colorCanvas（按 devicePixelRatio），清空涂层、重置历史
  setTool(tool /*'brush'|'bucket'|'eraser'|'eyedropper'*/)
  setColor(hex /*'#rrggbb'*/)
  setSize(px /*2..40 逻辑像素*/)
  setGapClose(enabled /*boolean*/)   // 防漏色：线条掩码 1px 膨胀，堵 1px 断口
  onPick(cb(hex /*'#rrggbb'|null*/)) // 吸管取色回调
  pickColorAt(fx, fy) -> '#rrggbb'|null  // 读涂层像素；alpha<16/越界返回 null
  undo() -> boolean
  redo() -> boolean
  canUndo() -> boolean
  canRedo() -> boolean
  cancelStroke()            // 回滚进行中的半笔（双指手势抢占时用）
  restoreColor(source)      // 断点续涂：把已保存涂层画回来并重置历史
  clear()
  toExportCanvas() -> HTMLCanvasElement   // 白底 → color →(multiply) line
  onStateChange(cb(state/*{canUndo,canRedo}*/))
  destroy()
}
// history.js
export class History { constructor(cap=20) push(snapshot) canUndo() canRedo() undo()->snapshot|null redo()->snapshot|null current()->snapshot|null reset() }

// 纯像素级油漆桶（可在 Node 单测，不依赖 DOM）
export function bucketFillPixels(data, w, h, mask, seedX, seedY, target, tolerance=28) -> number
// 纯函数：线条障碍掩码 1px 4 邻域膨胀（防漏色），可在 Node 单测
export function dilateMask(mask, w, h) -> Uint8Array
```

要求：
- 双画布叠加；`colorCanvas` 透明，绘制只落在它上面；CSS 上 `#color-canvas { mix-blend-mode: multiply }` 让黑线透出。
- **坐标映射**：不能直接用 `offsetX`；用 `colorCanvas.getBoundingClientRect()` 反算到 canvas 像素：`x=(clientX-rect.left)/rect.width*canvas.width`。这样即使 `#canvas-wrap` 被 CSS transform（translate+scale）缩放/平移也准。
- 画笔：Pointer Events，`pointerdown` 起笔、`pointermove` 连点 `lineTo`、`pointerup` 收笔；`lineCap=round`。**笔刷像素粗细按 `clientWidth` 换算 DPR**（`dpr = 涂层后备宽 / colorCanvas.clientWidth`），不能用 `getBoundingClientRect().width`——后者含 CSS transform scale，放大到 3× 时会让 `lineWidth` 缩成 1/3、笔触变细。
- 橡皮：`globalCompositeOperation='destination-out'`，画完恢复 `source-over`。
- 油漆桶：边界 = `lineMask`（lineCanvas 亮度<128 的像素）；透明连通区可填，**已涂区域可在颜色容差内直接换色**（visited 掩码防环）；用**扫描线（Span Flood Fill）**按行整段填充，语义与逐像素 4 邻域版一致但大图更快；填完边缘外扩 1px 盖住抗锯齿白边。`setGapClose(true)` 时用 `dilateMask` 把障碍膨胀 1px，封住线稿细缝，multiply 混合下视觉线条不变粗。
- 吸管：`pickColorAt` 读涂层像素，alpha>=16 返回 `#rrggbb`，否则 null；取色成功由 main 选中颜色并切回上一个涂色工具。
- `toExportCanvas`：先白底 → 画 colorCanvas → `globalCompositeOperation='multiply'` 叠 lineCanvas → 恢复 `source-over`，保证导出与所见一致、黑线不被覆盖。
- 撤销/重做：每笔（或每次填色/清空）结束推入 `ImageData` 快照（`ctx.getImageData`），撤销/重做时 `putImageData`；编辑器栈深 10。
- 必须在每步操作后调用 `onStateChange` 通知按钮可用态。
- `destroy()` 解绑所有事件。
- 只写 `js/editor.js` 与 `js/history.js`；`node --check` 两个文件通过。

---

## 3) `js/storage.js` + `js/export.js`（子代理 C）

```js
// storage.js  IndexedDB：db 'pic2line' v1 / store 'drafts' keyPath 'id' autoIncrement
export async function initStorage() -> boolean        // 打开 db；失败返回 false（隐私模式/不支持）
export async function saveDraft({ name, thumb, lineBlob, colorBlob, width, height }) -> id  // 新增
export async function updateDraft(id, draft) -> id|null   // 更新已有草稿（同稿重复保存用）；不存在返回 null
export async function listDrafts() -> Array<{id,name,thumb,hasResume,createdAt,updatedAt}>  // 按 updatedAt 倒序
export async function getDraft(id) -> object|null     // 含 lineBlob/colorBlob，用于断点续涂
export async function deleteDraft(id) -> void
export async function clearDrafts() -> void
export async function pruneDrafts(max=12) -> void     // 只保留最近 max 条，多余的删除
```
- 所有方法**必须** try/catch，失败时不抛出到调用方（返回 false/[]/null），避免阻断主流程。
- 存缩略图 dataURL + 线稿/涂层 PNG Blob（本地断点续涂用），不存原始照片。
- 同一作品多次保存：主控用 `state.currentDraftId` 记住记录 id，再保存走 `updateDraft(id, …)` 更新同一条；保存后 `pruneDrafts(12)` 清理超量旧记录。切换新图 /「以此图重绘」时清空 `currentDraftId`。

```js
// export.js
export function exportCanvas(canvas /*HTMLCanvasElement*/, filename='pic2line.png') -> Promise<boolean>
// canvas.toBlob('image/png') -> blob URL -> <a download> 点击 -> revoke；成功 true
export function canvasToDataURL(canvas, type='image/png', quality=0.95) -> string
```
- `exportCanvas` 失败（如 toBlob 返回 null 或被拦截）返回 false，由调用方做「长按保存」兜底。
- 只写 `js/storage.js`、`js/export.js`；`node --check` 通过。

---

## 验收
- 每个子代理交付后自报：文件路径、导出符号清单、`node --check` 结果（B/C）或自测结果（A）。
- 不得引入任何 import 之外的依赖；不得引用外部 URL。

