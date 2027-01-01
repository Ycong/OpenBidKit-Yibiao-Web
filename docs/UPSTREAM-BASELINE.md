# OpenBidKit_Yibiao 上游基线与增量核对

> 记录时间：2026-12-31（2027-01-01 合并状态校正）
> 桌面参考仓库：`/Users/zhouqiao/Desktop/yibiao/OpenBidKit_Yibiao`（`origin` 指向 `github.com/Ycong/OpenBidKit_Yibiao.git`，原项目为 `FB208/OpenBidKit_Yibiao`）
> 当前上游基线：`90f842c7`（2026-12-31 14:21:12 +0800）
> 本次核对起点：`4ddb5895`（2026-12-29 12:39）
> 2027-01-01 再次核对：`git fetch origin --prune` 后 `origin/main` 仍为 `90f842c7`，没有超出基线的新提交。

本文件记录桌面仓库到 `90f842c7` 为止的增量核对结果，供下一次 `git fetch` 后对照。**基线更新只表示已核对并登记，不代表所有提交都已移植。**

本次核对期间上游先到 `b65e893a`（`4ddb5895..b65e893a`，7 个提交），在准备记录时再次 `git fetch` 发现又新增 6 个提交，已补核并更新到 `90f842c7`。两批合计 13 个提交。

> 移植状态（2027-01-01 校正）：`13f981c6`（JSON 部分）、`da68838e`、`11d5f9c4` 与 `90f842c7` 的 `openxmlhelper` 重编已在独立 worktree 分支 `port/upstream-90f842c7` 完成并验证（Task 1–6 提交 `2a401d3`、`72318e1`、`c5b2feb`、`f1327e5`、`0f60c95`、`e93b57b`；Task 7 重编二进制未提交）。该分支已由 `fa03de6` 合入 main 并推送，当前运行时基线为 `a7277c8`（2027-01-01 移植修复与 UI 整合已部署到测试机，见 `docs/HANDOFF-2026-12-29.md` §8）；原分支与 worktree 已清理。最终受影响测试 31 个文件/205 项全过；server `tsc --noEmit` 16 行错误全部位于历史 `technical-plan/store.ts`，本次修改文件 0 新增错误。

## 1. 本次核对范围

`4ddb5895..90f842c7` 共 13 个新提交：

| 提交 | 日期 | 提交说明 | Web 处理建议 |
| --- | --- | --- | --- |
| `5571888a` | 2026-12-29 | 解除 agent 并发限制，优化专项指南执行顺序 | **不移植**：Web v2 当前串行执行，没有 `maxConcurrentAgents`；旧 runner 也没有 3 并发上限，且分类任务无桌面那套事实依赖链 |
| `13f981c6` | 2026-12-30 | 优化正文阶段生成速度与 token 消耗，补齐 JSON 输出校验并修复商务清单扩行回填 | **JSON 部分已完成（P1，提交 `2a401d3`、`72318e1`、`c5b2feb`、`f1327e5`）**：只移植 JSON 修复结构提示和几类原始 JSON 校验；Agent 工具链及商务清单扩行保持 Web 现有字段级/规则表架构 |
| `da68838e` | 2026-12-30 | 修改默认配图类型，提高 SVG 生成速度 | **已完成（P1，提交 `0f60c95`）**：SVG 配图对照表、infographic 提示词/模板、模板间距覆写、暗标灰阶 |
| `11d5f9c4` | 2026-12-30 | SVG 白边裁剪 | **已完成（P2，提交 `e93b57b`）**：Web `infographic.ts` 按 bbox 裁边并自适应 PNG 尺寸；Web 导出已统一 `data-yb-fit="contain"` |
| `031e834a` | 2026-12-30 | 修复看板样式 | **不适用**：Web 仓库没有 `analytics/dashboard` 入口 |
| `2b4f6f20` | 2026-12-30 | 广告切换 | **不移植**：Web 没有 `SidebarAdCard`/侧边栏广告位 |
| `b65e893a` | 2026-12-30 | 统一选中“统一标题”后的标题样式 | **已完成（P1，随 `openxmlhelper` 重编；未部署）**：按最新源码重编 `openxmlhelper`（含本提交 C# 改动）；桌面前端范围/开关改动不适用 |
| `d428d55d` | 2026-12-31 | 修复部分正文应该换行但被 openxml 误合并的问题 | **已完成（P1，随 `openxmlhelper` 重编；未部署）**：随 `openxmlhelper` 重编获得 C# 修复；Web Markdown→受限 HTML 链路无需 JS 改动 |
| `070fb23f` | 2026-12-31 | 修复统计漏洞 | **不适用**：只改桌面 `analytics/` Worker/回填脚本，Web 没有分析统计系统 |
| `18b5ff2a` | 2026-12-31 | 表格样式兼容 mac wps | **已完成（P1，随 `openxmlhelper` 重编；未部署）**：随 `openxmlhelper` 重编获得 C# 修复；Web 侧不改表格 HTML/JS |
| `8030d638` | 2026-12-31 | 清理项目 | **不适用**：仅桌面仓库清理（AGENTS/README/过期计划与截图整理） |
| `e73ab8ab` | 2026-12-31 | 清理过期文档 | **不适用**：清理过期文档与注释；`systemExportTemplates.cjs`、`pageMetrics.ts`、`WordStructure.cs`、`WordStructureCheck.csproj` 的改动均为注释 |
| `90f842c7` | 2026-12-31 | Update AGENTS.md | **不适用**：只更新桌面仓库开发文档 |

