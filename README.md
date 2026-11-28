# 涂色魔法书 · Pic2Line

把照片一键变成可涂色的黑白线稿，再用手指上色，导出带走。

纯前端 · 零依赖 · 零构建 · 本地处理不上传照片

![首页](docs/screenshots/01-home-mobile.png)

## 功能

- **照片转线稿**：灰度 → 高斯模糊 → Sobel 边缘 → 自适应阈值 → 去噪，浏览器内实时完成
- **两种风格**：`线稿`（白底黑线，适合涂色）、`素描`（灰度铅笔感）
- **照片简化**：两遍中值滤波抹平树叶/草地等细碎纹理，实景照片也能涂
- **涂色编辑器**：画笔、油漆桶（按线条边界只填连通区域）、橡皮、撤销/重做、清空、1×–3× 缩放
- **导出与草稿**：导出 PNG；本地 IndexedDB 保存最近作品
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
js/_selftest/           线稿算法单测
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
node js/_selftest/imageproc.test.mjs   # 51 项断言
```

端到端（Playwright）覆盖首页、选图、线稿、素描、照片简化、进入编辑器、画笔、撤销、缩放、导出、最近作品与油漆桶边界，共 17 项断言。

## 浏览器支持

现代移动与桌面浏览器（小米浏览器 / Chrome / Edge / Safari / Firefox）。需要支持 Canvas 2D、Pointer Events 与 ES Module。

## 已知限制

- 放大到 1.5×–3× 后暂不支持拖拽平移，需要看角落请先缩小。
- 「最近作品」是缩略图，点开是「以此图重绘」，不是恢复当时涂层续涂。
- 超过约 4000 万像素的照片会提示处理偏慢，内部按长边 1600 降采样。

## 许可

MIT
