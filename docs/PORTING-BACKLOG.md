# 桌面版 → Web 版未完成移植清单

> 记录时间：2026-12-29
> 桌面版基线：`OpenBidKit_Yibiao` `4ddb5895`（2026-12-29 12:39）
> Web 版基线：`OpenBidKit-Yibiao-Web` `0f0077f`（2026-12-29，接手后追加见 `docs/HANDOFF-2026-12-29.md` §2.1）
> 说明：本清单只列“桌面已有、Web 尚未移植或仅部分移植”的工作；已完成项见文末。桌面仓库持续更新，移植前先 `git fetch` 对照最新提交。
> 接手开发请看 `docs/HANDOFF-2026-12-29.md`（当前状态、未完成事项做法、环境与踩坑）。

## 0. 已完成（无需重复）

- 三成册模式：`aligned` / `response-file` / `standalone-technical` / `standalone-business`，含目录生成、按模式裁剪、提示词约束与最终审核约束。
- 配图三引擎（SVG / HTML / AI）与配图计划持久化、仅重新配图；AI 单次超时 300s 且超时不再重试。
- Word 实时预览（服务端受限 HTML 渲染 + 前端预览）。
- 受限 HTML 页眉页脚 8 种装饰样式（SVG 几何、浮动装饰图、锚定文本框、预览同步）。
- OpenXmlHelper 基础接入（stdio JSON、`openxmlhelper` Linux 二进制打包进镜像）与整本导出主链路。
- PDF→Word 预转（`mutool convert -F docx`，ZIP 头校验）。
- 商务模板抽取 / 字段扫描 / 字段回填的服务端框架与路由、前端“抽取商务模板”入口。
- 桌面 `297d68e6` 纸张类配置应用于全局：`alt_chrome_assets` 横纵混排装饰资产、`data-yb-cover-page` 封面分节（封面不显示页眉页脚/页码）、`orientation` 章节方向透传、前置页与目录不编号（对齐桌面 `numberOutline`）。
- 桌面 `4ddb5895` 修复多处签字栏溢出成孤页：已用 `4ddb5895` 源码重编 `openxmlhelper` Linux 二进制（含右对齐缩进清理、落款/注释块 keepNext、封面不插标题、标题去空格匹配、商务章统一段前分页）。
- 商务表格第一切片（`3409d04`）：`rule-page` / `bid-opening-summary` / `priced-boq` 三类叶子 AI 生成 Markdown 表格 + 整本导出渲染。
- 商务模板字段生成与回填闭环（`c400d2b`）：`apply-template-fields` + 字段填写对话框 `BusinessTemplateFieldsDialog` + `fill-template-fields` 回填 `template-filled.docx`。
- 商务模板 AI 语义分类与挖槽拆分（`f768cfe`/`1a45612`）：`bidTemplatePrompt.ts` + `bidTemplateClassification.ts`，支持 `positions`/`removals`/`headings`/`repeats`/`table_expansions`/附件 `parts`，AI 失败回退本地确定性分类。
- 商务模板 Word 版式预览（`a4b90ce`）：接 `read-template-layout`，字段对话框增加只读版式预览（按原段落/表格/字段位置，实时显示草稿值）。
- 商务模板附件上传 / 资信库选图与规则表填写切片（`65264fd`）：附件图片上传或从公司/人员资质库选图并落工作区 `attachments/`；对话框按版式识别含 `fill_by="rule"` 字段的规则表，按原行列填报并通过 `rule_tables`（`RuleTableWriter`）回填；`table-slot`/AI 整表编制仍缺。
- 规则表 AI 自动编制（`77f43fc`/`4761712`）：`POST /technical-plan/bid-template/rule-tables/generate`，单轮 AI 输出 `tables`（`from` 原地填写 / `like` 补行）、`slots`（新建整表）、`unresolved`；结果落 `rule-tables.json` 并回填 `template-filled.docx`，保留普通字段值；对话框有“AI 自动编制规则表”按钮与已保存摘要，手工 `from` 微调会保留 AI `like`/`slot` 结果。
- 剩余真实助手 job 接入（`7fc3080`）：`service.ts` 新增 `appendGeneratedChapters`、`insertBodyHtml`、`blindCheckInspect/Fix/Edit/Dump`，测试机真实助手验证通过；核实 `render-business-template` 等 6 个名字是桌面 Electron 编排分支而非 C# job，Web 已由 `rule_tables` + `fill-template-fields` 覆盖。
- AI 分类两轮校验修复（`7fc3080`）：`apply-template-fields` 失败时把校验错误与上一轮分类回传 AI，最多 2 轮，仍失败才回退本地分类；`meta.aiRepairRounds` 与抽取提示展示修复轮数。
- 目录与页码引用自动测量（`fe2b35c`/`57928d3`）：Playwright Chromium + `@docx-editor.dev/core@2.15.0` 预打包浏览器 bundle 测量 Word 布局；整本与 toc-only 最多 3 轮修正后经 `fill-toc-page-numbers` 回填目录和 `{{YBPAGE}}` 页码引用；整本组装修复被引用小节 `YIBIAOANCHOR` 锚点标记与默认 `export_format.page`；测试机真实 Chromium + 真实助手全链路验证通过（目录页码、正文引用均正确，无占位）。
- 暗标检查程序检查、自动修复、AI 复核、AI 文字级修复/逐条对账与 AI 预设提取（`0f0077f`/`f620f8a`/`e2c2b38`/`e5b9011`）：Web 新增「暗标检查」页面与 `/api/blind-check/*`（项目工作区存储、内置 4 套预设与我的预设编辑、上传/检查/修复/下载）；真实助手 `blind-check-inspect/fix/dump/edit` + Chromium Canvas 彩色图片抽样与转灰度；AI 复核校验/合并最终问题清单，AI 修复通过 Pi 动态工具 `apply-edits`/`recheck` 做文字级修改、复查并逐条对账；AI 预设提取从技术方案或本地招标文件定位格式条款、AI 提取并核对原文依据、生成「我的预设」并保存招标正文供复核/修复优先使用；纯逻辑与假助手测试 25 项、真实复核与修复/下载、提取与浏览器验证通过。剩余：图片画面 `inspect-image`、资信库敏感词、明暗标识别、进度 SSE。