## 2. 移植项状态

### P1-1：正文 JSON 修复结构提示与原始结果校验（`13f981c6`）

**状态：已完成（提交 `2a401d3`、`72318e1`、`c5b2feb`、`f1327e5`）。** `service.ts` 增加目标 JSON 结构提示并注入修复请求与 `repairMessagesBuilder`；招标解析、分段合并、多标段提取与暗标预设提取均增加原始对象严格校验；保留 `normalizeJsonPayload` 先 normalizer 后 validator 的兼容顺序。测试覆盖修复结构提取/显式 `schemaHint`、DB 覆盖任务回退内置 schema、自定义 JSON 任务不强制 validator、标段提取与合并 validator、暗标预设 validator 与未知字段放行。

移植前 Web 行为（已由上面的提交修正）：

- `server/src/ai/service.ts` 的 `buildJsonRepairMessages` 未携带目标 JSON 结构说明；`normalizeJsonPayload` 是先 `normalizer` 再 `validator`。
- `server/src/tasks/utils/bidAnalysis.ts` 的招标解析仍直接调用 `chat`，没有结构化键校验；`server/src/tasks/utils/segmentedAiResultMerger.ts` 的分段合并调用也未走带结构校验的 JSON 收集路径。
- `server/src/tasks/runners/bid-section-extraction.ts` 每段 `collectJson` 后直接 `normalizeSectionsResponse`；`server/src/tasks/utils/bidSectionHelpers.ts` 在顶层键或行号无效时会静默规范成 `sections: []`，直到合并后才报“少于两个标段”。
- `server/src/blind-check/presetExtractionService.ts` 的 `requestJson` 没有结构校验；`server/src/blind-check/presetExtraction.ts` 的 `normalizeExtraction` 会静默丢弃未知字段、空对象、非数字值。

移植动作：

1. 在 `server/src/ai/service.ts` 增加从请求消息提取目标 JSON 结构提示的逻辑，并将其注入普通修复请求及 `repairMessagesBuilder`；`parseOrRepairJsonResponseWithConfig`、`collectJsonResponseWithConfig` 均应传递提示。
2. 为招标解析、分段合并、标段提取（每段与合并结果）、暗标格式预设提取增加**对原始对象的严格校验**：键集合、非空字符串、整数范围、`evidence` 数组、已知字段路径等。
3. **不要全局改成“先校验后 normalize”**：Web 的 `normalizeContentPlan` 等 normalizer 当前承担别名/包裹层兼容和默认值补齐，直接改顺序会拒绝现有可接受输出并影响诊断标记。只为新增场景校验原始对象（可在调用侧校验或给 JSON 收集加可选 `rawValidator`），再交给现有 normalizer；新增测试覆盖“原始 JSON 缺键/错键被拦截”和“既有可接受输出仍通过”。

### P1-2：SVG 配图路由、提示词、模板覆写与暗标灰阶（`da68838e`）

