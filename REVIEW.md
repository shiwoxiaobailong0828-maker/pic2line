# 代码审核说明（v1.0.1 / commit 33280ba）

本文件给审核方（人或 AI）快速定位改动范围与验收标准。

## 审核范围

- 仓库：`shiwoxiaobailong0828-maker/pic2line`
- 基线：`665ce30`（v1.0.0）
- 待审：`33280ba`（v1.0.1，即当前 `main`）
- 查看差异：`git diff 665ce30..33280ba`
- 约束：纯前端、零第三方依赖、原生 ES Module；`js/imageproc.js` 对外函数签名不得变。

## 改动文件

| 文件 | 改动要点 |
| --- | --- |
| `css/style.css` | `#color-canvas { mix-blend-mode: multiply }`；`.stage.zoomed` 禁滚动；`.canvas-wrap.no-trans` 拖拽时关过渡 |
| `js/editor.js` | 新增纯函数 `bucketFillPixels`；`toExportCanvas()` 改为白底→涂层→multiply→线稿；新增 `canUndo/canRedo/cancelStroke/restoreColor` |
| `js/main.js` | 预览 720 / 编辑 1600；缩放平移（滚轮、空格+左键、中键、双指捏合+拖拽）；返回二次确认；断点续涂 `resumeDraft` |
| `js/storage.js` | `saveDraft` 存 `lineBlob/colorBlob`；`listDrafts` 返回 `hasResume`；新增 `getDraft(id)` |
| `js/_selftest/editor.test.mjs` | 新增 19 项油漆桶纯算法断言 |
| `CONTRACT.md` / `README.md` | 同步接口与功能说明 |

## 验收点（对应需求）

1. **P0 线稿不被遮盖**：画布上涂层与线稿 multiply 混合；导出 PNG 中黑线像素仍为深色（`toExportCanvas`）。
2. **P0 放大平移**：滚轮/按钮缩放；桌面空格+左键或中键拖拽；移动端双指捏合缩放 + 双指拖拽；1× 时偏移归零；坐标经 `getBoundingClientRect` 反算仍对齐。
3. **P1 油漆桶**：已涂区域可换色；种子与目标同色不产生历史；`visited` 防重复入队；填充边缘外扩 1px 消白边且不越线。
4. **P1 预览/返回**：滑杆预览使用 `maxEdge:720`；开始涂色使用 `1600`；有涂色返回弹确认。
5. **P2 断点续涂**：保存后可从首页最近作品恢复线稿+涂层；无 Blob 数据时回退「以此图重绘」。

## 本地验证

```bash
# 静态服务器（file:// 不支持 ES Module）
python -m http.server 8000

# 单测
node js/_selftest/imageproc.test.mjs   # 期望 51 项 ALL PASS
node js/_selftest/editor.test.mjs      # 期望 19 项 ALL PASS
```

E2E 使用 Playwright（非仓库依赖）：`p2l_test.mjs`，期望 34 项全 PASS。

## 已知边界

- 断点续涂依赖 IndexedDB，仅当前浏览器有效。
- 超大图（>4000 万像素）会提示处理偏慢，内部按长边 1600 降采样。
- 平移范围按舞台尺寸做了 clamp，放大倍数上限 3×。
