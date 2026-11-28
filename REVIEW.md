# 代码审核说明（v1.0.2 / commit 88ec1a1）

本文件给审核方（人或 AI）快速定位改动范围与验收标准。

## 审核范围

- 仓库：`shiwoxiaobailong0828-maker/pic2line`
- 基线：`33280ba`（v1.0.1）
- 待审：`88ec1a1`（v1.0.2，即当前 `main`）
- 查看差异：`git diff 33280ba..88ec1a1`
- 约束：纯前端、零第三方依赖、原生 ES Module；`js/imageproc.js` 对外函数签名不得变。

## 改动文件

| 文件 | 改动要点 |
| --- | --- |
| `js/editor.js` | 画笔 `dpr` 改用 `clientWidth`（不再用 `getBoundingClientRect().width`，放大不缩水）；`bucketFillPixels` 由逐像素 4 邻域改为**扫描线 Span Flood Fill**（语义不变、大图更快） |
| `js/main.js` | 新增 `syncToolUI()` 统一工具高亮/引擎状态；缩放值格式化为 1 位小数并支持点击复位；断点续涂无原图时返回直接回首页；空格键防误触按钮；平移/双指监听改挂 `#stage` 捕获阶段 + `paintLocked` 手势锁；保存同稿走 `updateDraft` + `pruneDrafts(12)` |
| `js/storage.js` | 新增 `updateDraft(id, draft)`（保留 createdAt、按需保留旧 Blob）与 `pruneDrafts(max=12)` |
| `index.html` / `css/style.css` | 缩放值加 `title="点击重置为 1×"` 与 `cursor:pointer` |
| `js/_selftest/editor.test.mjs` | 新增扫描线大片填充 4 项断言（合计 23 项） |
| `js/_selftest/storage.test.mjs` | 新增 storage 契约自测 13 项（导出齐全 + 无 IndexedDB 优雅降级） |
| `CONTRACT.md` / `README.md` | 同步 DPR、扫描线、updateDraft/pruneDrafts、测试数量 |

## 验收点（对应 6 项需求）

1. **放大笔触不缩水**：`_handlePointerDown` 用 `this._w / clientWidth` 计算 `dpr`；放大 3× 时 `clientWidth` 不变，`lineWidth` 在底图像素上恒定。
2. **工具 UI 与状态同步**：`startColoring` / `resumeDraft` 均走 `syncToolUI('brush')` + `selectColor(activeColor)`；切工具走同一函数，DOM `.active`、色板高亮与 `editor._tool/_color` 一致。
3. **缩放文本与复位**：`#zoom-val` 显示 `${Number(state.zoom.toFixed(1))}×`；点击调用 `resetView()` 回 1× 居中。
4. **断点续涂返回**：`!state.sourceImage` 时返回直接 `showScreen('home')` + `refreshRecent()`，不再进入无原图的处理页。
5. **空格与手势**：工具栏/缩放按钮点击后 `blur()`；键位表在编辑页拦截空格；平移与双指监听挂 `#stage` 捕获阶段；`paintLocked` 保证双指手势周期全部抬起前不再落笔。
6. **同稿保存与扫描线**：`state.currentDraftId` 复用同一个 `id`（`updateDraft`），保存后 `pruneDrafts(12)`；油漆桶改为按行 Span Fill，保持透明区填充/容差换色/同色返回 0/mask 不越界/外扩 1px。

## 本地验证

```bash
# 静态服务器（file:// 不支持 ES Module）
python -m http.server 8000

# 单测
node js/_selftest/imageproc.test.mjs   # 期望 51 项 ALL PASS
node js/_selftest/editor.test.mjs      # 期望 23 项 ALL PASS
node js/_selftest/storage.test.mjs     # 期望 13 项 ALL PASS
```

E2E 使用 Playwright（非仓库依赖）：`p2l_test.mjs`，期望 38 项全 PASS。

## 已知边界

- 断点续涂依赖 IndexedDB，仅当前浏览器有效；最多保留最近 12 条草稿。
- 超大图（>4000 万像素）会提示处理偏慢，内部按长边 1600 降采样。
- 平移范围按舞台尺寸做了 clamp，放大倍数上限 3×。