**状态：已完成（提交 `0f60c95`）。** 8 类流程/时序等配图改为 `svg:infographic`，雷达图/桑基图/韦恩图移入 HTML 表并更新提示词与 DSL 示例；`infographic.ts` 增加模板间距覆写与灰阶 themeConfig；暗标标记从两个正文 runner 贯通到 `stage.ts` / `svgFigure.ts` / `aiFigure.ts` / `infographic.ts`，注入两个暗标提示附录。真实 Chromium 抽样确认 `monochrome:true` 输出非灰阶像素为 0、非白像素仍存在，明标对照存在彩色像素。

保留 Web 特有行为：`server/src/illustration/plan.ts` 的 `htmlImageTypes` 覆盖逻辑与 `client/src/features/technical-plan/pages/ContentEditPage.tsx` 的 `DEFAULT_HTML_IMAGE_TYPES` 未修改；用户显式配置的 HTML 类型列表仍可把雷达图/桑基图/韦恩图限定为 HTML 或降级为 SVG（默认列表未包含这三类时会按现有逻辑降级）。

移植前 Web 状态（已由上面的提交修正），涉及文件均在 `server/src/illustration/`：

- `sources.ts`：`SVG_IMAGE_TYPE_TABLE` 仍把流程图/拓扑图/实体关系图/逻辑关系图/时序图/状态图/进度网络图/泳道图指向 `svg:diagram`，雷达图/桑基图/韦恩图也在 SVG 表；应改为前 8 类 `svg:infographic`，雷达/桑基/韦恩改列 HTML 表（补 `HTML_IMAGE_TYPE_TABLE` 对应项）并删除旧“选型边界”段。
- `sources.ts` 的 `buildImageSourceSystemPrompt('infographic')`：补入 relation-dagre-flow-lr/tb-badge-card、relation-dagre-flow-lr/tb-compact-card、sequence-interaction-default-badge-card/rounded-rect-node、sequence-snake-steps-compact-card 等模板及对应 DSL 范例；禁止提示词写 `theme`/`palette`/颜色值。`buildHtmlSourceSystemPrompt` 补雷达/桑基/韦恩说明。
- `infographic.ts`：补桌面模板覆写（relation-dagre-flow-lr `ranksep=130`、tb `ranksep=84`、`nodesep=56`；sequence-interaction 节点宽度至少 196，胶囊 220×54）。提示词路由切换与模板覆写应同时上线，避免新流程图落回旧 `svg:diagram` 或出现新模板文字拥挤。
- **暗标灰阶**：Web 当前没有 `monochrome` 配图链路，`infographic.ts` 固定蓝青 themeConfig。需从正文生成/配图阶段传入 `darkBidMode === 'dark'`（`server/src/tasks/runners/content-generation.ts`、`server/src/tasks/framework/v2Runner.ts`、`server/src/illustration/stage.ts`、`sources.ts`、`svgFigure.ts`、`infographic.ts`），设置灰阶 themeConfig 与暗标提示附录。
- 该提交的桌面 `agentTaskExecutor` / `bidDocumentAdjustmentTask` 接线本身不移植，改按 Web 的正文生成阶段接线。

### P1-3：按 `90f842c7` 重编 `openxmlhelper`（`b65e893a`、`d428d55d`、`18b5ff2a`）

**状态：已完成（二进制已重编并验证，未部署）。** 源码从只读上游 `90f842c7` 通过 `git archive` 导出到测试机 `/opt/yibiao-headless/openxmlhelper-90f842c7`，用 `.NET 10.0.100` 以 `Release/linux-x64/self-contained/PublishSingleFile/PublishReadyToRun/不裁剪/非 AOT` 发布到 `/opt/yibiao-headless/openxmlhelper-90f842c7-publish/openxmlhelper`：119,096,305 字节，SHA-256 `5bbd68c8c9358b05db818ff3171609c9f390434074db50efc83b76af2bcf3131`。二进制已复制到 worktree 忽略路径 `server/vendor/openxml-tools/linux-x64/openxmlhelper`（同 SHA-256），未进入 git。测试机 `ping` 返回 `ok:true`；受限 HTML 整本导出夹具生成 DOCX，验证 `Heading1`/`Heading2`、顶层 `<br>` 拆成独立段落、`doNotExpandShiftReturn`、兼容模式 15、满宽表 `pct 5000`、3 个 `<w:gridCol>` 与 8/8 单元格 `<w:tcW type="dxa">`（跨列单元格宽为双倍）均符合预期。未复制到 `/opt/yibiao-web`，未重建或重启容器。

