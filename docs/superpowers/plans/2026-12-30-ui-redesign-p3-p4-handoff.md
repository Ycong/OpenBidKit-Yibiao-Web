# 企业级 UI 重设计 P3/P4 交接文档（2026-12-30）

> **状态：已闭环（2026-12-30）**。P3-A、P3-B、P4-A、P4-B 及后续 U2–U4 全部完成；最终客户端 `typecheck` 零错误、`build` 通过、11 个测试文件 39 项测试全绿；旧业务 CSS 已全部退役，深色主题完成语义令牌化。下方内容作为历史交接记录保留。

| 阶段 | 提交 | 关键产出 |
| --- | --- | --- |
| P3-A | `099680f` | 知识/资产库 5 个页面与配套编辑器/预览/详情组件迁移原语；4 处 `window.confirm` 替换；退役 4 个 `feature-*.css`；新增 `enterprise-p3-compat.css` |
| P3-B | `76ad3d2` | 检查工作台、模板页、提示词/用户管理等页面原语化；`window.confirm` 清零；退役 6 个 `feature-*.css`；新增 `enterprise-p3-workbench-compat.css` |
| P4-A | `1530ff8` | `SettingsPage` Tab 入 URL `/settings/:tab`；`DocsPage` 文章 ID 入 URL `/docs/:section/:articleId?`；管理/服务/developer 页迁移；`SecondaryMenuPage` 自动跳转首个可进入子项；禁用术语修正为「文本并发上限」 |
| P4-B1 | `ddb88fd` | 清理 10 个既有 TypeScript 基准错误，`npm run typecheck` 归零 |
| P4-B2 | `676c593` / `e3dcadf` | `InitialPasswordChangeDialog`、通用确认框、`DetailHelpLink` 与 22 处旧弹窗遮罩迁移原语；删除全部 `feature-*.css`、`shared-dialog.css`、`shared-components.css`、`shared-toast.css`、`theme-soc-dark.css`；引用规则按属性语义映射为设计令牌并集中到 `enterprise-p4-compat.css`（`legacy-bundle.css` 仅保留 `tokens.css` + `shared-markdown.css`） |
| U2 | `067f4ad` | 设置页、技术方案 6 步/弹窗/共享组件、可研 6 步完成原语化；p4 compat 从 13,041 降到 4,686 行 |
| U3 | `1b93b70` | 标书检查、响应偏离工作台、投标计算器、导出格式与 Paper 预览迁移；删除 `enterprise-p3-workbench-compat.css`；p4 compat 降到 4,343 行 |
| U4 + Web 修复 | `1a6f58b` / `19ef111` / `3c4faa4` | 知识库/资信库、共享弹窗、双层 PDF、用户/提示词、开发者页面完成原语化；移除使用文档/FAQ/服务与资源；修复设置与项目导航等第 1–8 项；删除 `enterprise-p3-compat.css`、`enterprise-p4-compat.css`、`legacy-bundle.css`，`styles/` 仅剩 `design-tokens.css` 与 `shared-markdown.css` |

**闭环验证**：`npm run typecheck`（0 错误）、`npm run build` 通过、11 个前端测试文件 39 项单测全绿、server `tsc` 通过；静态门禁确认无 compat 导入/类引用、`window.confirm` 与 `FloatingToolbar` 无实际调用、`styles/` 仅剩两个允许文件；Playwright 浅/深双主题抽查知识库、资信库、设置、双层 PDF、用户/提示词管理、开发者页、技术方案页、404 与弹窗开关交互均正常。

---

> **用途（历史）**：供接手的开发 Agent 直接继续未完成工作。P0–P2 已完成并推送，本文件记录全部剩余事项、约束红线与验证方法。
> **分支**：`ui-redesign-p0`（已推送 `origin/ui-redesign-p0`，基于 `main@f532f1a`）。PR 入口：https://github.com/Ycong/OpenBidKit-Yibiao-Web/pull/new/ui-redesign-p0
> **规格文档**：`docs/superpowers/specs/2026-12-30-enterprise-ui-redesign-and-routing-spec.md`（原方案，优先阅读）
> **工作目录**：`OpenBidKit-Yibiao-Web/.worktrees/ui-redesign-p0`

---

## 一、已完成（P0 → P2）

