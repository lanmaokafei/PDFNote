# 大画布分片加载设计（L1，>5000 卡）

> 状态：阶段 0–4 + PDF 按文档取卡已实现（2026-12-17），随 0.84.0 发布。大画布（>800 卡）走分片模式；≤800 卡保留旧路径。目标是把脑图从「一次加载整库卡片」改成
> 「轻量骨架 + 视口窗口取全文」，让 5000+ 张卡的画布仍可打开、缩放、拖拽与编辑。

## 1. 现状与瓶颈

| 环节 | 现状 | 5000 卡时的问题 |
|---|---|---|
| 启动 | `App` 启动即 `useCardStore.loadCards()` → `list_cards(limit=10000)` | 首屏就把全部 `Card`（含 `excerpt` / `user_note` / `excerpt_image` base64）拉进内存 |
| 画布归属 | 先 `list_mindmap_layout(canvasId)` 拿到 `card_id`，再在前端按 `scopedIds` 过滤 `cardsById` | 布局行很轻，但卡片内容已经全量在 store 里 |
| 节点 | `orderedVisibleCards` 对所有可见卡生成 React Flow node；>60 才 `onlyRenderVisibleElements`，<0.45 只切 lite 样式 | 5000 个 node 对象 + 5000 个 `MindmapNode` 组件（即使 lite 也挂 DOM） |
| 链接 | `listCardLinks()` 全量 | 通常远小于卡片数；但无法只取当前窗口 |
| 版式/整理 | `buildTreeLayout` 用 `Card` 全字段，实际只读 `id/parent_id/sort_order/created_at` | 不需要全文即可计算 |

**核心判断**：画布布局、父子关系、折叠、连线、整理、选中只需要「骨架」；
只有真正显示在屏幕上的节点才需要全文/图片。

## 2. 目标与非目标

### 目标

- 5000 张卡（单画布）首屏可交互；加载骨架不读全文与图片。
- 正常缩放下只挂载视口内节点（含缓冲区），平移/缩放时增量取全文。
- 低缩放（全图概览）不挂 5000 个 DOM 节点。
- 折叠、整理、拖拽、跨画布移动、选中、撤销、PDF 建卡等现有行为不回退。
- **不改数据库 schema**（无需迁移），新增只读查询命令与前端 store。

### 非目标（后续单独立项）

- 卡片盒 / 复习 / 资料库的分页（仍使用全局 `useCardStore`；本设计只保证脑图大画布）。
- 多端同步、协同编辑、服务端存储。
- 超过 5 万卡的虚拟化；骨架仍会一次读完画布全部行。

## 3. 总体方案

```
list_mindmap_skeleton(canvasId)
        │  id, parent_id, sort_order, collapsed, title, page, x, y, ...
        ▼
  useMindmapCanvasStore  ── 树/父子/可见集合/折叠/边（骨架）
        │
        ├─ 视口（世界坐标）裁剪 ──► 需要全文的 card_id 列表（≤120）
        │                              │
        │                              ▼
        │                    list_cards_by_ids(ids)  ── 全文 Card（LRU 缓存）
        │                              │
        │                              ▼
        │                    React Flow nodes（只含窗口内节点）
        │
        └─ zoom < 0.45 ──► 离屏 canvas 概览（全部骨架，零 DOM 节点）
```

### 3.1 骨架（CardSkeleton）

骨架是只读投影，不落库、不带图片/长文本：

```rust
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CardSkeleton {
    pub id: String,
    pub parent_id: Option<String>,
    pub sort_order: i64,
    pub collapsed: bool,
    pub title: String,        // question 优先，否则 excerpt 前 80 字，否则「未命名卡片」
    pub document_id: Option<String>,
    pub page: Option<u32>,
    pub x: f64,
    pub y: f64,
    pub has_image: bool,      // excerpt_image IS NOT NULL，但不传 base64
    pub child_count: u32,
    pub inbound_count: u32,   // 反向链接角标，避免为角标加载全部卡片
}
```

查询（只读，无 schema 变更）：

```sql
SELECT c.id, c.parent_id, c.sort_order, c.collapsed,
       CASE WHEN trim(c.question) <> '' THEN c.question
            WHEN trim(c.excerpt) <> '' THEN substr(trim(c.excerpt), 1, 80)
            WHEN trim(c.user_note) <> '' THEN substr(trim(c.user_note), 1, 80)
            ELSE '未命名卡片' END,
       c.document_id, c.page, ml.x, ml.y, (c.excerpt_image IS NOT NULL),
       (SELECT COUNT(*) FROM cards ch WHERE ch.parent_id = c.id AND ...排除回收站...),
       (SELECT COUNT(*) FROM card_links l JOIN cards src ... WHERE l.target_card_id = c.id)
FROM mindmap_layout ml JOIN cards c ON c.id = ml.card_id
WHERE ml.canvas_id = ?1 AND c.surface_mindmap = 1
  AND NOT EXISTS (SELECT 1 FROM card_trash t WHERE t.card_id = c.id)
  AND (c.document_id IS NULL OR NOT EXISTS (SELECT 1 FROM document_trash d WHERE d.document_id = c.document_id))
ORDER BY c.id
```

