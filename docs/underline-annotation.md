# 下划线标注

PDF 工具坞新增 **划线**（顶栏为「下划线」）：像用笔划线一样拖过文字，按行落笔，
不铺整块底色。和已有一致：拖出来的仍是一张卡片，标注只是它在 PDF 上的投影。

## 入口

- 工具坞：`划线`（`data-testid="pdf-dock-underline"`）；嵌入工作台只有这一处。
- 顶栏工具组（非嵌入）：`下划线`（`data-testid="pdf-tool-underline"`）。
- 右键页面空白 → 标注工具 → 下划线。
- 粗读阶段（`firstPass`）禁用，和其它非高亮工具一致；回忆态禁用。

## 几何：一行一块

`pageText.lineRectsInRect(lines, rect)` 把选区命中的文字行按阅读顺序分组：

- 同一视觉行的多个 run（PDF 文字层/OCR 都是行级 bbox）先合并，再与选区求交；
- 每行产出一块 `NormalizedBBox`，落到 `annotations.geometry_json.rects`；
- 选区只盖住半行时，划线也只到选区边缘，不会整行拉满；
- 文字层取不到（纯图片区、OCR 还没跑）时退回选区整块矩形——仍是一条线，位置在选区底部。

因此多行选区会写入多块几何，拖拽移动（`moveRects`）是整组一起动。

## 渲染

- 每块几何渲染成 `<g class="pdf-underline-mark">`：透明矩形负责命中与悬停反馈，
  `<line>` 画在行盒底部（`stroke-width: 2`，`vectorEffect: non-scaling-stroke`）。
- 悬停/选中：命中区淡绿底、线加深到 2.5px。选中态仍走 `selectedAnnotationId`，
  检查器、标签、链接、合并、删除与高亮完全一致。
- 拖拽预览是虚线 + 淡底，松手后替换为正式标注。
- 回忆态：与其它标注一样被遮挡块盖住，点开才揭示。

## 数据

- 复用 `annotations.kind = 'underline'`，schema v1 的 CHECK 约束本就允许四种 kind，
  **不需要迁移**，备份/merge 逻辑不动。
- 卡片内容、FSRS、脑图投影与高亮完全同构：区别只在 PDF 上怎么画。
- 后端校验 `validate_annotation` 允许 `highlight / underline / text / rectangle`，
  其它值返回 `unsupported annotation kind`。

## 边界

- 没有下划线颜色/粗细选择：目前固定墨绿色。要高亮底色请用高亮工具，两者可同时使用。
- 划线本身不可单独拖某一行，只能整张标注一起移动。
- OCR 行盒是估算的，倾斜/竖排页的线可能不贴合字形；扫描页需先生成文字层（打开即后台识别）。
- 0.81 起 `text`（文本框/文本标注）有创建入口：工具坞「文本」拖出区域 → 输入文字 → 保存为 `kind='text'` 标注；文字显示在框内并同步卡片摘录，右键「编辑文本…」可改，编辑进撤销栈。

## 验证

```bash
STEP=underline node scripts/mindmap-regression.mjs
```

断言：预置的两行下划线渲染成 2 条线、2 个命中区；用划线工具拖过正文两行后
`__createInputs` 里 `annotation.kind = 'underline'` 且几何拆成 2 块、摘录非空；
拖拽草稿被清理；切回高亮用同一套拖拽仍建 `highlight` 卡。

Rust：`cargo test --lib underline_annotation`（kind 落库、两块几何保留、非法 kind 被拒）。
