# OpenBidKit-Yibiao-Web 企业级 UI 重设计规范与路由重构实施方案

> **文档用途**：可直接交付给前端开发 Agent 按阶段落地的完整规格与工程方案（不涉及服务端业务接口破坏性变更）。  
> **适用范围**：`OpenBidKit-Yibiao-Web/client`（React 19.1.1 + Vite 7.1.7 + TypeScript 5.9 + Radix UI + TanStack Query v5）及 `deploy/nginx` 静态资源配置校验。

---

## 一、现状审计与核心问题诊断

### 1.1 为什么当前 UI 显得粗糙、缺乏企业级质感

| 维度 | 当前现状（基于代码审计） | 企业级标书工作台目标态 |
| --- | --- | --- |
| **视觉风格** | 浅色模式堆砌大面积蓝紫径向光晕与高扩散蓝阴影（`--yb-shadow: 0 18px 40px rgba(33,116,253,0.07)`）；深色模式 `theme-soc-dark.css` 为网安大屏风（纯黑绿 `#070a09` + 荧光绿 `#35d883` + 轨道圆弧伪元素 + 点阵背景），与招投标文档审校场景严重违和 | **克制、专业、高信息密度的政企工作台（Enterprise Editorial Precision）**：纯色微灰画布 + 1px 细腻边框 + 沉稳靛蓝主色 + 专业 Slate 深色模式，长文阅读与高频表单审校不疲劳 |
| **导航与路径** | 侧边栏宽达 `286px`，只显示一级菜单；进入「标书生成 / 知识库 / 标书检查 / 格式管理」必须先经 `SecondaryMenuPage` 中转卡片页，二次点击才能进业务页；顶栏与侧栏信息割裂，且残留桌面 Electron `.is-mac` 拖拽条 | **240px（收起 60px）可折叠分组树形侧栏**，一键直达业务页；顶栏 `52px` 承载动态面包屑、全局任务指示器、主题切换与用户菜单；移除 Electron 拖拽残留 |
| **样式工程债** | `client/src/styles/` 下共有 **29 个全局 CSS 文件、总计 27,904 行**（仅 `feature-technical-plan.css` 6,299 行、`theme-soc-dark.css` 1,862 行），无作用域隔离、大量硬编码色值、手写散落 SVG 图标、部分操作仍用原生 `window.confirm` | **Tailwind CSS v4 + CSS Cascade Layers 渐进替换** + 语义化 CSS Variables + Radix UI / CVA 基础组件库 + `lucide-react` 统一图标体系，彻底消除 1,862 行暗色暴力覆盖层 |

### 1.2 「无法返回（去空白页）& 刷新回首页」根因

1. **纯内存状态路由**：`client/src/App.tsx` 使用 `useState<SectionId>('dashboard')` 管理页面，全程未写入浏览器 History 栈。浏览器历史只有 1 条初始记录，点击返回直接跳出站点到空白页；刷新页面后 React 状态重置为 `'dashboard'`。
2. **构建基路径隐患**：`client/vite.config.ts` 中 `base: './'` 为桌面壳/单层路径配置。一旦启用多级 URL（如 `/bid-generation/technical-plan`），刷新时浏览器会去请求 `/bid-generation/assets/xxx.js` 导致 Nginx fallback 返回 `index.html`，触发 MIME Error 白屏。**必须改为 `base: '/'`**（Nginx 配置 `deploy/nginx/yibiao-web.docker.conf` 与 `yibiao-web.conf.example` 已具备 `try_files $uri $uri/ /index.html;`）。
3. **子视图与流程状态未 URL 化**：
   - `AppRouter.tsx` 中的 `editingTemplateId` 存在内存 state，刷新丢失编辑上下文、返回无法退回列表；
   - `TechnicalPlanHome.tsx`（6 步）与 `FeasibilityReportHome.tsx`（6 步）的步骤切换未同步到 URL；
   - `ProjectSummaryPage` 依赖内存中的 `activeProjectId`，URL 无项目标识；
   - `DocsPage` 当前阅读文章、`SettingsPage` 当前设置 Tab 均未写入 URL。

### 1.3 是否可以使用 Tailwind CSS？

**结论：强烈推荐，且直接使用 Tailwind CSS v4（`tailwindcss` + `@tailwindcss/vite`）。**

- **兼容性**：项目已是 Vite `7.1.7` + React `19.1.1`，原生支持 `@tailwindcss/vite` 插件，无需 `postcss.config.js` / `tailwind.config.js`，编译极快。
- **防爆仓关键策略**：绝不可一次性删除现有 27,904 行 CSS 或直接放任 Preflight 破坏未重构页面与 `@docx-editor.dev/core/styles/editor.css`。必须通过 **CSS Cascade Layers（`@layer`）** 把旧样式整体隔离在 `legacy` 层，确保新编写的 Tailwind 工具类天然覆盖旧样式，同时未重构的业务页零破坏（详参第四章）。

---

## 二、企业级 UI 设计规范（Design System）

### 2.1 设计原则

1. **严肃可信、低噪克制**：大面积留白与中性灰承托内容，品牌色仅用于主操作（Primary CTA）、当前激活态与关键引导，杜绝大面积弥散渐变和霓虹装饰。
2. **高信息密度与清晰层级**：标书编制属于重度生产力工具，避免过度宽松的营销式大卡片，采用清晰的 1px 细边框、紧凑表头、清晰分组标题与右对齐等宽数字（`tabular-nums`）。
3. **AI 任务状态一等公民**：后台解析、目录生成、正文生成、废标检查均有长耗时异步任务，必须具备统一的状态徽章、进度条、日志折叠终端与全局运行指示器。
4. **文档纸张视觉隔离**：无论浅色还是深色模式，Word 排版预览、导出模板预览、`@docx-editor.dev` 编辑器区域一律保持**真实白纸黑字**（`--yb-paper-bg: #ffffff` / `--yb-paper-text: #111827`）。