## 1. 商务标 / 完整投标文件闭环（P0 剩余最大块）

| # | 工作 | 桌面参考 | Web 现状 |
| --- | --- | --- | --- |
| 2.1 | 商务表格叶子自动生成：`rule-page`（点对点应答/页码检索表）、`priced-boq`（已标价工程量清单）、`bid-opening-summary`（开标一览表/分项一览表）、节能环保清单、投标总价大小写联动、标段包号透传与十进制精确计价 | `contentRules/builtinCategories/rulePageRule.cjs`、`rulePageTables.cjs`、`openxmlhelper/.../RuleTableWriter.cs`、`TemplateTableExpander.cs`、`contentRules/fixedFlows/businessRenderRule.cjs` | **部分完成**：已实现 `rule-page` / `bid-opening-summary` / `priced-boq` 三类叶子 AI 生成 Markdown 表格（`server/src/technical-plan/businessTables.ts` + `POST /technical-plan/business-tables/generate` + 目录页“生成商务表格”按钮 + 整本导出渲染为 Word 表格，缺失数据写【待填写】）。未完成：节能环保清单等其余商务表类型、投标总价大小写联动、标段包号透传、十进制精确计价、资信库图片（页码引用已随 2.5 完成） |
| 2.2 | 商务模板完整提取流程（挖槽拆分、专项指南、agent 语义理解，已移除旧正则扫描器） | `templateExtractionTask.cjs`、`bidTemplateExtractionTask.cjs`、`materialCatalog.cjs`、`openxmlBusinessTemplateTool.cjs`、`businessAndRuleValidatorTool.cjs` | **基本完成**：`list-blocks` + 本地标题相似度定位 + `extract-chapters` + `scan-template-fields` + AI 语义槽位分类（`bidTemplatePrompt.ts` 移植统一挖槽指南/命名规则并按章节拆组，`bidTemplateClassification.ts` 规范化修复并展开 `positions`（span/insert/choose/attachment/table）、`removals`（含 heading-number）、`headings`、`repeats`、`table_expansions`、附件 `parts` 拆分；AI 失败/不可用回退本地确定性分类）+ `apply-template-fields` 生成带内容控件的最终模板与字段清单；落盘 `template-text.txt`/`template-preview.txt`/`classification.json`。`7fc3080` 起支持 AI 分类两轮校验修复（`apply-template-fields` 错误回传 AI）。未完成：桌面按内容模式的专项指南 wasm（rule-page 等专项规则提示词）、多份 Word 原件与定位 Agent、桌面多阶段 Agent 校验自检 |
| 2.3 | 商务填表审阅 UI 与字段回填闭环（字段值编辑、回填预览、保存） | `BusinessFillDocument.tsx`、`BusinessFillReviewDialog.tsx`、`ApplyTemplateFieldsAction.cs` | **基本完成（2026-12-29 接手后）**：目录页「填写/修改商务模板字段（N）」对话框可按章节编辑文字/勾选/择一/附件；`BusinessTemplateLayoutPreview` 用 `read-template-layout` 还原原段落/表格/字段位置只读版式并实时显示草稿值；附件支持本地图片上传或从资信库（公司/人员资质）选图并落工作区 `attachments/`；规则表按原表行列填写并通过 `rule_tables` 回填；新增“AI 自动编制规则表”（单轮输出 `from`/`like`/`slots`/`unresolved`，回填并持久化 `rule-tables.json`）；保存调 `fill-template-fields` 生成 `template-filled.docx` 并持久化填写值，整本导出优先使用。**剩余**：规则表多轮校验修复与桌面专用校验器/资信库证据绑定、`kind="table"` 手工编辑、附件图片尺寸/多图 |
| 2.4 | OpenXmlHelper 其余动作接入 | `render-business-template`、`check-empty-rule-page-shortcut`、`commit-rule-page-stage`、`check-scoped-empty-fill-shortcut`、`commit-scoped-fill`、`remove-section-tables`、`append-generated-chapters`、`slice-template-chapter`（已接）等 | **基本完成（`7fc3080`）**：`server/src/openxml/service.ts` 已接全部 `4ddb5895` 真实 job：`ping`、`list-blocks`、`scan-template-fields`、`read-template-layout`、`fill-template-fields`（含 `rule_tables`）、`apply-template-fields`、`render-restricted-html-docx`、`fill-toc-page-numbers`、`slice-template-chapter`、`append-generated-chapters`、`insert-body-html`、`blind-check-inspect/fix/edit/dump`；`extract-chapters` 经抽取流程通用 `runJob` 调用。说明：`render-business-template`、`check-empty-rule-page-shortcut`、`commit-rule-page-stage`、`check-scoped-empty-fill-shortcut`、`commit-scoped-fill`、`remove-section-tables`、`prepare-business-review`、`apply-user-review` 是桌面 Electron 编排分支，不是 C# job，Web 由字段/规则表回填与整本导出流程覆盖 |
| 2.5 | 目录页码自动测量 | Electron 隐藏窗口测页码，`fillTocPageNumbers` 最多 3 轮 | **已完成（`fe2b35c`/`57928d3`）**：`wordLayout.ts`（Playwright Chromium + `@docx-editor.dev/core@2.15.0` 预打包浏览器 bundle，读 `_Toc`/`_YbP`）+ `pageNumbers.ts`（整本/目录小文档最多 3 轮测页差，`fill-toc-page-numbers` 回填目录与页码引用，失败留空告警不阻断）+ `openxmlExport.ts`（`tocMeasure`、规则表/字段/正文引用收集与 `YIBIAOANCHOR` 锚点、默认 `export_format.page`）。真实 Chromium 与真实助手验证目录缓存页码 2/7、正文引用 7-12 / 第7页至第12页，无 `待填写`/`YBPAGE`/`0000`；`openxmlExport.test.ts` 9 项、`pageNumbers.test.ts` 3 项通过。剩余：商务模板章节锚点属性路径补一次真助手冒烟。 |
| 2.6 | 商务标 / 投标计算器页面 | 桌面技术方案内商务填写与计算能力 | `BusinessBidPage.tsx`、菜单“投标计算器”仍为“正在开发中”占位 |