| 阶段 | 提交 | 关键产出 |
| --- | --- | --- |
| P0 | `3791a45` | react-router-dom v7 Data Router；`vite.config.ts` `base: '/'`；CSS Cascade Layers（`@layer theme, base, legacy, components, utilities`）与 `design-tokens.css`/`legacy-bundle.css`；`app/routes/`（`router.tsx`、`sectionRoutes.ts`、`AuthGuard`、`PermissionGuard`、`ProjectScopedGuard`、`ProjectUrlSync`、`useSafeBack`、`useLeaveBlocker`、`NotFoundPage`）；工作流步骤、模板编辑态、项目 ID URL 化 |
| P1 | `5beee27` | `shared/ui/primitives/` 13 类原语（Button/Field/Card/Badge/DataTable/Tabs/Dialog/PageHeader/Stepper/StickyActionBar/Feedback/WorkflowActionBar）；重写 `AppShell`/`Sidebar`/`AppTopbar`（240/60px 树形导航、52px 顶栏、智能返回、动态面包屑、用户菜单）；`useProjectNavigationGuard` 抽离；登录页左右分栏；深色 `theme-soc-dark.css` 色值全量升级为 Slate Dark |
| P2 | `9ddac8a` | `DashboardPage`（KPI + DataTable + 资质预警）、`ProjectSummaryPage`、`AssetExpiryWidget` 重设计；删除确认改 `ConfirmDialog`；`CreateProjectModal`/`BlockCreateProjectDialog` 改用原语；双工作流接入统一 `Stepper` 与底部 `WorkflowActionBar`（移除悬浮拖拽 `FloatingToolbar`）；`TemplatePreview` 纸张加 `.yb-paper-scope`；退役 `feature-dashboard.css` |

**已验证**：`npm run build` 通过；12 个前端单测文件 46 用例全绿；`npm run typecheck` 无 P0–P2 新增错误（仅剩 10 个既有基准错误，见第三节）；Playwright 实测深链刷新、三级后退/前进、登录 redirect 回跳、240/52px 布局、60px 折叠持久化、Slate Dark 切换、仪表盘与双工作流渲染。

---

## 二、未完成事项

### P3（必做）：知识资产、检查工具与模板模块重设计

规格见原文档 2.7.4 / 2.7.5 / 2.7.6 与第六节 P3。

1. **知识库与资产库**（统一「筛选/搜索工具栏 + 表格或卡片视图 + 右侧编辑 Drawer」；资质类增加「剩余有效期」语义标签）
   - `client/src/features/knowledge-base/pages/KnowledgeBasePage.tsx`
   - `client/src/features/knowledge-base/pages/ImageKnowledgeBasePage.tsx`
   - `client/src/features/credential-library/pages/CredentialLibraryPage.tsx`
   - `client/src/features/asset-library/pages/AssetLibraryPage.tsx`
   - `client/src/features/personnel/pages/PersonnelLibraryPage.tsx`
2. **标书检查与工作台**（顶部风险概览条 + 左右分栏审校视图；数值统一 `tabular-nums`）
   - `client/src/features/duplicate-check/pages/DuplicateCheckPage.tsx`
   - `client/src/features/rejection-check/pages/RejectionCheckPage.tsx`
   - `client/src/features/blind-check/pages/BlindCheckPage.tsx`
   - `client/src/features/response-deviation/pages/ResponseDeviationWorkbenchPage.tsx`
   - `client/src/features/business-bid/pages/BusinessBidPage.tsx`
3. **模板管理**（保留 `/templates/mine/:templateId/edit` 路由与纸张隔离区）
   - `client/src/features/export-format/pages/MyTemplatesPage.tsx`
   - `client/src/features/export-format/pages/ExportFormatPage.tsx`
4. **替换原生 `window.confirm`（当前 12 处，全部改用 `ConfirmDialog`）**
   - `features/credential-library/components/CredentialEmployeeDialog.tsx:215`
   - `features/technical-plan/pages/TechnicalPlanHome.tsx:1031`
   - `features/blind-check/pages/BlindCheckPage.tsx:921`
   - `features/knowledge-base/pages/KnowledgeBasePage.tsx:703,725`
   - `features/knowledge-base/pages/ImageKnowledgeBasePage.tsx:213,318`
   - `features/user-management/pages/UserManagementPage.tsx:75`
   - `features/prompt-management/components/PromptEditDialog.tsx:96,110`
   - `features/prompt-management/pages/PromptManagementPage.tsx:94,106`