- 5000 行约 1–2 MB JSON；复用 `idx_mindmap_layout_canvas`，`cards(id)` 主键 JOIN。
- `title` 截断在 SQL 内完成，不把长摘录带出数据库。
- 子节点计数/反向计数只用于角标，不参与编辑。

### 3.2 后端命令

| 命令 | 输入 | 输出 | 约束 |
|---|---|---|---|
| `list_mindmap_skeleton` | `canvasId` | `CardSkeleton[]` | 只读；5000 行目标 <150ms |
| `list_cards_by_ids` | `ids: string[]` | `Card[]`（缺省不含 `excerpt_image`） | ≤120 个 id；保持入参顺序；自动排除回收站 |
| `get_card_image` | `cardId` | base64/`null` | 仅节点进入视口且 `hasImage` 时调用；LRU 缓存 |
| `list_card_links_for_cards` | `canvasId, ids` | 仅两端都在 `ids` 的链接 | 窗口内连线；不返回整画布链接 |

`list_cards_by_ids` 走 `cards` 主键 `IN (...)` + 现有 `attach_tags`；不返回 `excerpt_image`，
改由 `get_card_image` 按需取，避免 100 张带图卡一次传几十 MB。

### 3.3 前端 store

新增 `src/features/mindmap/canvasStore.ts`（仅大画布模式使用）：

```ts
interface CanvasState {
  canvasId: string
  skeletons: Record<string, CardSkeleton>
  fullCards: Record<string, Card>     // LRU 上限 300 张 / 预算 64MB
  positions: Record<string, Point>    // 来自 skeleton，拖动时本地更新
  loadedWindow: Set<string>
  status: 'idle' | 'loading' | 'ready' | 'error'
  // actions
  loadCanvas(canvasId): Promise<void>
  loadWindow(ids: string[]): Promise<void>     // 合并请求、代数校验、LRU 淘汰
  applyPositions(batch): void
  invalidate(ids?: string[]): void             // 建卡/删卡/改父/换画布后刷新骨架
}
```

- **开关**：`skeletonCount > 800` 进入大画布模式；≤800 继续走现有 `useCardStore` 路径，
  避免小画布回归。大画布模式不再调用 `loadCards()`。
- **启动解耦**：`App` 启动不再无条件 `loadCards()`；资料库不需要卡片。
  进入卡片盒 / 复习 / PDF 等仍走旧 store 的视图时再按需 `ensureCardsLoaded()`。
  这一条是前置改造（阶段 0），否则大画布仍会被全局加载拖慢。
- 画布切换 / 文档切换：清空 `fullCards` 与 `loadedWindow`，重新拉骨架；代数 `generation` 丢弃迟到响应。

### 3.4 视口裁剪与取数

1. 用 React Flow 的 `useViewport()` 拿 `{x, y, zoom}`；仅在 `onMoveEnd` 或缩放停止 120ms 后计算，
   不按帧触发。
2. 屏幕视口 → 世界矩形：
   `left = (0 - x) / zoom`，`right = (width - x) / zoom`，上下同理；四周加 1 屏缓冲区。
3. 用骨架位置过滤：位置落在世界矩形内、且不在折叠祖先下的节点，按到视口中心的距离排序，
   取前 **120** 个作为目标窗口。
4. 与 `loadedWindow` 求差：只请求新增 id；离开窗口的 id 留在 LRU，超过 **300** 时按最近最少使用淘汰。
5. `list_cards_by_ids` 返回后合并 `fullCards`；React Flow `nodes` 只由
   `loadedWindow`（有 fullCard 且有骨架）生成，其余不挂载。
6. 快速平移：同一时刻只保留一个在途请求；新窗口到达后取消/忽略旧响应；拖动中先显示骨架占位，
   `onMoveEnd` 后再补全文（不阻塞拖动）。

### 3.5 渲染分层