### 2.2 色彩系统（Semantic Tokens）

统一通过语义化 CSS 变量驱动浅色与深色两套主题，组件一律消费语义 Token，**严禁在业务组件中写死 `#2174fd`、`#ffffff`、`#070a09` 等原始色值**。

> **兼容性说明**：保持 DOM 标记 `html[data-theme="soc-dark"]` 与 `localStorage` 键名 `yibiao_ui_theme` 不变，平滑升级其视觉为「专业炭灰深色（Enterprise Slate Dark）」。

| Token 名称 | 浅色模式（Default Light） | 深色模式（`data-theme="soc-dark"`） | 用途 |
| --- | --- | --- | --- |
| `--bg-canvas` | `#F8FAFC` | `#0B0F17` | 应用底层背景画布 |
| `--bg-surface` | `#FFFFFF` | `#111827` | 卡片、表格主体、侧栏、顶栏 |
| `--bg-surface-subtle` | `#F1F5F9` | `#161E2E` | 表头、次级面板、侧栏 Hover、代码/日志底 |
| `--bg-surface-elevated` | `#FFFFFF` | `#1E293B` | Dialog、Popover、Dropdown 浮层 |
| `--bg-control` | `#FFFFFF` | `#0F172A` | Input、Select、Textarea 背景 |
| `--border-default` | `#E2E8F0` | `rgba(148, 163, 184, 0.16)` | 卡片、分割线、表格边框 |
| `--border-strong` | `#CBD5E1` | `rgba(148, 163, 184, 0.28)` | 输入框默认边框、Hover 边框 |
| `--text-primary` | `#0F172A` | `#F1F5F9` | 标题、正文主色 |
| `--text-secondary` | `#475569` | `#94A3B8` | 说明文案、表单标签、次级数据 |
| `--text-muted` | `#94A3B8` | `#64748B` | 占位符、辅助时间戳、禁用文本 |
| `--brand` | `#1D4ED8` | `#3B82F6` | 主按钮、选中态、链接、进度主色 |
| `--brand-hover` | `#1E40AF` | `#60A5FA` | 主按钮 Hover |
| `--brand-subtle` | `#EFF6FF` | `rgba(59, 130, 246, 0.14)` | 导航选中底色、轻高亮标签底色 |
| `--brand-foreground` | `#FFFFFF` | `#FFFFFF` | 主色按钮上的文字 |
| `--status-success` / `bg` | `#15803D` / `#F0FDF4` | `#4ADE80` / `rgba(34, 197, 94, 0.14)` | 已完成、合规通过、连接正常 |
| `--status-warning` / `bg` | `#B45309` / `#FFFBEB` | `#FBBF24` / `rgba(245, 158, 11, 0.14)` | 资质临期、待审批、人工复核、任务暂停 |
| `--status-danger` / `bg` | `#B91C1C` / `#FEF2F2` | `#F87171` / `rgba(239, 68, 68, 0.14)` | 废标风险、资质过期、删除操作、任务失败 |
| `--status-info` / `bg` | `#0369A1` / `#F0F9FF` | `#38BDF8` / `rgba(56, 189, 248, 0.14)` | AI 运行中、解析中、系统通知 |
| `--focus-ring` | `rgba(29, 78, 216, 0.28)` | `rgba(59, 130, 246, 0.40)` | 键盘聚焦外环（`ring-2`） |
| `--paper-bg` / `--paper-text` | `#FFFFFF` / `#111827` | `#FFFFFF` / `#111827` | Word/模板纸张预览隔离色 |

### 2.3 字体与排版规范

- **正文字体栈**：`Inter, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", system-ui, -apple-system, sans-serif`
- **等宽字体栈**：`"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`
- **数字排版强制规则**：所有统计数字、字数统计、相似度百分比、报价金额、项目编号、日期时间统一加 `tabular-nums`（`font-variant-numeric: tabular-nums`）。

| 语义层级 | 字号 / 行高 | 字重 | Tailwind 类参考 | 典型场景 |
| --- | --- | --- | --- | --- |
| Page Title | `20px / 28px` | `600` | `text-xl font-semibold tracking-tight` | 页面顶部主标题 |
| Section Title | `15px / 22px` | `600` | `text-[15px] font-semibold` | 面板/表单分区标题 |
| Card / Table Title | `14px / 20px` | `600` | `text-sm font-semibold` | 卡片标题、弹窗标题 |
| Body | `13.5px / 22px` | `400` | `text-[13.5px] leading-[1.6]` | 正文、说明、文档内容 |
| Control / Table Cell | `13px / 20px` | `400` / `500` | `text-[13px]` | 按钮、输入框、表格行 |
| Meta / Caption | `12px / 18px` | `400` / `500` | `text-xs` | 时间、徽章、表头、表单提示 |
| KPI Metric | `24px / 32px` | `600` | `text-2xl font-semibold tabular-nums` | 仪表盘核心统计数字 |

### 2.4 间距、圆角、边框与阴影

- **网格基准**：`4px` 微调、`8px` 常规间距；页面外边距统一 `px-6 py-5`（`24px / 20px`），卡片内边距 `p-4` 或 `p-5`（`16px / 20px`），模块间距 `gap-4` / `gap-5`。
- **圆角收敛（禁止 16px+ 大泡泡圆角）**：
  - 按钮、输入框、下拉框、菜单项：`rounded-md`（`6px`）
  - 卡片、表格容器、面板：`rounded-lg`（`8px`）
  - 弹窗（Dialog）、抽屉（Drawer）、Popover：`rounded-xl`（`10px`）
  - 状态标签：`rounded`（`4px`）或 `rounded-full`（仅纯计数/状态点）
- **边框与阴影**：
  - 默认卡片：`border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-[0_1px_2px_rgba(15,23,42,0.04)]`
  - 浮层弹窗：`border border-[var(--border-default)] bg-[var(--bg-surface-elevated)] shadow-lg`
  - **禁止**使用蓝色发光阴影与卡片 Hover 大幅度上浮（`translateY(-4px)` 等轻浮动画）。

