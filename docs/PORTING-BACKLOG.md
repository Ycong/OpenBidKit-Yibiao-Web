# 桌面版 → Web 版未完成移植清单

> 记录时间：2026-12-29
> 桌面版基线：`OpenBidKit_Yibiao` `4ddb5895`（2026-12-29 12:39）
> Web 版基线：`OpenBidKit-Yibiao-Web` `5feadb1`（2026-12-29）
> 说明：本清单只列“桌面已有、Web 尚未移植或仅部分移植”的工作；已完成项见文末。桌面仓库持续更新，移植前先 `git fetch` 对照最新提交。

## 0. 已完成（无需重复）

- 三成册模式：`aligned` / `response-file` / `standalone-technical` / `standalone-business`，含目录生成、按模式裁剪、提示词约束与最终审核约束。
- 配图三引擎（SVG / HTML / AI）与配图计划持久化、仅重新配图；AI 单次超时 300s 且超时不再重试。
- Word 实时预览（服务端受限 HTML 渲染 + 前端预览）。
- 受限 HTML 页眉页脚 8 种装饰样式（SVG 几何、浮动装饰图、锚定文本框、预览同步）。
- OpenXmlHelper 基础接入（stdio JSON、`openxmlhelper` Linux 二进制打包进镜像）与整本导出主链路。
- PDF→Word 预转（`mutool convert -F docx`，ZIP 头校验）。
- 商务模板抽取 / 字段扫描 / 字段回填的服务端框架与路由、前端“抽取商务模板”入口。

## 1. 桌面最新提交待移植（2026-12-29，最高优先）

### 1.1 `297d68e6` 纸张类配置应用于全局

- **C# 侧（需重编 `openxmlhelper`）**
  - `RenderRestrictedHtmlDocxAction` 新增 `alt_chrome_assets`（整本横纵混排时反方向页眉页脚装饰资产）。
  - `RestrictedHtmlDocumentRenderer.RenderWholeDocument` 支持 `data-yb-cover-page="true"` 封面分节：封面不显示页眉页脚与页码，仅统一纸张大小和页边距；按分节方向匹配装饰资产；商务模版/外部 Word 章保留各自原有纸张方向；`ApplyBusinessLayoutSettings` 统一纸张/边距/页眉页脚并保留字符网格。
  - `ExtractChaptersAction` 提取章节时写入 `orientation`（portrait/landscape）；`TemplateFieldModels` / `TemplateFieldScanner` / `ApplyTemplateFieldsAction` 透传 `Orientation`；`BusinessTemplateMerger` 新增 `IsLandscape`、`IsDocumentLandscape`、`IsChapterLandscape`。
- **Web 侧待补**
  - `server/src/openxml/chromeAssets.ts` / `service.ts`：整本导出时同时构建反方向 `alt_chrome_assets` 并传入请求。
  - `server/src/export/openxmlExport.ts`：组装整本 HTML 时给封面页（目录之前的前置页）输出 `data-yb-cover-page="true"`，并与正文/目录独立分节；相邻范围合并条件需带上 coverPage 与方向。
  - `server/src/technical-plan/bidTemplate.ts`：`BidTemplateChapterMeta` 读取并透传 `orientation`（`chapters.json` 新增字段）。
- **二进制现状**：测试机 `/opt/yibiao-web/server/vendor/openxml-tools/openxmlhelper` 由 `7ab53e03` 时点源码（10:22）编译，**不含**本提交。

### 1.2 `4ddb5895` 修复多处签字栏溢出成孤页