| 缩放 | 渲染 | 说明 |
|---|---|---|
| `zoom ≥ 0.45` | React Flow `nodes = 窗口内完整节点（≤120）` | 现有 `MindmapNode` 不变；连线=骨架父子边 + 窗口内 link 边 |
| `zoom < 0.45` | React Flow `nodes = []`，覆盖一层离屏 `<canvas class="mindmap-overview">` | 用骨架坐标把所有可见节点画成 6–10px 小方块/短标题条 + 父子连线；`pointer-events:none`，平移/缩放仍由 React Flow 接收 |
| 折叠节点 | 骨架参与可见集合计算 | 折叠时不高亮/不加载隐藏子树；展开后按新视口补取 |

- overview 的画布只画几何，不挂 5000 个 DOM，内存 O(节点数) 但只占一块位图。
- 视口变化时用 `requestAnimationFrame` 重画 canvas；超过 5000 节点只画色块不画文字。
- 现有 lite 模式（`zoom < 0.45` 只渲染标题条）保留给 ≤800 卡的小画布；大画布走 overview。

### 3.6 交互与状态

| 交互 | 大画布处理 |
|---|---|
| 拖动节点 / 多选拖动 | 只操作骨架 + `positions`；落盘 `save_mindmap_layout`；不依赖全文 |
| 整理 / 自动布局 | 用骨架（`id/parent_id/sort_order`）跑 `buildTreeLayout`，不需要全文；保存后刷新窗口 |
| 折叠 / 展开 | 更新 skeleton.collapsed；重算可见集合；窗口重算 |
| 点击打开编辑 / AI 解析 / 标签 / 链接面板 | 节点已加载全文；若被 LRU 淘汰，先 `loadWindow([id])` 再打开 |
| 跨画布移动 / 新建子卡 / 删除 | 复用现有命令；完成后 `invalidate([...])` 重拉骨架并清相关全文缓存 |
| 框选 / 保存坐标 | 只保存窗口内已加载节点；离开窗口的选中项清除 |
| 主动回忆（脑图） | 队列从骨架按顺序生成；当前卡 + 后 2 张按需取全文；揭示前不加载答案全文 |
| 反向链接角标 | `inbound_count` 由骨架返回，不需要全量卡片 |
| PDF 建卡 / 从资料库跳转 | 建卡后刷新骨架；若新卡不在当前窗口，按现有逻辑定位到视口中心并加载 |
| 撤销 / 重做 | 撤销闭包以 id 调用现有命令；完成后按需 `invalidate` 或局部更新缓存 |

### 3.7 数据一致性与失效

- **唯一数据源仍是 SQLite**：骨架与全文缓存都是派生投影；所有写操作走现有 Tauri 命令。
- 本地乐观更新（拖动、折叠）先改 skeleton/positions，失败回滚并提示。
- 跨组件事件 `pdfnote:mindmap-changed` 触发骨架重拉；`pdfnote:card-deleted` 从缓存删除。
- 缓存内卡片被编辑（`updateCardContent`）后替换 `fullCards[id]` 并更新骨架 title（若问题/摘录变短）。
- 画布切换、文档切换、备份恢复完成后清空全部缓存；不在前端做跨画布共享缓存。

## 4. 性能预算与验收

测试夹具：Rust 生成 5000 张卡（跨 5 个章节，含 10% 长摘录、5% 带 `excerpt_image`）落在单画布。

| 指标 | 目标 |
|---|---|
| 首屏：`list_mindmap_skeleton` IPC + 首帧可交互 | P95 < 600ms（骨架查询 <150ms） |
| 骨架 JSON / 内存 | < 3MB；不包含 `excerpt` 全文与图片 base64 |
| 平移：新窗口 ≤120 张全文取数 | P95 < 150ms（本地 IPC） |
| 拖动 / 缩放帧率 | 拖动 ≥45fps（当前 5000 卡路径基线先记录再对比） |
| 稳态内存 | 相对当前全量加载下降 ≥50%；`fullCards` 不超过 300 张 / 64MB |
| DOM | 正常缩放视口内节点 ≤80；低缩放 overview 节点 0 |
| 回归 | 现有 `STEP=perf CARD_COUNT=5000` 断言 `__mindmapPerf` 新增 `skeleton/fullLoaded/overview` 字段；小画布（≤200）行为不变 |

## 5. 分阶段落地