5. **退役对应旧 CSS**（从 `client/src/styles/legacy-bundle.css` 移除 import 后删除文件）
   - 已退役：`feature-dashboard.css`、`layout-app-shell.css`、`app-shell-dialogs.css`
   - P3 目标：`feature-knowledge-base.css`、`feature-asset-library.css`、`feature-personnel.css`、`feature-credential-library.css`、`feature-duplicate-check.css`、`feature-rejection-check.css`、`feature-blind-check.css`、`feature-response-deviation.css`、`feature-business-bid.css`、`feature-export-format.css`（共 10 个；若 `feature-export-format.css` 与 `shared-dialog.css` 仍有跨页依赖，见第四节偏差）

### P4（必做）：管理/文档/服务模块与旧 CSS 清零

1. **设置页**：`SettingsPage.tsx` 的 `activeTab` 绑定 URL `/settings/:tab`（路由与 `useParams().tab` 已就绪，当前页面未消费）；严格遵守 `GLOSSARY.md` 术语（文本并发 / 生图并发 / 配图阶段并发，禁止「任务并发/模型并发/AI 并发/配图并发」）
2. **文档页**：`DocsPage.tsx` 当前文章 ID 入 URL `/docs/:section/:articleId?`（路由已支持，页面仍用本地 `selectedId` state）
3. **管理/服务模块**：`UserManagementPage`、`PromptManagementPage`、`FaqPage`、`NoticesPage` / `ChangelogsPage` / `FeaturedResourcesPage` / `PluginGuidePage`、`DualLayerPdfPage`、`developer/*` 页面迁移到原语
4. **旧 CSS 清零**：删除 `legacy-bundle.css` 中剩余 `feature-*.css` 与 `theme-soc-dark.css` 覆盖层（保留 `shared-markdown.css` 排版规则与 `@docx-editor.dev/core/styles/editor.css`）；迁移 `shared-dialog.css`（49 处存量弹窗依赖，需随页面逐批替换 `DialogContent`）与 `feature-login.css`（`InitialPasswordChangeDialog` 仍依赖，需先将其改用原语）
5. **旧路由兼容清理**：`SecondaryMenuPage` 目前仍渲染分组路径（`/bid-generation`、`/knowledge-base`、`/bid-check`、`/template-settings`、`/service-center`、`/docs`）；P3/P4 页面完成后可按原文档 3.3 改为自动跳转首项或概览页
6. **验收**：`npm run typecheck && npm run build` 零错误（需同时清理 10 个基准 TS 错误或说明范围）、12 项单测全绿、Nginx fallback 下全路由深链刷新 / 前进后退 / 权限 / 双主题达标

### 其他遗留（非阻断，可按需处理）

- `TechnicalPlanHome.tsx:1031` 的 `window.confirm('会清空整个技术方案编写进度...')` 建议在 P3 顺手替换（清单已列）。
- 10 个既有 TypeScript 基准错误（P0–P2 未处理，超出范围）：
  - `features/prompt-management/pages/PromptManagementPage.tsx(108,37)` mutateAsync 缺参数
  - `features/response-deviation/pages/ResponseDeviationWorkbenchPage.tsx(294,60)` `Array.prototype.at` 需 ES2022 lib
  - `features/settings/pages/SettingsPage.tsx(720,38)` `bridge.savePlatform` 类型缺失
  - `features/technical-plan/pages/OutlineEditPage.tsx(16,3 / 1827 / 1837 / 1847 / 1860)` 与 `features/technical-plan/types.ts(1,63)` 缺少 `OutlineWordControlOptions` 导出
  - `shared/api/bridge.ts(448,7)` `startMatching` 返回类型不匹配

---

## 三、红线与约束（务必遵守）