- 全部为 C# 改动，Web 侧无需改 TS，只需用新源码重编 `openxmlhelper` 并更新镜像：
  - `BusinessTemplateMerger.NormalizeBusinessParagraphFlow`：清理顶层右对齐段落过大的首行/左缩进；连续 2～6 段短右置落款（含段间 1～2 行盖章留白）绑定 `keepNext + keepLines`；连续 2～6 段、总长 ≤400 字的“注/备注/说明”等注释块绑定为不可拆分块。
  - `TakeHeading(..., allowInsert)`：封面页与无标题正文不额外插入标题。
  - `ExtractChaptersAction.ScoreTitle`：增加去空格匹配（95/68/60 分档，兼容“投 标 文 件”这类字距拉宽写法）。
  - `RestrictedHtmlDocumentRenderer`：同组商务表单统一按段前分页独立起页；`withTitle: !coverPage`。

## 2. 商务标 / 完整投标文件闭环（P0 剩余最大块）

| # | 工作 | 桌面参考 | Web 现状 |
| --- | --- | --- | --- |
| 2.1 | 商务表格叶子自动生成：`rule-page`（点对点应答/页码检索表）、`priced-boq`（已标价工程量清单）、`bid-opening-summary`（开标一览表/分项一览表）、节能环保清单、投标总价大小写联动、标段包号透传与十进制精确计价 | `contentRules/builtinCategories/rulePageRule.cjs`、`rulePageTables.cjs`、`openxmlhelper/.../RuleTableWriter.cs`、`TemplateTableExpander.cs`、`contentRules/fixedFlows/businessRenderRule.cjs` | 仅定义 15 类 `OutlineContentMode` 与目录提示词，无生成器；叶子输出“待填写”占位 |
| 2.2 | 商务模板完整提取流程（挖槽拆分、专项指南、agent 语义理解，已移除旧正则扫描器） | `templateExtractionTask.cjs`、`bidTemplateExtractionTask.cjs`、`materialCatalog.cjs`、`openxmlBusinessTemplateTool.cjs`、`businessAndRuleValidatorTool.cjs` | `bidTemplate.ts` 为简化版：`list-blocks` + 本地标题相似度定位，无挖槽/专项指南/agent |
| 2.3 | 商务填表审阅 UI 与字段回填闭环（字段值编辑、回填预览、保存） | `BusinessFillDocument.tsx`、`BusinessFillReviewDialog.tsx`、`ApplyTemplateFieldsAction.cs` | 仅抽取/扫描 API 与“抽取商务模板”按钮，无字段编辑 UI |
| 2.4 | OpenXmlHelper 其余动作接入 | `render-business-template`、`check-empty-rule-page-shortcut`、`commit-rule-page-stage`、`check-scoped-empty-fill-shortcut`、`commit-scoped-fill`、`remove-section-tables`、`append-generated-chapters`、`slice-template-chapter`（已接）等 | `server/src/openxml/service.ts` 仅接：`ping`、`list-blocks`、`scan-template-fields`、`fill-template-fields`、`render-restricted-html-docx`、`fill-toc-page-numbers`、`slice-template-chapter` |
| 2.5 | 目录页码自动测量 | Electron 隐藏窗口测页码，`fillTocPageNumbers` 最多 3 轮 | 无测量，导出 warning 提示“在 Word 中右键目录 → 更新域” |
| 2.6 | 商务标 / 投标计算器页面 | 桌面技术方案内商务填写与计算能力 | `BusinessBidPage.tsx`、菜单“投标计算器”仍为“正在开发中”占位 |

## 3. 独立功能模块（P1，整块缺失）