| 阶段 | 内容 | 独立可验收 |
|---|---|---|
| 0 | ✅ `App` 启动去掉无条件 `loadCards()`，改各视图按需加载 | `STEP=startup-no-cards`：资料库 `list_cards` 调用 0 次，进卡片盒后才加载 |
| 1 | ✅ Rust `list_mindmap_skeleton` / `list_cards_by_ids` / `get_card_image` / `list_card_links_for_cards` + 单测 | `skeleton_and_window_queries_lighten_large_canvas` 通过；未做 5000 行基准 |
| 2 | ✅ 大画布模式（阈值 800）：骨架/窗口/LRU/拖动/整理；状态放在 `MindmapWorkspace` 本地 ref+state | `STEP=large-canvas CARD_COUNT=5000`：list_cards 0、节点 9、fullLoaded 9、拖动落盘、整理后 1 节点 |
| 3 | ✅ 低缩放 overview canvas；大画布下大纲/回忆入口改为提示不切换 | `STEP=large-canvas` 缩到 0.287：overview canvas=1、节点 DOM=0 |
| 4 | ✅ 性能回归 `STEP=large-canvas` + 文档边界（小画布旧路径有意保留） | 全套 75 STEP + 冒烟 |

### 涉及文件

- 后端：`src-tauri/src/cards.rs`（新增骨架/批量查询）、`commands.rs`、`lib.rs`
- 前端：`src/store/cardStore.ts`（按需加载）、`src/App.tsx`（去掉启动全量加载）、
  `src/features/mindmap/canvasStore.ts`（新）、`MindmapWorkspace.tsx`（窗口/overview 分支）、
  `MindmapNode.tsx`（仅在节点已加载全文时渲染；可选骨架占位）、`services/pdfnote.ts`
- 测试：Rust `cards::tests`、`scripts/mindmap-regression.mjs`（`STEP=perf` 大画布分支、`STEP=large-canvas`）

## 6. 风险与备选方案

| 风险 | 应对 |
|---|---|
| React Flow 对 `nodes` 数组变化敏感，窗口切换可能抖动 | 窗口仅在停止平移 120ms 后提交；节点对象缓存按 id 复用；避免在 `onMove` 中 setState |
| 折叠/多选/回忆跨越未加载节点 | 选择只保留窗口内；回忆按需加载当前卡；折叠只用骨架重算可见集合 |
| 链接 / 反向链接角标不一致 | 骨架返回 `inbound_count`；窗口内只画两端都已加载的 link 边 |
| 全局 `useCardStore` 仍被其他视图全量加载 | 阶段 0 先按视图懒加载；卡片盒/资料库的分页另立 L1b，不阻塞脑图 |
| 5000 骨架一次读仍慢 | 骨架只做必要列与 `substr`；基准目标 <150ms；超过 2 万卡再考虑按视口分片查询骨架 |
| 现有小画布回归 | 大画布模式用阈值 800 隔离，小画布继续旧路径；新旧路径共用命令与布局算法 |

**被否决的方案**：

- *只把 `list_cards` 的 limit 调大/调小*：调小会丢卡，调大不解决内存与首屏。
- *骨架也走全局 store*：仍需加载全文，治标不治本。
- *用后端按视口 SQL 分页取全文*：需要给 `mindmap_layout` 加空间索引并处理缩放/折叠可见性；
  骨架 + 前端裁剪在这个规模下更简单，且整理/拖拽本来就需要全部坐标。
- *直接删掉折叠/整理能力换性能*：不可接受，这些是现有核心功能。

## 6.1 实现注记与边界（2026-12-16）

- 阈值 `LARGE_CANVAS_THRESHOLD = 800`；窗口 `LARGE_WINDOW_LIMIT = 80`；缓存 `LARGE_CARD_CACHE_LIMIT = 300`。
- 大画布模式下 **大纲视图与主动回忆入口会给出提示并保持画布**（骨架没有全文，避免编辑覆盖摘录/答案）；小画布不受影响。
- 大画布下链接仍读取全量 `list_card_links`（仅用于反链面板与边过滤），节点边只画窗口内两端都存在的；`list_card_links_for_cards` 命令已备好，后续可切。
- PDF 工作区改为 `list_cards_by_document(documentId)` 只取当前文档卡片，不再调用全局 `loadCards()`；文档内嵌脑图同样不再触发全量取卡（`STEP=perf CARD_COUNT=900/5000` 断言 `list_cards=0`、`list_cards_by_document>0`）。代价：PDF 的标题链接/合并面板只覆盖当前文档卡片。
- 窗口取数只对 `has_image` 的真实图片调 `get_card_image`；无图卡片一次 IPC 取全文。
- 低缩放 overview 用 `canvas` 画骨架块 + 父子线，不响应点击；放大回正常缩放后恢复 React Flow 节点。

## 7. 明确不做

- 不改 `mindmap_layout` / `cards` 表结构，不加迁移。
- 不在本设计里做卡片盒 / 复习队列 / 资料库的分页；它们后续可复用本设计的
  `list_cards_by_ids` 与按需加载模式。
- 不做服务端渲染或 Web Worker 布局；5000 节点的树计算在 JS 主线程仍可控，
  若基准不达标再单独立项搬 Worker。