1. **AGPL-3.0 归属不可删改（原红线；2026-12-30 经用户明确要求变更）**：原要求 `OpenSourceNotice` 必须在 `LoginPage` 与 `AppShell` 可见；用户已明确要求从界面彻底移除，故 `OpenSourceNotice.tsx`、`shared/legal.ts` 及三处展示已删除，仓库根目录 `LICENSE` / `NOTICE` / `ATTRIBUTION.md` 等法律文件保留。后续不要误当作遗漏恢复。
2. **系统名默认值**：`LoginPage.tsx`、`AppTopbar.tsx`、`SettingsPage.tsx`、`shared/api/bridge.ts` 必须保留 `'易标投标工具箱web版'`（`src/app/systemNameFallbacks.test.mjs` 断言）。
3. **主题存储键**：`THEME_STORAGE_KEY = 'yibiao_ui_theme'`、`ThemeMode = 'light' | 'soc-dark'` 不可变；`theme-toggle-label.test.mjs` 已改为断言 `Moon`/`Sun` 图标与 `aria-label`/`title` 文案，改 `AppTopbar` 时保持这些行为。
4. **菜单权限同源**：`app/menuConfig.ts` 与 `shared/permissions.ts` 的模块 ID 必须与服务端 `server/src/auth/permissions.ts` 一致；`menuConfig.test.ts` 必须通过。
5. **领域术语**：设置页与任务日志禁用「任务并发 / 模型并发 / AI 并发 / 配图并发」，统一「文本并发 / 生图并发 / 配图阶段并发」。
6. **纸张隔离**：Word/模板预览、Markdown 正文区使用 `.yb-paper-scope`，无论浅色/深色均为白纸黑字（`--paper-bg: #ffffff` / `--paper-text: #111827`）。
7. **验证命令（每阶段结束必须执行）**
   ```bash
   cd OpenBidKit-Yibiao-Web/.worktrees/ui-redesign-p0/client
   npm run typecheck && npm run build
   node --test src/app/systemNameFallbacks.test.mjs src/shared/theme/theme.test.mjs src/shared/theme/theme-toggle-label.test.mjs
   npx tsx --test src/app/menuConfig.test.ts src/features/response-deviation/utils/navigationIntent.test.ts src/features/technical-plan/components/BusinessTemplateTableSlots.test.ts src/features/technical-plan/components/amountLinkage.test.ts src/features/technical-plan/utils/expansionWorkspace.test.ts src/features/technical-plan/utils/subjectIdentity.test.ts src/shared/ai/imageAttachmentValidation.test.ts src/shared/auth/initialPasswordRules.test.ts src/shared/remote-content-unread.test.ts
   ```

---

## 四、已确认的偏差与待议（接手时知晓，不要误回退）

1. **P1 未退役 `shared-dialog.css` 与 `feature-login.css`**：前者有 49 处存量业务弹窗依赖（`.content-regenerate-modal` / `.confirm-dialog` 等），后者承载 `InitialPasswordChangeDialog` 的 `.initial-password-*` 样式；需随弹窗/改密弹窗迁移到原语后再删。
2. **P2 未退役 `feature-technical-plan.css`（6,299 行）与 `feature-feasibility-report.css`**：12 个业务步骤页内部仍在使用其类名，必须随步骤页重构逐批替换后再删。
3. **深色主题采用映射而非重写**：`theme-soc-dark.css` 保留原有业务页深色覆盖规则，仅将色值映射为 Slate Dark（`#0b0f17` 画布、`#3b82f6` 品牌蓝等），并删除点阵/轨道圆弧装饰；后续仍需随业务页迁移逐步瘦身。
4. **`SecondaryMenuPage` 仍在**：分组路由（如 `/bid-generation`）渲染该中转页，但 P1 起侧栏已改为树形直接进子项；清退时机见 P4 第 5 条。
5. **工作流工具栏保留了 `FloatingToolbar` 的按钮数据结构**：`WorkflowActionBar` 消费 `FloatingToolbarGroup[]`，页面仍传 `toolbarGroups`；P3/P4 若替换按钮风格可继续复用或迁移到原语 `Button` 数组。
6. **样式层约束**：新组件一律用语义 token 类（`bg-surface`、`text-ink`、`border-line`、`bg-brand`、`text-ink-secondary` 等）和 `shared/lib/cn.ts`；不要在新组件写死 `#2174fd`、`#070a09` 等原始色值。

---

## 五、接手步骤建议

1. `cd OpenBidKit-Yibiao-Web/.worktrees/ui-redesign-p0 && git pull`（或新建 worktree 基于该分支继续）
2. 先跑一次第三节目录的验证命令确认基线（期望 build 通过、单测 46 全绿、typecheck 仅剩 10 个基准错误）
3. 按 P3 → P4 分批提交；每批只替换对应页面样式与交互，保留既有业务接口与测试断言；每批同步从 `legacy-bundle.css` 移除已无引用的 CSS import
4. 每批完成后补跑验证命令，并用 `npm run preview -- --host 127.0.0.1 --port 4175` + 浏览器检查深浅双主题（后端不可用时可拦截 `/api/**` 注入 mock 数据）
5. 全部完成后更新本交接文档的状态，或删除本文件并在 PR 说明中闭环