### 2.5 全局布局架构（AppShell）

```text
+-----------------------------------------------------------------------------------+
| Sidebar (240px / 收起 60px) | Topbar (h-13 / 52px, sticky top-0)                  |
|-----------------------------| [← 返回] 面包屑：标书生成 / 生成技术方案   [任务][主题][用户] |
| [Logo] 易标投标工具箱        |-----------------------------------------------------|
|-----------------------------| Content Shell (bg-canvas, overflow-y-auto)          |
| [项目切换器 ▼]               |  +-----------------------------------------------+  |
|  PRJ-2026-014 · 进行中      |  | PageHeader: 标题 + 副标题        [次操作] [主操作] |  |
|-----------------------------|  +-----------------------------------------------+  |
| 工作台                       |  | (多步骤工作流时显示水平 Stepper)                |  |
|  • 仪表盘                    |  +-----------------------------------------------+  |
| 标书编制 ▾                   |  |                                               |  |
|  • 生成技术方案 (Active)     |  |              主业务工作区                       |  |
|  • 可行性研究报告            |  |    (表单/文档限宽 max-w-5xl，工作台/表格全宽)    |  |
|  • 已有方案扩写              |  |                                               |  |
|  • 投标计算器                |  |                                               |  |
|  • 响应与偏离表              |  +-----------------------------------------------+  |
|  • 双层PDF转换               |  | (多步骤工作流底部吸底 Sticky Action Bar)        |  |
| 知识与资产 ▸                 |  +-----------------------------------------------+  |
| 标书检查 ▸                   |                                                     |
| 格式管理 ▸                   |                                                     |
| 帮助与支持 ▸                 |                                                     |
| 系统管理（仅 admin） ▸       |                                                     |
|-----------------------------|                                                     |
| [⚙ 系统设置] [开源归属] [◧]  |                                                     |
+-----------------------------------------------------------------------------------+
```

1. **侧边栏（Sidebar）**：
   - 宽度：`240px`（展开）/ `60px`（收起），折叠状态持久化至 `localStorage('yibiao_sidebar_collapsed')`。
   - 顶部品牌区：展示 `logoSrc`（28×28 圆角 6px）+ `systemName`（单行截断），**顶栏不再重复显示 Logo 和系统名**，腾出空间给面包屑与全局操作。
   - 项目上下文切换器（`ProjectSwitcher`）：位于品牌区下方，采用 Radix Popover 弹出（支持关键词快速搜索项目、显示项目编码与状态圆点、底部快捷「新建项目」）；收起侧栏时变为图标触发器。
   - **分组折叠树形菜单**：点击有子项的分组直接展开/收起子项（默认展开当前激活路由所属分组）；收起态 Hover/Click 分组图标通过 Radix Popover 显示二级菜单。**用户一步直达业务页，无需经过 `SecondaryMenuPage` 强制中转。**
   - 底部固定区：系统设置入口 + 开源归属（AGPL-3.0 `OpenSourceNotice` 紧凑按钮）+ 侧栏折叠开关。
2. **顶栏（AppTopbar，高度 `52px`）**：
   - 左侧：**智能返回按钮**（在二级详情/编辑页或有站内历史时可一键返回上一页）+ **动态面包屑**（如 `标书编制 / 生成技术方案 / 目录生成`）。
   - 右侧：
     - **后台 AI 任务状态胶囊**（可选增强，有 running 任务时显示脉冲圆点与任务数，点击跳转对应流程）；
     - **主题切换按钮**（浅色/深色切换，保留无障碍文案与 `useTheme`）；
     - **用户菜单（Radix Popover）**：展示头像首字、姓名、角色徽章、部门，下拉提供「退出登录」（触发 `ConfirmDialog`）。
3. **移除桌面壳残留**：删除 `AppShell.tsx` 中 `isMac` / `.app-shell.is-mac` 顶部 `28px` 拖拽区逻辑（纯 Web 环境无需 `-webkit-app-region: drag`）。

### 2.6 核心基础组件库规范（Primitives）

在 `client/src/shared/ui/primitives/` 下基于 **Radix UI + Tailwind + CVA** 沉淀统一原语，所有新页面与重构页面严禁手写散装按钮、输入框、弹窗样式：

| 组件 | 变体与规范 |
| --- | --- |
| `Button` | `variant`: `primary` / `secondary` / `outline` / `ghost` / `danger`；`size`: `sm (h-8)` / `md (h-9)` / `lg (h-10)` / `icon (h-8 w-8)`；内置 `loading` Spinner 与禁用态 |
| `Input` / `Textarea` / `Select` | 统一高度 `h-9`（表格筛选 `h-8`），`rounded-md`，1px `--border-strong`，聚焦 `ring-2 ring-[var(--focus-ring)] border-[var(--brand)]`，带 `error` 状态与辅助说明 `Field` 包装 |
| `Card` / `Panel` | `CardHeader`（左标题+副标题，右操作槽）、`CardBody`、`CardFooter`；默认 1px 边框 + 微阴影 |
| `Badge` / `StatusTag` | 语义色：`neutral` / `brand` / `success` / `warning` / `danger` / `info`；支持前置 6px 状态圆点或脉冲动画（运行中） |
| `DataTable` | 统一表头（`bg-[var(--bg-surface-subtle)] text-xs font-medium text-[var(--text-secondary)] h-10`）、行高 `44px`、Hover 高亮、空态插槽、骨架屏加载态、分页栏 |
| `Tabs` | 两种变体：`underline`（页面级页签，如设置页）与 `segmented`（紧凑切换，如登录/注册、视图切换） |
| `Dialog` / `ConfirmDialog` / `Drawer` | 基于 `@radix-ui/react-dialog`；统一半透明遮罩 `bg-slate-950/45 backdrop-blur-[1px]`、右上关闭按钮、`ESC` 关闭；**全局禁用 `window.confirm` / `window.alert`**（需替换 `DashboardPage.tsx` 等处的原生调用） |
| `PageHeader` | 统一页面顶区：面包屑下方提供主标题、单行说明、右侧操作按钮区，底部分割线或自然留白 |
| `Stepper` | 供技术方案生成、已有方案扩写、可研报告复用的水平步骤条：支持 `completed` / `current` / `running` / `locked` 状态 |
| `StickyActionBar` | 替代悬浮遮挡正文的 `FloatingToolbar`，固定在工作区底部（`sticky bottom-0 border-t bg-[var(--bg-surface)]/95 backdrop-blur`），左状态提示、右「上一步 / 下一步 / 导出」操作 |
| `EmptyState` / `Skeleton` | 统一空状态（柔和图标 + 标题 + 简短引导 + 可选主操作按钮）与骨架屏，消除空白闪烁 |
| `AlertBanner` | 顶部行内提示条（`info` / `warning` / `danger` / `success`），用于前置条件缺失、模型未配置、废标高危警示 |