| # | 工作 | 桌面参考 | Web 现状 |
| --- | --- | --- | --- |
| 3.1 | 暗标检查与修复（明暗标识别、合规检查、原格式一键修复） | `blindCheck*.cjs`、`blind-check` feature、OpenXmlHelper `blind-check-inspect/fix/edit/dump` | 0 命中，全缺 |
| 3.2 | 可行性研究报告 | `feasibility-report` feature、`feasibility*.cjs` | 全缺 |
| 3.3 | 双层 PDF / 离线 OCR | `dual-layer-pdf` feature、`dualLayerPdf/`、`playwright-pdf-worker.cjs`、`ocr-v1` | 全缺（`mutool` 已随镜像打包，OCR 未移植） |
| 3.4 | 知识库全局检索、图片知识库 | `knowledge-base` feature（2026-09-03 / 2026-08-25） | 仅文档知识库（文件夹/文档/解析/匹配） |
| 3.5 | 资信库 `credential-library` 与全局事实引用 | `credential-library` feature、`globalFactsTaskV2.cjs` | 有 `asset-library`（公司资质）与 `personnel`（人员资质），能力部分重叠、深度落后；全局事实未引用资信库 |
| 3.6 | 查重/废标检查结果 Excel 导出 | `checkResultExportService.cjs` | 有查重与废标检查，无 Excel 导出 |
| 3.7 | 多标段识别升级为 AI + jev | `bidSectionExtractionTask.cjs`、`bidSectionModeDetection.cjs`（2026-11-24） | `server/src/technical-plan/bidSectionDetector.ts` 为纯正则（注释注明逐字对齐旧桌面算法） |
| 3.8 | 正文生成：AI 调整正文、提示词前缀缓存、12-22 新正文框架重构 | 桌面 2026-11-17 / 2026-10-06 / 2026-12-22 提交 | 旧版框架移植；无 AI 调整、无前缀缓存 |
| 3.9 | 已有方案扩写 STEP 06 页面 | 桌面扩写改写完整页面 | 服务端已有 `existing-plan-expansion` 与原文还原/扩写逻辑；`TechnicalPlanHome.tsx` STEP 06 仍为占位 |
| 3.10 | 多模态图片输入 | 桌面 2026-08-28 支持 AI 图片输入 | 0 命中 |
| 3.11 | Agent V2 多阶段状态机与诊断自修复 | `outlineGenerationTaskV2.cjs`、`globalFactsTaskV2.cjs`、诊断 agent | `agent` runtime 为一次性任务，`ai-diagnostics` 仅记录错误 |
| 3.12 | 插件 / 资源 / 公告 / 更新日志 | `plugins`、`resources`、`notice`、`changelog` feature | Web 定位不同（已有使用文档 / FAQ / 反馈），可评估不移植 |

## 4. 其他零散差距（P2）

- 系统导出模板（`systemExportTemplates.cjs`）与模板样式合并；Web 仅有“我的模板/共享模板”与 8 种页眉页脚样式。
- 导出前去除无意义空行和分页（桌面 `7e39e85a`）。
- 商务模板专项指南与选填留空、仅填充文件的章节类型等商务模板质量优化（桌面 `a61eaafc`、`51b976d5`、`f65fef33`）。
- 桌面 `check-template-positions.cjs` 等排版校验脚本未移植（Web 端无对应自动化校验）。

## 5. 移植注意事项

- **`openxmlhelper` 二进制**：不提交 git（`.gitignore` 排除 `server/vendor/openxml-tools/`、`server/vendor/mutool/`）；由测试机 `/opt/yibiao-headless/openxmlhelper` 源码用 `.NET 10 SDK` 编译 Linux x64 自包含二进制，再拷入 `/opt/yibiao-web/server/vendor/openxml-tools/openxmlhelper` 并重建 server 镜像。
- 重编前先同步桌面源码到 `4ddb5895` 或更新提交；测试机现有 `/opt/yibiao-headless/openxmlhelper` 源码停在 `7ab53e03` 时点。
- `extract-chapters` 请求字段为 camelCase（`startBlock`/`endBlock`/`source`/`sourceTitle`），`chapters.json` 输出为蛇形（`start_block`/`end_block`/`orientation`）。
- 测试机 rsync 同步需加 `--exclude deploy/docker/.env`，避免删除 `.env` 导致 `JWT_SECRET is required`。
- 镜像构建使用本机代理 `HTTP_PROXY=http://192.168.88.123:7890 HTTPS_PROXY=http://192.168.88.123:7890 NO_PROXY=localhost,127.0.0.1,postgres,server,web`；apt 源已改 `mirrors.pku.edu.cn`。
