# 代码审核说明（v1.1.0 / commit 0507489）

本文件给审核方（人或 AI）快速定位改动范围、验收点与合规情况。

## 审核范围

- 仓库：`shiwoxiaobailong0828-maker/pic2line`
- 基线：`fb46b26`（v1.0.2，含审核说明）
- 待审：`0507489`（v1.1.0，本次提交）
- 查看差异：`git diff fb46b26..0507489`
- 约束：纯前端、零第三方依赖、原生 ES Module、零构建；`js/imageproc.js` 对外函数签名不变；所有资源相对路径；手机触摸与桌面鼠标双端可用。

## 改动文件

| 文件 | 改动要点 |
| --- | --- |
| `index.html` | 编辑页加「吸管」工具、`#btn-gap` 防漏色开关、`#recent-colors` 最近用色条、`#brush-size-val` 数值、`#size-hint` 尺寸预览圈；`#zoom-val` 由 span 改为可聚焦 `button`；处理页加 3 个场景预设、`#btn-compare` 按住对比、`#btn-download-line` 下载线稿 |
| `css/style.css` | 新控件样式；`.stage` 改为 `touch-action:none` 并 `position:relative`；`.size-hint` 指针穿透；`.save-mask` 顶部/底部安全区 padding；`.actions` 自适应换行 |
| `js/editor.js` | 新增纯函数 `dilateMask(mask,w,h)`；`PaintEditor` 新增 `setGapClose()`、`onPick()`、`pickColorAt()`；工具集合加入 `eyedropper`；`setSource` 保存 `_rawLineMask` 并按开关决定是否膨胀；吸管点击只回调取色、不落笔 |
| `js/main.js` | 移除 `window.__pic2line` 调试句柄；新增 `pic2line:recent_colors` / `pic2line:hint_seen` 本地设置（带前缀 + try/catch）；吸管取色后自动切回上一个涂色工具；笔刷数值与尺寸预览圈；场景预设；按住对比原图；下载线稿；高清生成按钮反馈；导出文件名加本地时间戳；桌面辅助快捷键；首次进入编辑页提示 |
| `js/_selftest/editor.test.mjs` | 新增 `dilateMask` 8 项断言（合计 31 项） |
| `CONTRACT.md` / `README.md` | 同步新 API、DOM 约定、功能说明与测试数量 |

## 验收点（对应 6 项功能）

1. **吸管取色 + 最近用色**：`pickColorAt()` 读涂层像素，`alpha>=16` 返回 `#rrggbb`、透明/越界返回 `null`；`onPick` 回调成功后 `selectColor(hex)` 并 `syncToolUI(state.paintTool)` 切回上一个涂色工具（默认画笔）；点透明区只 `toast('这里还没有涂色哦～')`；最近用色最多 5 个自定义色（不与预设重复），键 `pic2line:recent_colors` 持久化。
2. **笔刷数值 + 尺寸预览圈**：`#brush-size-val` 实时显示 `${size}px`；拖动滑杆时 `#size-hint` 出现，直径 `size × state.zoom`，边框用当前色（白色时改深灰），`pointer-events:none`，松手约 400ms 淡出。
3. **场景预设 + 按住对比 + 高清反馈**：`清晰线稿/风景简化/细腻素描` 联动 `threshold/radius/mode/simplify` 并触发重渲染；`#btn-compare` 用 Pointer 事件（down 显示原图、up/cancel/leave 恢复线稿），仅 `sourceImage` 存在时显示；`startColoring` 先把按钮置 `生成中…` 并禁用，等两帧 `requestAnimationFrame` 后再同步高清渲染，结束后恢复。
4. **防漏色**：`dilateMask` 对 `_rawLineMask` 做 1px 4 邻域膨胀；`setGapClose(true)` 用膨胀掩码、关闭恢复原始；因 `mix-blend-mode:multiply`，黑线视觉不变粗；工具栏按钮同步 `aria-pressed`。
5. **下载线稿 + 时间戳 + 首次提示**：`#btn-download-line` 按 `maxEdge:1600` 渲染当前线稿并 `exportCanvas`，失败走 `showSaveFallback`；导出名为 `pic2line-YYYYMMDD-HHmmss.png`；首次进编辑页 toast 一次并写 `pic2line:hint_seen`。
6. **桌面快捷键 + 无障碍**：编辑页焦点不在输入控件时支持 `Ctrl/Cmd+Z` 撤销、`Ctrl/Cmd+Y`/`Ctrl/Cmd+Shift+Z` 重做、`B/G/E/I` 切工具、`[`/`]` 调笔刷；`#zoom-val` 为 `button`，可键盘聚焦并复位 1×；双指手势挂在 `#stage` 捕获阶段，画布外围边缘起手也能接管。

## 合规收口

- 无 `window.__pic2line`、无 `.env`/密钥/可执行文件/服务端脚本。
- 所有 `localStorage` 键带 `pic2line:` 前缀，读写 `try/catch`。
- 全部资源相对路径；无外部 CDN/统计/登录/远程 API。
- 手机 `<=760px` 顶部控件避让 `--host-top-safe`；桌面 `>760px` 恢复常规间距。

## 本地验证

```bash
python -m http.server 8000

node js/_selftest/imageproc.test.mjs   # 51 项 ALL PASS
node js/_selftest/editor.test.mjs      # 31 项 ALL PASS
node js/_selftest/storage.test.mjs     # 13 项 ALL PASS
```

E2E（Playwright，非仓库依赖）：`p2l_v11_test.mjs`，34 项全 PASS。

## 打包自检（v1.1.0）

- 发布包：`pic2line-app-release-v1.1.0.zip`，12 个文件、66,079 字节，解压 147,955 字节；根目录直接含 `index.html`，仅 `index.html` / `css/` / `js/`（已剔除 `js/_selftest/`）/ `assets/`；无 README/CONTRACT/REVIEW/LICENSE/docs/版本库/脚本；无绝对路径、`../`、外部 URL。

## 已知边界

- 断点续涂依赖 IndexedDB，仅当前浏览器有效；最多保留最近 12 条草稿。
- 超大图（>4000 万像素）会提示处理偏慢，内部按长边 1600 降采样。
- 防漏色是 1px 膨胀，能堵 1px 级断口；更大裂口仍需先用画笔补线。