### 2.7 重点页面重设计指引

1. **登录与注册页（`LoginPage.tsx`）**：
   - 采用**企业级左右分栏布局**（`lg:grid-cols-12`，小屏降级单栏居中）：
     - 左侧（5 栏）：沉稳深靛蓝/深炭灰企业背景（极简几何网格纹理，克制不花哨），展示系统 Logo + 系统名称 + 核心价值清单（智能解析招标文件、章节级正文生成与配图、废标/查重/暗标合规校验）+ 底部开源归属声明（AGPL-3.0）。
     - 右侧（7 栏）：高对比度洁净表单区，分段 Tabs 切换登录/注册，清晰错误提示条与提交 loading，完整保留首次强制改密（`InitialPasswordChangeDialog`）流程。
2. **仪表盘（`DashboardPage.tsx`）**：
   - 顶部：`PageHeader`（「项目工作台」+「新建项目」主按钮）+ 4 列紧凑 KPI 统计卡（项目总数、进行中、已完成、即将到期资质——等宽数字 + 微型图标）。
   - 主区：12 栏布局，左 8~9 栏为「项目列表 DataTable」（顶部集成搜索框 + 状态筛选分段按钮，行内显示项目编号、项目名称、状态标签、完成进度、更新时间、直达操作，删除改为 `ConfirmDialog`）；右 3~4 栏为「资质到期预警面板（`AssetExpiryWidget`）」，红/琥珀色分级高亮。
3. **技术方案生成 / 已有方案扩写 / 可研报告工作流**：
   - 顶置紧凑水平 `Stepper`（点击可跳已解锁步骤并同步 URL）；
   - 编辑/生成步（如 `OutlineEditPage`、`ContentEditPage`）采用**经典三段式或双栏工作台**（左侧目录树 `280px` 可折叠，右侧编辑/预览主画布，Word 预览区隔离为白底纸张容器）；
   - AI 任务进度与日志收纳在可展开的紧凑进度抽屉/顶部进度条中，不挤压核心编辑视口；底部固定 `StickyActionBar`。
4. **知识库 / 资信库 / 人员资质库 / 模板管理**：
   - 统一为「左侧分类/筛选栏（可选）+ 顶部搜索工具栏 + 表格/卡片切换视图 + 右侧详情/编辑 `Drawer` 或独立编辑路由」。
   - 资质类列表统一增加「剩余有效期」语义标签（已过期红、30 天内黄、有效绿）。
5. **标书检查（查重 / 废标项检查 / 暗标检查）& 响应偏离表**：
   - 顶部任务概览条（风险等级计数：高危/警告/通过 + 一键过滤）；
   - 下方左右分栏审校视图（左：问题清单/条款列表；右：原文定位与修复建议/人工响应编辑）。
6. **设置页 / 用户管理 / 提示词管理**：
   - 设置页改为**左侧垂直二级导航（或顶部 Underline Tabs）+ 右侧分段表单卡片**（基本设置 / 文本模型 / 生图模型 / 文件解析 / 智能体与诊断），Tab 绑定到 URL `/settings/:tab`，并严格遵守 `GLOSSARY.md` 术语（文本并发、生图并发、配图阶段并发）。

---

## 三、路由重构与「返回空白页 / 刷新回首页」根治方案

### 3.1 技术选型与为什么必须使用 Data Router

安装 **`react-router-dom`（v7.x）**，使用 **`createBrowserRouter` + `RouterProvider`**（Data Router 模式）：

- **原生支持 `useBlocker`**：现有 `TechnicalPlanHome` 和 `FeasibilityReportHome` 注册了 `registerLeaveGuard`（存在未保存的目录排序或正在运行的后台 AI 任务时二次确认）。旧版 `<BrowserRouter>` 无法拦截浏览器后退/前进键；只有 Data Router 的 `useBlocker` 能**同时拦截站内点击、浏览器后退键和浏览器前进键**。
- **配合 `beforeunload`**：在有未保存改动或运行中任务时注册 `window.beforeunload`，防止误刷新/关标签丢失草稿。

### 3.2 构建与部署必改配置（防止深层路径刷新 404 白屏）

1. **修改 `client/vite.config.ts`**：
   - 将 `base: './'` **必须改为 `base: '/'`**。
   - 若前端直接连本地后端开发，可补充 `server.proxy['/api']`（保持现有 `VITE_API_BASE` 行为兼容）。
2. **核查静态资源相对路径**：
   - 全局检索 `client/src` 中对 `./docs/`、`./assets/` 等相对路径的引用，统一改为根绝对路径 `/docs/...` 或 Vite `import` 导入，避免深层路由下（如 `/docs/usage/usage-01`）图片或静态文件 404。