## 2. 独立功能模块（P1，整块缺失）

| # | 工作 | 桌面参考 | Web 现状 |
| --- | --- | --- | --- |
| 3.1 | 暗标检查与修复（明暗标识别、合规检查、原格式一键修复） | `blindCheck*.cjs`、`blind-check` feature、OpenXmlHelper `blind-check-inspect/fix/edit/dump` | **程序检查 + 自动修复、AI 复核、AI 文字级修复/逐条对账与 AI 预设提取已完成（`0f0077f`/`f620f8a`/`e2c2b38`/`e5b9011`）**：Web `features/blind-check` 四步页面 + `server/src/blind-check/`；AI 复核（`review.ts`/`reviewAgent.ts`/`runBlindCheckAiReview`）把 dump、程序结果、预设与 `technical-plan/tender.md` 交给 Pi Agent，经 Ajv 校验后合并候选判定、AI 问题和条款要求；AI 修复（`fixAgent.ts` + Pi 可选 `create_tools`）提供 `apply-edits`（替换文字/删段/清除图片 alt）与 `recheck`，校验 `处理结果.json`，按复查结果输出 `fixResult.items`（固定/待人工、原因、位置、修改内容）与待人工汇总；支持未勾选程序修复项时仅 AI 修复，AI 失败保留程序修复和已发生的文字修改。AI 预设提取（`presetExtraction.ts`/`presetExtractionService.ts`）支持技术方案与本地招标文件，关键词定位条款、AI 提取并核对原文、生成预设并保存招标正文；测试 `review.test.ts` 13 项 + `blindCheck.test.ts` 5 项 + `presetExtraction.test.ts` 4 项 + `presetExtractionService.test.ts` 3 项共 25 项通过；真实链路 fixture 范围 22 处 → 待人工 1 处（AI 2 条修改），AI-only 3 处 → 1 处；技术方案提取 42 项、本地文件 14 项，提取预设参与检查与复核通过；详情见 `docs/HANDOFF-2026-12-29.md` §2.1。**剩余**：图片画面查看（Web 无 `inspect-image`，图片画面问题留给人工）、资信库敏感词（当前仅预设 keywords）、明暗标识别（`bidDarkModeDetection`）、检查/修复/复核进度 SSE 与任务日志；完整处理结果 JSON 未单独落盘、修复后的条款状态未回写检查结果页。 |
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