- 移植前 Web 使用的 `openxmlhelper` 二进制由桌面 `4ddb5895` 编译（见 `docs/PORTING-BACKLOG.md` §4）；下列三个提交的 C# 改动当时都尚未进入该二进制。
- `b65e893a`：`RestrictedHtmlDocumentRenderer.cs` 增加统一标题样式 `ApplyUnifiedHeading`（切换 Heading1~6、清理原件段落缩进/制表位/字符修饰、保留有效自动编号与分节、按章节页框同步底纹与边线），并调整骨架样式初始化与分节格式；`BusinessTemplateMerger.cs` 的 `PrependNumber` 仅在自动编号 `numId != 0` 时跳过加号，修复 `numId=0` 时漏加编号。Web 的 `server/src/export/openxmlExport.ts` 已对所有相关 section 写 `data-yb-export-template="true"`，且没有桌面 `exportTemplateScope`/`ai-only`/`unifyHeadingNumbering` 设置；桌面相关 JS/UI 删除**不需移植**。
- `d428d55d`：`RestrictedHtmlDocumentRenderer.cs` 将正文顶层普通 `<p>` 内的 `<br>` 拆分为多个独立 `<p>`（表格单元格/列表项/配图内保留），保留跨行行内标签闭合，并在 `settings.xml` 增加 `doNotExpandShiftReturn`。桌面 `restrictedHtmlBuilderTool.cjs` 同步把结构化多行段落拆成独立块，**Web 不使用该工具**；Web 的 Markdown→受限 HTML 链路为 `server/src/export/openxmlExport.ts` + `server/src/export/markdown.ts`（markdown-it `breaks:false`），硬换行或原始 HTML 产生的 `<br>` 交由新版 C# 处理即可，不需要改 Web 的 HTML 生成逻辑。
- `18b5ff2a`：`RestrictedHtmlDocumentRenderer.cs` 为满宽顶层表和章节页框表写入显式 `<w:tblGrid>/<w:gridCol>` twips 列宽，并为所有单元格（含 `gridSpan` 跨列、`vMerge` 续格、章节页框通栏正文行）写入按所跨网格列求和的 `<w:tcW w:type="dxa">`，兼容 macOS WPS 等依赖显式列网格的渲染器；表宽仍为 `pct 5000`。列宽由 C# 按当前分节栏宽计算，**Web 侧无需改动表格 HTML/JS**。
- 不重编的后果：Web 商务/外部章节标题只做旧的局部段距对齐、商务章 `numId=0` 漏加编号；正文顶层软换行仍可能被合并、短行被两端对齐拉宽；macOS WPS 中满宽表格列宽可能异常。
- 重编请取 `90f842c7` 源码，并按 Web 现有固定统一标题行为验证导出的标题样式、编号、章节页框、表格列宽、正文软换行和既有导出回归。

### P2-1：SVG 白边裁剪与 PNG 尺寸自适应（`11d5f9c4`）

**状态：已完成（提交 `e93b57b`）。** `infographic.ts` 改为 `padding:0`、测量 `getBBox()` 后按 `pad=32`/最大宽高/`scale<=1.6` 重设 `viewBox` 与尺寸，Node 侧按返回尺寸调整 viewport 与截图 clip；`maxHeight` 常量固定为 1800。真实渲染实测小内容 `list-grid-badge-card` 输出 384×248，较小内容 `timeline-2` 输出 442×466，4 节点 `sequence-circular-simple` 输出 1240×942（在上限内自适应，不再固定旧 1240×827）；暗标渲染同为纯灰阶。

- 移植前 Web `server/src/illustration/infographic.ts` 版本：`padding: 28`、固定 `preserveAspectRatio="xMidYMid meet"`、按固定画框尺寸截图，没有按图形 bbox 裁边。
- 移植 `padding: 0`、移除 `btns-group`/`background` 后以 `svgEl.getBBox()` 计算边界，按桌面 `pad=32`、最大宽高与 `scale<=1.6` 重设 `viewBox`/`width`/`height`，再按返回尺寸截图；与 `render.ts` 的尺寸返回值接通。
- Web 配图走 Markdown，导出时 `openxmlExport.ts` 已对所有 `img` 统一写 `data-yb-fit="contain"`，桌面 `figureFitEdit` 不适用；注意 Web 对 AI 图也强制 `contain` 比桌面更宽，若未来要区分 AI 图可另议。