3. **核查 Nginx 配置**：
   - `deploy/nginx/yibiao-web.docker.conf` 与 `deploy/nginx/yibiao-web.conf.example` 均已存在 `location / { try_files $uri $uri/ /index.html; }`，直接支持 History API；仅需确保生产反向代理同样配置了该 fallback。

### 3.3 完整 URL 路由表设计

统一覆盖当前全部 43 个 `SectionId` 并将关键内部子状态提升至 URL：

| URL 路径 | 对应组件 / 页面 | 对应旧 `SectionId` | 说明与子状态 URL 化 |
| --- | --- | --- | --- |
| `/login` | `LoginPage` | — | 支持 `?redirect=/...` 登录后回跳（仅允许站内 `/` 开头路径，防 Open Redirect） |
| `/` | `<Navigate to="/dashboard" replace />` | — | 必须 `replace`，防止历史栈残留死循环 |
| `/dashboard` | `DashboardPage` | `dashboard` | 仪表盘与项目工作台 |
| `/projects/:projectId/summary` | `ProjectSummaryPage` | `project-summary` | `:projectId` 自动同步 `ProjectContext` |
| `/bid-generation` | 模块概览或自动跳转 | `bid-generation` | 兼容旧入口，可直接重渲染概览或重定向首项 |
| `/bid-generation/technical-plan/:step?` | `TechnicalPlanHome (technical-plan)` | `technical-plan` | `:step` ∈ `document-analysis \| bid-analysis \| outline-generation \| global-facts \| content-edit`，支持 `?projectId=123` |
| `/bid-generation/existing-plan-expansion/:step?` | `TechnicalPlanHome (existing-plan-expansion)` | `existing-plan-expansion` | 支持步骤 URL 同步与刷新恢复 |
| `/bid-generation/feasibility-report/:step?` | `FeasibilityReportHome` | `feasibility-report` | `:step` ∈ `materials \| sources \| analysis \| outline \| parameters \| content` |
| `/bid-generation/business-bid` | `BusinessBidPage` | `business-bid` | 投标计算器 |
| `/bid-generation/response-deviation` | `ResponseDeviationWorkbenchPage` | `response-deviation-table` | 响应与偏离表工作台 |
| `/bid-generation/dual-layer-pdf` | `DualLayerPdfPage` | `dual-layer-pdf` | 双层 PDF 转换 |
| `/templates/mine` | `MyTemplatesPage` | `my-templates` | 我的模板列表 |
| `/templates/mine/:templateId/edit` | `ExportFormatPage (mode="edit")` | `my-templates` (编辑态) | **彻底取代 `editingTemplateId` 内存态** |
| `/templates/new` | `ExportFormatPage (mode="create")` | `new-template` / `export-format` | 新建模板 |
| `/knowledge/documents` | `KnowledgeBasePage` | `document-knowledge-base` | 方案模板库 |
| `/knowledge/images` | `ImageKnowledgeBasePage` | `image-knowledge-base` | 图片知识库 |
| `/knowledge/credentials` | `CredentialLibraryPage` | `credential-library` | 资信库 |
| `/knowledge/tools` | `AssetLibraryPage (tool)` | `tool-asset-library` | 工具模板库 |
| `/knowledge/company-qualifications` | `AssetLibraryPage (company)` | `company-qualification-library` | 公司资质库 |
| `/knowledge/personnel-qualifications` | `PersonnelLibraryPage` | `personnel-qualification-library` | 人员资质库 |
| `/bid-check/duplicate` | `DuplicateCheckPage` | `duplicate-check` | 标书查重（带项目守卫） |
| `/bid-check/rejection` | `RejectionCheckPage` | `rejection-check` | 废标项检查（带项目守卫） |
| `/bid-check/blind` | `BlindCheckPage` | `blind-check` | 暗标检查 |
| `/docs/:section/:articleId?` | `DocsPage` | `docs-usage` / `docs-config` | `:section` ∈ `usage \| config`，文章 ID 入 URL |
| `/faq` | `FaqPage` | `faq` | 问题 FAQ |
| `/service-center/notices` | `NoticesPage` | `notices` | 公告 |
| `/service-center/changelogs` | `ChangelogsPage` | `changelogs` | 更新日志 |
| `/service-center/featured-resources` | `FeaturedResourcesPage` | `featured-resources` | 精选资源 |
| `/service-center/plugin-guide` | `PluginGuidePage` | `plugin-guide` | 插件说明 |
| `/admin/users` | `UserManagementPage` | `user-management` | 仅 `admin` 可访问 |
| `/admin/prompts` | `PromptManagementPage` | `prompt-management` | 仅 `admin` 可访问 |
| `/settings/:tab?` | `SettingsPage` | `settings` | 设置页签入 URL（如 `/settings/models`） |
| `/developer/:tool` | 开发者工具页 | `developer-*` | 仅 `developerMode === true` 时放行 |
| `*` | `NotFoundPage` | — | 友好 404 页，提供「返回上一页」与「回到仪表盘」 |

### 3.4 关键守卫与防死循环设计

1. **AuthGuard（鉴权路由外壳）**：
   - 未登录访问任意受保护路径（如 `/bid-check/rejection?projectId=5`）→ `<Navigate to={`/login?redirect=${encodeURIComponent(pathname + search)}`} replace />`。
   - `LoginPage` 登录成功后读取 `redirect`，校验以 `/` 开头且非 `//` 后 `navigate(redirect, { replace: true })`；否则跳 `/dashboard`。
   - 已登录访问 `/login` → `<Navigate to="/dashboard" replace />`。
   - 保持 `AuthProvider` 同步从 `localStorage` 恢复 `user` 快照，保证**刷新任何受保护页面均不会闪回登录页**；同时保留 `AppShell` 内的定时 `/me` 刷新，遇到 401/403 时自动清态并带上当前路径跳 `/login`。
