# 涂色魔法书 · Pic2Line

把照片一键变成可涂色的黑白线稿，再用手指上色，导出带走。

纯前端 · 零依赖 · 零构建 · 本地处理不上传照片

![首页](docs/screenshots/01-home-mobile.png)

## 功能

- **照片转线稿**：灰度 → 高斯模糊 → Sobel 边缘 → 自适应阈值 → 去噪，浏览器内实时完成
- **两种风格**：`线稿`（白底黑线，适合涂色）、`素描`（灰度铅笔感）
- **照片简化**：两遍中值滤波抹平树叶/草地等细碎纹理，实景照片也能涂
- **涂色编辑器**：画笔、油漆桶（按线条边界只填连通区域，可在**已涂区域直接换色**）、橡皮、吸管取色（自动切回上一个工具）、撤销/重做、清空、1×–3× 缩放（点缩放值一键复位）
- **防漏色**：一键把线条障碍膨胀 1px，堵住线稿细小断口，大图用油漆桶不串色
- **笔刷手感**：笔刷粗细实时显示数值，拖动滑杆时中央浮现尺寸预览圈；最近用色条记忆 5 个自定义色
- **参数页**：清晰线稿 / 风景简化 / 细腻素描 三个场景预设；按住「对比原图」看前后差异；可单独「下载线稿」
- **放大平移**：桌面滚轮缩放 / 空格+左键或中键拖拽平移；手机双指捏合缩放 + 双指拖拽平移；放大后笔触粗细保持稳定
- **导出与草稿**：导出 PNG 文件名带本地时间戳；本地 IndexedDB 保存最近作品，支持**断点续涂**；同一作品重复保存自动更新同一条、只留最近 12 条
- **桌面快捷键（辅助）**：`Ctrl/Cmd+Z` 撤销、`Ctrl/Cmd+Y` 或 `Ctrl/Cmd+Shift+Z` 重做；`B/G/E/I` 切换画笔/油漆桶/橡皮/吸管；`[` `]` 调整笔刷
- **响应式**：手机竖屏优先，PAD/PC 自适应；移动端顶部宿主控件避让

| 调整线稿 | 涂色编辑器 | 涂色成品 |
| --- | --- | --- |
| ![调整](docs/screenshots/02-process-mobile.png) | ![编辑](docs/screenshots/03-editor-mobile.png) | ![成品](docs/screenshots/07-demo-house.png) |

## 本地运行

项目使用原生 ES Module，**不能直接双击 `index.html`**（file:// 会被浏览器 CORS 拦截），需静态服务器：

```bash
# 任选其一
python -m http.server 8000
# 或
npx serve .
```

然后打开 <http://localhost:8000>。

## 目录结构

```
index.html              入口
css/style.css           样式与设计 token（白底 + #0866ff）
js/main.js              三屏状态机 / 交互接线
js/imageproc.js         线稿算法（纯函数 + renderLineArt）
js/editor.js            涂色引擎（画笔/油漆桶/橡皮/撤销）
js/history.js           撤销重做快照栈
js/export.js            PNG 导出
js/storage.js           IndexedDB 草稿
js/_selftest/           纯算法与存储契约自测（Node 运行）
assets/samples/         示例图
```

## 算法流程

```mermaid
flowchart LR
    A[选照片] --> B[降采样 长边≤1600]
    B --> C[转灰度]
    C --> D[高斯模糊]
    D --> E[Sobel 边缘]
    E --> F[自适应阈值二值化]
    F --> G[去噪]
    G --> H[白底黑线稿]
```

- 线稿阈值是**按像素覆盖率自适应**的，同一根滑杆在不同照片上都能稳定出线。
- `照片简化` 打开时先做两遍中值滤波再描边，并降低线条覆盖率。

## 测试

```bash
node js/_selftest/imageproc.test.mjs   # 线稿算法 51 项断言
node js/_selftest/editor.test.mjs      # 油漆桶 + 防漏色纯算法 31 项断言
node js/_selftest/storage.test.mjs     # 草稿存储契约 13 项断言
```

端到端（Playwright）覆盖首页、选图、线稿、素描、照片简化、场景预设、按住对比原图、下载线稿、进入编辑器、笔刷数值/预览圈、工具与颜色同步、吸管取色、最近用色、防漏色、桌面快捷键、缩放复位、导出、断点续涂、同稿去重、手机/桌面布局与 localStorage 前缀，共 34 项断言（v1.1.0）。

## 浏览器支持

现代移动与桌面浏览器（小米浏览器 / Chrome / Edge / Safari / Firefox）。需要支持 Canvas 2D、Pointer Events 与 ES Module。

## 已知限制

- 超过约 4000 万像素的照片会提示处理偏慢，内部按长边 1600 降采样。
- 「断点续涂」依赖 IndexedDB，数据仅存在当前浏览器，换设备/清缓存后不可恢复。

## 许可

MIT