## 3. 明确不移植 / 不需改动的部分

- `5571888a`：Web v2 的 `contentConcurrency` 当前被 `void` 丢弃，分类任务和固定流程均串行；旧 runner 已有按用户配置的并发池且无 3 并发上限，等未来 v2 真正并发时再评估。
- `13f981c6` 的 `businessAndRuleValidatorTool`、`openxmlBusinessTemplateTool`、`agentTaskExecutor`、`contentGenerationConsistencyTools`、`jsonSchemaValidatorTool`、`restrictedHtmlBuilderTool`、`boqPriceCalculatorTool`、`appendixTableCalculatorTool`、Pi 相关改动：属于桌面 Electron Agent 工具链。Web 已有 `technical-plan/bidTemplateClassification.ts` 的 `table_expansions` 规范化/合并，以及 `bidTemplate.ts` / `bidTemplateRuleTables.ts` 的字段级回填与规则表生成，不需要照搬桌面 `fill.rows` Agent 确认协议。
- `globalFactsTask.cjs` 删除：Web 已有 `tasks/utils/globalFactsHelpers.ts` 与 `globalFactsAgentV2.ts`，无旧文件可删。
- `2b4f6f20` 广告切换、`031e834a` 分析看板样式：Web 无对应入口。
- `070fb23f` 统计漏洞修复：只涉及 `analytics/scripts`、`analytics/worker`，Web 无对应分析统计系统。
- `8030d638` / `e73ab8ab` / `90f842c7`：桌面仓库整理、过期文档/截图清理及 AGENTS.md 文档更新；其中 `e73ab8ab` 触及的几个代码文件只是删改注释，无功能差异，Web 不需要移植。
- `b65e893a` 的 `exportTemplateScope`、`unifyHeadingNumbering` 桌面 UI/配置/store 删除及 `exportService.cjs` 大段范围重构：Web 没有这些字段和 `GenerationSettingsPage`，当前始终按模板统一标题；不改 JS。若未来要支持“关闭统一标题”再单独立项。

## 4. 下次更新基线的操作

```bash
cd /Users/zhouqiao/Desktop/yibiao/OpenBidKit_Yibiao
git fetch --prune origin
git log --oneline --decorate 90f842c7..origin/main
```

逐提交用 `git show <hash> --stat` / `git show <hash> -- <关键文件>` 核对，先在本文新增一条增量小节（提交、日期、说明、Web 结论、涉及文件），确认没有未登记提交后再更新本文件顶部、`docs/PORTING-BACKLOG.md` 与 `docs/HANDOFF-2026-12-29.md` 的基线。不要把桌面 `client/electron/services/**` 的 Electron 专有编排直接等同于 Web 服务端实现；先对照 `server/src/tasks`、`server/src/ai`、`server/src/illustration`、`server/src/export` 与 `server/src/technical-plan` 的等价实现。

## 5. 本次核对的环境状态

- 上游 `OpenBidKit_Yibiao` 本地 `origin/main` 为 `90f842c7`（本次记录基线）；本地签出的 `main`/`HEAD` 仍为 `b65e893a`，核对过程中未改动参考仓库。工作区没有已修改的跟踪文件，仅有既有未跟踪 `.codegraph/`、`.worktrees/`。
- 本次只做只读核对和 Web 文档记录，未修改产品代码、未重编 `openxmlhelper`、未部署。
- 本轮移植执行（2026-12-31 追加；2027-01-01 合并状态校正）：在独立 worktree `/Users/zhouqiao/Desktop/yibiao/OpenBidKit-Yibiao-Web/.worktrees/port-upstream-90f842c7`、分支 `port/upstream-90f842c7` 完成；后由 `fa03de6` 合入 main 并推送，当前运行时基线为 `a7277c8`（2027-01-01 移植修复与 UI 整合已部署到测试机，见 `docs/HANDOFF-2026-12-29.md` §8），原 worktree 已清理。桌面参考仓库未改动。`openxmlhelper` 重编产物不提交 git；主工作区 `server/vendor/openxml-tools/linux-x64/openxmlhelper` 的 SHA-256 为 `5bbd68c8c9358b05db818ff3171609c9f390434074db50efc83b76af2bcf3131`。