2. **PermissionGuard（权限守卫）**：
   - 每个路由在 `handle` 元数据中声明 `sectionId` 与面包屑标题（如 `handle: { sectionId: 'rejection-check', groupLabel: '标书检查', title: '废标项检查' }`）。
   - 若 `!canAccessSection(user?.role, user?.modules, sectionId)`，弹 Toast 提示「无权访问该模块」并 `navigate('/dashboard', { replace: true })`。
3. **业务项目守卫抽离（关键！避免丢失原 `SecondaryMenuPage` 逻辑）**：
   - 原 `SecondaryMenuPage.tsx` 中的 `guardTechnicalPlan()`（检查是否有未完成项目，否则弹窗确认新建）与 `guardProjectScoped()`（进入查重/废标检查前确保已选中活跃项目）必须抽离为全局 Hook `useProjectNavigationGuard()`：
     - 侧边栏点击对应菜单时触发；
     - 用户直接刷新或深链打开 `/bid-generation/technical-plan` 或 `/bid-check/duplicate` 时，由页面外层 `<ProjectScopedGuard>` 在 `ProjectContext.resolved === true` 后自动兜底（有活跃项目则放行；无活跃项目但有项目列表则自动选最近项目；无任何项目则展示引导创建卡片，不白屏报错）。
4. **URL `:projectId` 与 `ProjectContext` 双向对齐**：
   - 打开 `/projects/:projectId/summary` 时，若 `activeProjectId !== Number(projectId)`，自动调用 `switchTo(Number(projectId))`；若 ID 不存在于用户项目列表，Toast 提示并 `replace` 回 `/dashboard`。
   - 在 `ProjectSwitcher` 手动切换项目时，若当前位于 `/projects/:projectId/summary`，同步 `navigate(`/projects/${nextId}/summary`, { replace: true })`。
5. **智能返回（彻底根治“一返回就去空白页”）**：
   - 封装统一工具 `useSafeBack(fallbackPath: string)`：
     ```ts
     export function useSafeBack(fallbackPath = '/dashboard') {
       const navigate = useNavigate();
       return useCallback(() => {
         // React Router 在 history.state 中维护递增索引 idx；idx > 0 说明站内有上一条记录
         const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
         if (idx > 0) {
           navigate(-1);
         } else {
           navigate(fallbackPath, { replace: true });
         }
       }, [navigate, fallbackPath]);
     }
     ```
   - 浏览器原生后退键：因为每次站内菜单切换、步骤切换、详情跳转都执行正常的 `navigate(path)`（push 入栈），用户点击任意页面后按浏览器后退键都会准确回到上一个应用页面，不再直接退到浏览器空白页。
6. **离开拦截（`LeaveGuard` → `useBlocker`）**：
   - 封装 `useLeaveBlocker(when: boolean, message: { title: string; description: string }, onSaveAndLeave?: () => Promise<void>)`：
     - 使用 `react-router-dom` 的 `useBlocker(({ currentLocation, nextLocation }) => when && currentLocation.pathname !== nextLocation.pathname)`；
     - 当 `blocker.state === 'blocked'` 时弹出企业级 `ConfirmDialog`，用户确认后执行 `blocker.proceed()`，取消执行 `blocker.reset()`；
     - 同步监听 `beforeunload` 阻止浏览器刷新/关闭误操作。
7. **向后兼容桥接（降低渐进迁移成本）**：
   - 新建 `client/src/app/routes/sectionRoutes.ts`，提供 `sectionIdToPath(section: SectionId): string` 与 `pathToSectionId(pathname: string): SectionId`。
   - 既有页面如仍接收 `onSectionChange(section)` 回调，外层路由适配组件只需传入 `(s) => navigate(sectionIdToPath(s))`，无需在 P0 阶段一次性改写 30+ 业务页的 Props。

---

## 四、Tailwind CSS v4 接入与 27,904 行旧 CSS 共存方案

### 4.1 依赖安装清单（`client/package.json`）

```bash
# 运行目录：OpenBidKit-Yibiao-Web/client
npm install react-router-dom clsx tailwind-merge class-variance-authority lucide-react
npm install -D tailwindcss @tailwindcss/vite
```

### 4.2 Vite 配置（`client/vite.config.ts`）

```ts
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  base: '/', // 必须由 './' 改为 '/'，防止深层路由刷新时静态资源 404
  plugins: [react(), tailwindcss()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
});
```

### 4.3 CSS Cascade Layers 隔离架构（核心防回归机制）

新建 `client/src/styles/legacy-bundle.css`，将现有 `styles/` 下尚未重构的旧样式聚合其中；改造入口 `client/src/styles.css`：

```css
/* 严格声明级联层顺序：legacy 永远低于 Tailwind 的 components 和 utilities */
@layer theme, base, legacy, components, utilities;

@import "tailwindcss";

/* 将 Tailwind dark: 变体绑定到现有 html[data-theme="soc-dark"] 机制 */
@custom-variant dark (&:where([data-theme="soc-dark"], [data-theme="soc-dark"] *));

/* 语义设计令牌（浅色 + 深色） */
@import "./styles/design-tokens.css";

/* 第三方 Word 编辑器与未迁移旧样式全部归入 legacy 层，防止覆盖 Tailwind utility 类 */
@import "@docx-editor.dev/core/styles/editor.css" layer(legacy);
@import "./styles/legacy-bundle.css" layer(legacy);
```

并在 `client/src/styles/design-tokens.css` 中结合 `@theme inline` 注册 Tailwind 语义类名：

```css
@theme inline {
  --color-canvas: var(--bg-canvas);
  --color-surface: var(--bg-surface);
  --color-surface-subtle: var(--bg-surface-subtle);
  --color-surface-elevated: var(--bg-surface-elevated);
  --color-control: var(--bg-control);
  --color-line: var(--border-default);
  --color-line-strong: var(--border-strong);
  --color-ink: var(--text-primary);
  --color-ink-secondary: var(--text-secondary);
  --color-ink-muted: var(--text-muted);
  --color-brand: var(--brand);
  --color-brand-hover: var(--brand-hover);
  --color-brand-subtle: var(--brand-subtle);
  --color-brand-fg: var(--brand-foreground);
}
```