## 3. 其他零散差距（P2）

- 系统导出模板（`systemExportTemplates.cjs`）与模板样式合并；Web 仅有“我的模板/共享模板”与 8 种页眉页脚样式。
- 导出前去除无意义空行和分页（桌面 `7e39e85a`）。
- 商务模板专项指南与选填留空、仅填充文件的章节类型等商务模板质量优化（桌面 `a61eaafc`、`51b976d5`、`f65fef33`）。
- 桌面 `check-template-positions.cjs` 等排版校验脚本未移植（Web 端无对应自动化校验）。

## 4. 移植注意事项

- **`openxmlhelper` 二进制**：不提交 git（`.gitignore` 排除 `server/vendor/openxml-tools/`、`server/vendor/mutool/`）；由测试机 `/opt/yibiao-headless/openxmlhelper` 源码用 `.NET 10 SDK` 编译 Linux x64 自包含二进制，再拷入 `/opt/yibiao-web/server/vendor/openxml-tools/openxmlhelper` 并重建 server 镜像。
- 重编前先同步桌面源码到最新提交；测试机 `/opt/yibiao-headless/openxmlhelper-4ddb` 为 `4ddb5895` 源码（`/opt/yibiao-headless/openxmlhelper` 为旧 `7ab53e03` 时点备份）。
- `extract-chapters` 请求字段为 camelCase（`startBlock`/`endBlock`/`source`/`sourceTitle`），`chapters.json` 输出为蛇形（`start_block`/`end_block`/`orientation`）。
- 测试机 rsync 同步需加 `--exclude deploy/docker/.env`，避免删除 `.env` 导致 `JWT_SECRET is required`。
- 镜像构建使用本机代理 `HTTP_PROXY=http://192.168.88.123:7890 HTTPS_PROXY=http://192.168.88.123:7890 NO_PROXY=localhost,127.0.0.1,postgres,server,web`；apt 源已改 `mirrors.pku.edu.cn`。