**关键防坑点**：
1. **旧变量桥接**：在 `design-tokens.css` 中保留 `--yb-primary: var(--brand)`、`--yb-bg: var(--bg-canvas)`、`--yb-surface: var(--bg-surface)`、`--yb-border: var(--border-default)`、`--yb-text: var(--text-primary)` 等映射。**效果：尚未用 Tailwind 重写的旧业务页也会立刻继承新的企业级配色与专业深色底色，不再出现风格撕裂！**
2. **保护 Word 预览与 Markdown 排版**：Tailwind Preflight 会重置 `h1~h6 / ul / ol / table` 的默认样式。在 `shared-markdown.css` 和 `.yb-paper-scope` / `.docx-editor` 区域中明确恢复排版样式（放到 `@layer components`），确保标书预览与使用文档的标题/列表/表格渲染不变形。
3. **工具函数**：新建 `client/src/shared/lib/cn.ts`：
   ```ts
   import { clsx, type ClassValue } from 'clsx';
   import { twMerge } from 'tailwind-merge';
   export function cn(...inputs: ClassValue[]) {
     return twMerge(clsx(inputs));
   }
   ```

---

## 五、兼容性红线与避坑清单（执行 Agent 必读）

1. **AGPL-3.0 开源归属不可删改**：
   - `OpenSourceNotice` 必须在 `LoginPage` 和 `AppShell` 中继续可见，保留原作者 `mark / yibiaoai`、原仓与现仓链接、`LICENSE`/`NOTICE` 入口及 `VITE_SOURCE_REPOSITORY_URL`。
2. **系统名称动态配置与单测断言**：
   - `client/src/app/systemNameFallbacks.test.mjs` 会校验 `LoginPage.tsx`、`AppTopbar.tsx`、`SettingsPage.tsx`、`bridge.ts` 保留默认名 `易标投标工具箱web版`。重构这些文件时必须保留该默认值。
3. **主题测试与存储键**：
   - 保持 `THEME_STORAGE_KEY = 'yibiao_ui_theme'` 与 `ThemeMode = 'light' | 'soc-dark'`。
   - **注意**：`client/src/shared/theme/theme-toggle-label.test.mjs` 当前通过正则静态匹配 `AppTopbar.tsx` 的旧 SVG path 和 `showThemeToggle` 字符串。重构 `AppTopbar` 改用 `lucide-react` 图标后，需同步更新该单测（保持对“浅色/深色标签文本、无障碍 `aria-label`、全页面显示”的行为断言）。
4. **菜单权限与服务端同源**：
   - `menuConfig.ts` 与 `shared/permissions.ts` 中的模块 ID 必须与服务端 `server/src/auth/permissions.ts` 保持一致；重构侧栏后需确保 `menuConfig.test.ts` 全部通过。
5. **领域术语口径（`GLOSSARY.md`）**：
   - 设置页与任务日志 UI 严禁使用“任务并发 / 模型并发 / AI 并发 / 配图并发”，统一使用**文本并发 / 生图并发 / 配图阶段并发**。
6. **严禁破坏既有业务测试**：
   - 所有 12 个 `client/src/**/*.test.*` 测试文件必须在每个阶段结束时运行并保持全绿。

---

## 六、分阶段实施路线图（P0 → P4）与验收标准

建议将实施拆分为 **5 个可独立提测的 Milestone**，严格按顺序推进（不要跳过 P0 直接改样式）：

### 阶段 P0：路由根治与 Tailwind v4 基建（优先落地，零视觉破坏）
- **核心任务**：
  1. 安装 `react-router-dom`、`tailwindcss`、`@tailwindcss/vite`、`clsx`、`tailwind-merge`、`class-variance-authority`、`lucide-react`。
  2. 修改 `client/vite.config.ts`（`base: '/'` + `tailwindcss()`），核查 `public/docs` 等静态路径。
  3. 建立 `@layer` 样式分层（`styles.css` + `legacy-bundle.css` + `design-tokens.css` 语义变量与 `--yb-*` 桥接）。
  4. 新建 `client/src/app/routes/`：`router.tsx`（`createBrowserRouter`）、`sectionRoutes.ts`、`AuthGuard.tsx`、`PermissionGuard.tsx`、`ProjectScopedGuard.tsx`、`useSafeBack.ts`、`useLeaveBlocker.ts`、`NotFoundPage.tsx`。
  5. 改造 `main.tsx` 与 `App.tsx`，替换内存 `useState<SectionId>`；`editingTemplateId` 迁移至 `/templates/mine/:templateId/edit`；`TechnicalPlanHome` / `FeasibilityReportHome` 的 `step` 与 URL 双向同步；接入 `useBlocker` 替代 `leaveGuardRef`。
- **P0 验收标准**：
  - 任意二级/三级页面按 `F5` / `Cmd+R` 刷新，**停留在原页面、原步骤、原项目**，无 404/白屏/跳首页。
  - 从仪表盘 → 知识库 → 模板编辑 → 标书检查连续跳转后，连续点击浏览器「后退/前进」，路径与视图逐级回退，**不再跳空白页**。
  - 浏览器地址栏直接输入受保护 URL（未登录态）→ 跳 `/login?redirect=...` → 登录后自动回跳目标页。
  - 技术方案目录有未保存排序或任务运行中按浏览器后退 → 弹出离开确认拦截框。

### 阶段 P1：基础组件库、新壳层（AppShell/Sidebar/Topbar）与登录页
- **核心任务**：
  1. 在 `client/src/shared/ui/primitives/` 实现全部基础组件（`Button`、`Input/Select/Textarea`、`Card`、`Badge`、`DataTable`、`Tabs`、`Dialog/ConfirmDialog/Drawer`、`PageHeader`、`Stepper`、`StickyActionBar`、`EmptyState`、`Skeleton`、`AlertBanner`）。
  2. 重写 `AppShell.tsx`、`Sidebar.tsx`（240px/60px 折叠分组树形菜单 + 新版 `ProjectSwitcher`）、`AppTopbar.tsx`（52px + 智能返回 + 动态面包屑 + 任务指示 + 主题切换 + 用户菜单）。
  3. 重写 `LoginPage.tsx`（企业级左右分栏布局）与 `InitialPasswordChangeDialog.tsx`。
  4. 升级 `theme-soc-dark` 视觉为专业 Slate Dark（移除点阵、荧光绿、轨道圆弧），退役 `layout-app-shell.css`、`feature-login.css`、`app-shell-dialogs.css`、`shared-dialog.css`。
  5. 同步更新 `theme-toggle-label.test.mjs`。
- **P1 验收标准**：
  - 浅色 / 深色双模式下壳层、导航、登录页、弹窗达到统一企业级视觉；
  - 侧栏分组可一键直达任意子模块，且 `guardTechnicalPlan` / `guardProjectScoped` 守卫逻辑完整生效；
  - `OpenSourceNotice` 与默认系统名校验测试通过。

### 阶段 P2：核心高频工作台重设计
- **核心任务**：
  1. 重设计 `DashboardPage.tsx`（KPI 卡 + 项目 DataTable + 资质预警侧栏 + 替换原生 `window.confirm` 为 `ConfirmDialog`）与 `ProjectSummaryPage.tsx`（绑定 `/projects/:projectId/summary`）。
  2. 重设计 `TechnicalPlanHome.tsx` 及其 6 个步骤页（`DocumentAnalysisPage`、`BidAnalysisPage`、`OutlineEditPage`、`GlobalFactsPage`、`ContentEditPage`、`ExistingPlanExpandPage`），采用统一水平 `Stepper` + 底部 `StickyActionBar` + 纸张隔离 Word 预览区。
  3. 重设计 `FeasibilityReportHome.tsx` 及其 6 个步骤页。
  4. 退役 `feature-dashboard.css`、`feature-technical-plan.css`（6,299 行最大样式债）、`feature-feasibility-report.css`。
- **P2 验收标准**：
  - 完整走通「新建项目 → 上传招标文件 → 招标解析 → 目录生成 → 全局事实 → 正文生成 → Word 预览/导出」全链路，无布局错位、无按钮遮挡、深色模式下 Word 预览仍为白纸黑字。

### 阶段 P3：知识资产、检查工具与模板排版模块重设计
- **核心任务**：
  1. 重设计 `KnowledgeBasePage`、`ImageKnowledgeBasePage`、`CredentialLibraryPage`、`AssetLibraryPage`、`PersonnelLibraryPage`（统一表格/筛选/有效期徽章/右侧编辑 Drawer）。
  2. 重设计 `DuplicateCheckPage`、`RejectionCheckPage`、`BlindCheckPage`、`ResponseDeviationWorkbenchPage`、`BusinessBidPage`（数值全部 `tabular-nums`）。
  3. 重设计 `MyTemplatesPage`、`ExportFormatPage`（保留模板预览纸张隔离区与 `/templates/mine/:templateId/edit` 路由）。
  4. 退役对应 11 个 `feature-*.css` 文件。
- **P3 验收标准**：
  - 表格列宽、长文本截断、弹窗/抽屉表单在 1280px / 1440px / 1920px 视口下无横向溢出；暗色模式所有文字对比度 ≥ 4.5:1。

### 阶段 P4：管理/文档/服务模块迁移与旧 CSS 清零
- **核心任务**：
  1. 重设计 `SettingsPage`（Tab 入 URL `/settings/:tab`）、`UserManagementPage`、`PromptManagementPage`、`DocsPage`（文章入 URL `/docs/:section/:articleId`、Mermaid 跟随新浅/深主题）、`FaqPage`、`NoticesPage` / `ChangelogsPage` / `FeaturedResourcesPage` / `PluginGuidePage`、`DualLayerPdfPage` 及 `developer/*` 页面。
  2. 彻底删除 `legacy-bundle.css`、剩余 `feature-*.css` 与 1,862 行旧 `theme-soc-dark.css`（仅保留必要的 `shared-markdown.css` 排版规则与 `@docx-editor.dev/core/styles/editor.css`）。
- **P4 验收标准**：
  - `npm run typecheck && npm run build` 零错误、无多余未引用 CSS；
  - 全部单元测试通过；
  - Docker / Nginx 环境下实测所有路由深链刷新、返回/前进、权限门禁与双主题切换全部达标。

---

## 七、交付给开发 Agent 的统一验证命令清单

每完成一个阶段（P0–P4），执行 Agent 必须跑完以下检查再交付：

```bash
# 1. 类型检查与生产构建
cd OpenBidKit-Yibiao-Web/client && npm run typecheck && npm run build

# 2. 运行前端单元测试（node:test）
node --test src/app/systemNameFallbacks.test.mjs src/shared/theme/theme.test.mjs src/shared/theme/theme-toggle-label.test.mjs
npx tsx --test src/app/menuConfig.test.ts src/features/response-deviation/utils/navigationIntent.test.ts src/features/technical-plan/components/BusinessTemplateTableSlots.test.ts src/features/technical-plan/components/amountLinkage.test.ts src/features/technical-plan/utils/expansionWorkspace.test.ts src/features/technical-plan/utils/subjectIdentity.test.ts src/shared/ai/imageAttachmentValidation.test.ts src/shared/auth/initialPasswordRules.test.ts src/shared/remote-content-unread.test.ts

# 3. 人工/Playwright 关键链路验证
# - 刷新任意深层路由（如 /bid-generation/technical-plan/outline-generation、/templates/mine/:id/edit）
# - 连续跳转 3+ 页面后多次点击浏览器后退与前进
# - 未登录访问深层路由 → 登录后自动回跳
# - 切换浅色 / 深色模式检查主流程与 Word 预览纸张隔离
```
