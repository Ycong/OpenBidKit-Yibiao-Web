# 桌面版 → Web 版未完成移植清单

> 记录时间：2026-12-29
> 桌面版基线：`OpenBidKit_Yibiao` `4ddb5895`（2026-12-29 12:39）
> Web 版基线：`OpenBidKit-Yibiao-Web` `e2393df`（2026-12-29，接手后追加见 `docs/HANDOFF-2026-12-29.md` §2.1）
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
- 商务模板附件上传 / 资信库选图与规则表填写切片（`65264fd`）：附件图片上传或从公司/人员资质库选图并落工作区 `attachments/`；对话框按版式识别含 `fill_by="rule"` 字段的规则表，按原行列填报并通过 `rule_tables`（`RuleTableWriter`）回填；`table-slot` 手工编辑与 AI 整表编制后续已由 `e3986cd`/`77f43fc` 补齐。
- 规则表 AI 自动编制（`77f43fc`/`4761712`）：`POST /technical-plan/bid-template/rule-tables/generate`，单轮 AI 输出 `tables`（`from` 原地填写 / `like` 补行）、`slots`（新建整表）、`unresolved`；结果落 `rule-tables.json` 并回填 `template-filled.docx`，保留普通字段值；对话框有“AI 自动编制规则表”按钮与已保存摘要，手工 `from` 微调会保留 AI `like`/`slot` 结果。
- 剩余真实助手 job 接入（`7fc3080`）：`service.ts` 新增 `appendGeneratedChapters`、`insertBodyHtml`、`blindCheckInspect/Fix/Edit/Dump`，测试机真实助手验证通过；核实 `render-business-template` 等 6 个名字是桌面 Electron 编排分支而非 C# job，Web 已由 `rule_tables` + `fill-template-fields` 覆盖。
- AI 分类两轮校验修复（`7fc3080`）：`apply-template-fields` 失败时把校验错误与上一轮分类回传 AI，最多 2 轮，仍失败才回退本地分类；`meta.aiRepairRounds` 与抽取提示展示修复轮数。
- 目录与页码引用自动测量（`fe2b35c`/`57928d3`）：Playwright Chromium + `@docx-editor.dev/core@2.15.0` 预打包浏览器 bundle 测量 Word 布局；整本与 toc-only 最多 3 轮修正后经 `fill-toc-page-numbers` 回填目录和 `{{YBPAGE}}` 页码引用；整本组装修复被引用小节 `YIBIAOANCHOR` 锚点标记与默认 `export_format.page`；测试机真实 Chromium + 真实助手全链路验证通过（目录页码、正文引用均正确，无占位）。
- 暗标检查程序检查、自动修复、AI 复核、AI 文字级修复/逐条对账、AI 预设提取、图片画面复核、资信库敏感词、明暗标识别与任务进度（`0f0077f`/`f620f8a`/`e2c2b38`/`e5b9011`/`e2393df`/`b1b2de6`）：Web 新增「暗标检查」页面与 `/api/blind-check/*`（项目工作区存储、内置 4 套预设与我的预设编辑、上传/检查/修复/下载）；真实助手 `blind-check-inspect/fix/dump/edit` + Chromium Canvas 彩色图片抽样与转灰度；AI 复核校验/合并最终问题清单，AI 修复通过 Pi 动态工具 `apply-edits`/`recheck` 做文字级修改、复查并逐条对账；AI 预设提取从技术方案或本地招标文件定位格式条款、AI 提取并核对原文依据、生成「我的预设」并保存招标正文供复核/修复优先使用；`e2393df` 补齐多模态图片输入与 Pi `inspect-image` 画面复核、资信库企业信息敏感词开关、明暗标识别、检查/复核/修复/提取任务状态持久化与 SSE 日志、AI 修复处理结果落盘和条款状态回写；`b1b2de6` 补上明暗标识别 Jev 优先路径（失败/非法段回退文本模型）。盲检测试 34 项通过；测试机真实 SSE、多模态、明暗标验证通过。资信库字段扩展已随 `ed6981b` 完成。
- 本轮后续已完成并入 main：`e3986cd` 商务计算器/商务表/槽位编辑、`f29b353` 查重废标 Excel 导出、`6719686` 规则表修复循环、`21d0bc1` 总价大小写联动、`4e1c1ca` 系统导出模板、`4369bcc` 可研报告、`81a6a3a` 知识库、`ed6981b` 资信库、`d7ebab2` 已有方案扩写、`b1df866` 多标段 AI+Jev；详情见 `docs/HANDOFF-2026-12-29.md` §2.2。

## 1. 商务标 / 完整投标文件闭环（P0 剩余最大块）

| # | 工作 | 桌面参考 | Web 现状 |
| --- | --- | --- | --- |
| 2.1 | 商务表格叶子自动生成：`rule-page`（点对点应答/页码检索表）、`priced-boq`（已标价工程量清单）、`bid-opening-summary`（开标一览表/分项一览表）、节能环保清单、投标总价大小写联动、标段包号透传与十进制精确计价 | `contentRules/builtinCategories/rulePageRule.cjs`、`rulePageTables.cjs`、`openxmlhelper/.../RuleTableWriter.cs`、`TemplateTableExpander.cs`、`contentRules/fixedFlows/businessRenderRule.cjs` | **已完成（`e3986cd`/`21d0bc1`）**：`businessTables.ts` 扩展到 6 类商务表（新增 itemized-pricing、energy-eco-list、product-config-list），并注入标段/包上下文；投标计算器支持清单计价、分项报价、上传总价标准化、人民币大写与最高限价（整数分/BigInt 精确）；商务模板填写总价小写自动联动大写；资信库图片已可作为附件选图（`ed6981b`）；页码引用已随 2.5 完成。 |
| 2.2 | 商务模板完整提取流程（挖槽拆分、专项指南、agent 语义理解，已移除旧正则扫描器） | `templateExtractionTask.cjs`、`bidTemplateExtractionTask.cjs`、`materialCatalog.cjs`、`openxmlBusinessTemplateTool.cjs`、`businessAndRuleValidatorTool.cjs` | **已完成（等效实现，`d2122d5`）**：`list-blocks` + 本地标题相似度定位 + `extract-chapters` + `scan-template-fields` + AI 语义槽位分类与两轮校验修复 + `apply-template-fields`；`bidTemplateGuides.ts` 按内容模式注入专项指南（template-fill/bid-letter/policy-declaration/product-config-list/energy-eco-list/priced-boq/itemized-pricing/bid-opening-summary/rule-page/manual-fill），含选填留空边界、清单表未使用行留空、规则页码真实性约束；支持直接上传的 `.docx` 原件进入抽取并按多份原件跨来源定位章节（同分取较早原件、多来源告警）；目录页展示原件状态/章节模式/来源。差异：未移植桌面 wasm 引擎，专项指南以 TS 提示词等价实现；未实现 AI 原件定位 Agent，仅本地标题相似度定位，无跨原件章节人工选源 UI。 |
| 2.3 | 商务填表审阅 UI 与字段回填闭环（字段值编辑、回填预览、保存） | `BusinessFillDocument.tsx`、`BusinessFillReviewDialog.tsx`、`ApplyTemplateFieldsAction.cs` | **已完成（`c400d2b`/`a4b90ce`/`65264fd`/`77f43fc`/`6719686`/`e3986cd`/`21d0bc1`/`d2122d5`）**：目录页字段对话框、Word 版式实时预览、附件上传/资信库选图、规则表原表填写、AI 自动编制规则表、回填校验失败回传 AI 多轮修复、`kind="table"` 槽位整表手工编辑、总价小写自动换算大写、字段值五选一/选项/附件路径边界/10MB/单边 10000px/批量 12 张校验、选填“留空”完整链路、多图上传与已上传图片选择、资信库证据绑定（`evidence.json`、界面显示绑定、保存校准）、专项指南与规则表修复提示词；保存调 `fill-template-fields` 生成 `template-filled.docx`。差异：C# 契约仍为一个字段一张图，多图材料依赖 parts 拆分为多个字段；未移植桌面 AI 自动填值与回填后逐项证据业务审计。 |
| 2.4 | OpenXmlHelper 其余动作接入 | `render-business-template`、`check-empty-rule-page-shortcut`、`commit-rule-page-stage`、`check-scoped-empty-fill-shortcut`、`commit-scoped-fill`、`remove-section-tables`、`append-generated-chapters`、`slice-template-chapter`（已接）等 | **基本完成（`7fc3080`）**：`server/src/openxml/service.ts` 已接全部 `4ddb5895` 真实 job：`ping`、`list-blocks`、`scan-template-fields`、`read-template-layout`、`fill-template-fields`（含 `rule_tables`）、`apply-template-fields`、`render-restricted-html-docx`、`fill-toc-page-numbers`、`slice-template-chapter`、`append-generated-chapters`、`insert-body-html`、`blind-check-inspect/fix/edit/dump`；`extract-chapters` 经抽取流程通用 `runJob` 调用。说明：`render-business-template`、`check-empty-rule-page-shortcut`、`commit-rule-page-stage`、`check-scoped-empty-fill-shortcut`、`commit-scoped-fill`、`remove-section-tables`、`prepare-business-review`、`apply-user-review` 是桌面 Electron 编排分支，不是 C# job，Web 由字段/规则表回填与整本导出流程覆盖 |
| 2.5 | 目录页码自动测量 | Electron 隐藏窗口测页码，`fillTocPageNumbers` 最多 3 轮 | **已完成（`fe2b35c`/`57928d3`）**：`wordLayout.ts`（Playwright Chromium + `@docx-editor.dev/core@2.15.0` 预打包浏览器 bundle，读 `_Toc`/`_YbP`）+ `pageNumbers.ts`（整本/目录小文档最多 3 轮测页差，`fill-toc-page-numbers` 回填目录与页码引用，失败留空告警不阻断）+ `openxmlExport.ts`（`tocMeasure`、规则表/字段/正文引用收集与 `YIBIAOANCHOR` 锚点、默认 `export_format.page`）。真实 Chromium 与真实助手验证目录缓存页码 2/7、正文引用 7-12 / 第7页至第12页，无 `待填写`/`YBPAGE`/`0000`；`openxmlExport.test.ts` 9 项、`pageNumbers.test.ts` 3 项通过。**商务模板章节锚点属性路径真助手冒烟已完成（2026-12-31，无代码变更，main `82096f2`）**：隔离项目 29 复制项目 24 商务模板（8 章/28 字段）并写入合法 `{{YBPAGE:...|text}}` 引用，真实 `POST /api/export/word` 导出 18,693 字节 DOCX；组装 HTML 仅 3 个被引用商务章节携带 `data-yb-anchor-start/end`，真实 C# 助手生成 15 个书签（9 个 `_Toc` + 3 组 `_YbP` 起止）及 `IF`/`PAGEREF` 域，缓存“第3页至第4页”“第5页至第11页”；8 章顺序、版式校验 0 错误/0 警告、`待填写` 27 与模板基线一致。证据 `/tmp/yibiao_2_5_business_anchor_smoke_20261231/`（16 个文件）。注：`|text` 为字面量协议，不支持 `|自定义标签`。 |
| 2.6 | 商务标 / 投标计算器页面 | 桌面技术方案内商务填写与计算能力 | **已完成（`e3986cd`）**：`BusinessBidPage.tsx` 四页签（清单计价/分项报价/总价标准化/工程附表）与 `/api/technical-plan/calculator/*` 路由接入，菜单“投标计算器”改为可用入口并新增测试。 |

## 2. 独立功能模块（P1，整块缺失）

| # | 工作 | 桌面参考 | Web 现状 |
| --- | --- | --- | --- |
| 3.1 | 暗标检查与修复（明暗标识别、合规检查、原格式一键修复） | `blindCheck*.cjs`、`blind-check` feature、OpenXmlHelper `blind-check-inspect/fix/edit/dump` | **已完成（`0f0077f`/`f620f8a`/`e2c2b38`/`e5b9011`/`e2393df`/`b1b2de6`）**：Web `features/blind-check` 四步页面 + `server/src/blind-check/`；程序检查/修复、AI 复核、AI 文字级修复/逐条对账、AI 预设提取均已接入。`e2393df` 补齐：多模态 `prepareMultimodalMessages` 与配置开关、复核/修复 Agent 的 Pi `inspect-image` 动态工具（docx 图片经 Chromium Canvas 转 JPEG 后交模型）、资信库企业名称/简称/人员/电话敏感词开关、招标文件明暗标识别与页面徽标、检查/复核/修复/提取任务状态持久化与 `blind-check` SSE 日志（含并发保护与中断恢复）、AI 修复 `disposition.json` 落盘及条款状态回写。`b1b2de6` 补上明暗标识别 Jev 优先路径（失败/非法段回退文本模型，6 项测试通过）。盲检测试 34 项通过；测试机真实 SSE、多模态、明暗标验证通过。资信库词条字段已随 `ed6981b` 扩展。 |
| 3.2 | 可行性研究报告 | `feasibility-report` feature、`feasibility*.cjs` | **已完成（`4369bcc`）**：六步流程页面、项目工作区状态、资料解析/分析、目录生成与 AI 调整、关键参数、正文生成/暂停恢复/编辑、专属封面附表与导出；新增 28 项模块测试及导出回归通过（未连接真实 PG/模型端到端）。 |
| 3.3 | 双层 PDF / 离线 OCR | `dual-layer-pdf` feature、`dualLayerPdf/`、`playwright-pdf-worker.cjs`、`ocr-v1` | **已完成（`7f3529c`，并入 main `fbff406`）**：`server/src/dual-layer-pdf/` 完整流水线（pdfjs 读取正文/图片/书签、mutool 逐页 PNG→Chromium JPEG、整页图片+不可见文字层+书签 PDF 写入、PDF/docx 输入、服务端 Chromium 运行 ocr-v1 onnxruntime-web 离线 OCR、模型 zip 管理员上传与安全校验、缺模型/损坏降级、项目工作区隔离、任务队列/取消/重试/重启恢复、SSE/轮询）；前端「双层PDF转换」页面。31 项测试通过；本地真实 OCR 模型与真实 Chromium 识别验证；测试机最终部署真实 mutool+Chromium 转换 PDF 成功（1 页、17,960 字节有效 PDF；OCR 模型与 LibreOffice 当前未安装，均为可选依赖）。限制：镜像未预装 LibreOffice（Word 输入需运维安装，PDF 输入不需要）；输出为 150dpi 整页图片双层 PDF，不保留矢量层；仅 OCR 图片区域；模型不随仓库分发，需管理员上传或挂载 `YIBIAO_OCR_DIR`；未移植逐页图片文件夹选项。 |
| 3.4 | 知识库全局检索、图片知识库 | `knowledge-base` feature（2026-09-03 / 2026-08-25） | **已完成（`81a6a3a`）**：跨文件夹搜索分页、图片文件夹类型、图片上传/缩略图/标签/搜索/删除等接口与图片知识库页面；16 项测试通过。 |
| 3.5 | 资信库 `credential-library` 与全局事实引用 | `credential-library` feature、`globalFactsTaskV2.cjs` | **已完成（`ed6981b`）**：资信库后端/前端（企业档案、证书/业绩/其他资料、员工与证书、分类图片、导入、水印开关）、全局事实证明白名单注入各阶段提示词、商务模板附件选图扩展到资信库、盲检资信词扩展；18 项测试与关联回归通过。 |
| 3.6 | 查重/废标检查结果 Excel 导出 | `checkResultExportService.cjs` | **已完成（`f29b353`）**：`server/src/check-result-export/service.ts` 完整移植 4 表废标/6 表查重工作簿、签名校验与空成功处理；两个导出路由、前端按钮/下载 helper；13 项测试通过。 |
| 3.7 | 多标段识别升级为 AI + jev | `bidSectionExtractionTask.cjs`、`bidSectionModeDetection.cjs`（2026-11-24） | **已完成（`b1df866`，并入 main `f4dee1e`）**：`bidSectionModeDetection.ts`（200k 分段调用 Jev Noul + 概率判定 + 文本模型接力 + 正则确定性兜底）、Jev 配置/脱敏、自动/手动多标段任务编排、选段后自动续接解析、取消待选与前端自动识别选项；31 项测试通过。真实 Jev 联网验证未做。 |
| 3.8 | 正文生成：AI 调整正文、提示词前缀缓存、12-22 新正文框架重构 | 桌面 2026-11-17 / 2026-10-06 / 2026-12-22 提交 | **已完成（`3b781ba`，并入 main `da1248a`）**：新增 `documentAdjustment.ts`/`exportFailure.ts`/`bid-document-adjustment` runner 与 `POST /tasks/start-bid-document-adjustment`，支持启用/停用、独立调整任务（Agent 工作区 JSON/Markdown 校验后回写目录与正文）、导出失败现场记录与“AI 修复导出失败”、重置正文阶段；`promptPrefixCache.ts` 公共前缀预热/命中统计与 `/api/ai/prompt-cache/stats`；可选 v2 正文框架适配层（声明式分类、固定流程、planner 拓扑调度、商务表复用、一致性修复复用；默认 legacy，可通过 `contentFramework=v2` 启用，复杂流程自动回退 legacy）；页面新增 AI 调整面板、导出失败入口、框架下拉与手动编辑禁用。23 项新测试通过。差异：无桌宠持久会话，继续调整按原要求重跑；调整任务操作工作区 Markdown 而非 HTML；未移植完整桌面多阶段正文框架/批量工具/图片 asset-ref 校验；browser/untyped 缓存命中依赖上游 usage。 |
| 3.9 | 已有方案扩写 STEP 06 页面 | 桌面扩写改写完整页面 | **已完成（`d7ebab2`）**：STEP 06 工作台（上传/原方案预览与统计、目录模式、整本/单章扩写、暂停恢复、结果编辑保存、导出入口）与服务端还原统计接口/任务统计；客户端 4 项与服务端 6 项测试通过。 |
| 3.10 | 多模态图片输入 | 桌面 2026-08-28 支持 AI 图片输入 | **已完成（`3aff9a0`，并入 main `14f2a0e`）**：`imageAttachments.ts` 临时附件上传/校验/项目隔离/2h TTL 清理，`/api/ai/attachments` 与 chat/request-json 附件解析；正文生成、小节重生成、已有方案扩写与开发者测试页接入共享 `ImageAttachmentPicker`（选择/拖拽/粘贴/预览/移除，关闭多模态时禁用）；服务端 21 项、客户端 6 项测试通过。限制：无独立聊天页，图片入口在正文/扩写/开发者测试。 |
| 3.11 | Agent V2 多阶段状态机与诊断自修复 | `outlineGenerationTaskV2.cjs`、`globalFactsTaskV2.cjs`、诊断 agent | **已完成（`afff22e`，并入 main `da1248a`）**：通用 `agent/v2` 状态机（规划→执行→校验→修复/诊断→完成/失败/降级、有限轮数、阶段统计、原子状态文件、项目/任务隔离、检查点恢复、AbortSignal 取消）、诊断自修复输出 Schema 校验；全局事实默认走 Agent V2 并失败降级旧 AI 分段；目录原方案抽取与最终审核修复接入 V2；任务 `POST /tasks/cancel` 与页面取消按钮、阶段摘要展示；15 项新测试通过。**P1-6 后续已完成（`73bdd10`、`42bc62f` / `bad7072`，并入 main，见交接文档 §4.29、§4.41）**：Pi V1 多阶段循环、`piStallDiagnosis` 工具式子会话诊断/工作区备份回滚、提交修复策略与 `report-failure` 终止确认已接入 Web；`auto_answer` 已透传到待答问题，`false` 时前端禁止倒计时自动采用；真实模型验证了继续、自定义、二次人工确认（继续/终止）、提交策略与诊断子任务恢复。其余差异：未完整移植桌面 outlineGenerationTaskV2 整套多阶段目录主工作流；旧 AI 降级路径取消需等待当前调用结束。 |
| 3.12 | 插件 / 资源 / 公告 / 更新日志 | `plugins`、`resources`、`notice`、`changelog` feature | **已完成（`9178a5e`，并入 main `14f2a0e`）**：公告/更新日志/精选资源只读 Web 页面与未读红点，服务端代理 6s 超时/5 分钟缓存/stale 降级，登录鉴权；插件市场（Electron 插件安装/运行）评估为不移植，提供「插件说明」页与服务/资源导航代替；服务端 8 项、客户端 6 项测试通过。限制：未移植公告自动弹窗/媒体缓存/资源点击埋点。 |
| 3.13 | 正文 v2 原方案还原、覆盖审计与一致性收口 | `contentGenerationHelpers`、`v2Runner`、原方案还原与覆盖审计链路 | **已完成（`50bbcf2`、`00a0a3f` / `c9ce6cd`、`bc5d6bb`、`79145b5`，见交接文档 §4.31～§4.37、§4.42）**：原方案还原/优化、普通与 Agent 覆盖修复、全文一致性审计/修复已接入 v2；本轮补齐 `300+` 节长文状态与格式自检、Agent busy 跳过、Agent 覆盖运行中暂停/继续、取消后部分输出保留与继续，以及来源冲突经原方案审计、全文一致性审计自动修复和人工兜底的真实 E2E。真实模型下 302 节任务只生成 2 个目标小节，300 个预置小节逐字未变；`79145b5` 修复 v2 未透传/检查任务取消信号导致 `/tasks/cancel` 不中断的问题。限制：长文压力未逐节调用真实模型；一致性修复对未被全局事实覆盖的来源条款仍依赖人工核对。 |

## 3. 其他零散差距（P2）

- **系统导出模板**：已完成（`4e1c1ca`）——三套系统预设模板（标准投标简版/A4 图文版/A3 横版图文）、启动/seed 幂等同步、只读与复制、双栏与标题边框/题注等样式字段、`MyTemplatesPage` 系统分组与复制按钮；3 项测试通过。
- **导出前去除无意义空行和分页**：桌面 `7e39e85a` 已包含在桌面基线 `4ddb5895`，Web OpenXmlHelper 二进制由该基线编译，直接生效（无需 Web 代码重复实现）。
- **商务模板专项指南与选填留空、仅填充文件的章节类型**：已完成（`d2122d5`，并入 main `fbff406`）——`bidTemplateGuides.ts`/`bidTemplateValidation.ts` 已接入分类、规则表、字段值与保存链路；53 项模板相关测试通过（合并后 65 项含版式校验回归）。限制见 2.2/2.3。
- **桌面 `check-template-positions.cjs` 等排版校验**：已完成（`129e199`，并入 main `14f2a0e`）——`templateLayoutCheck.ts` 字段槽位/规则表/章节范围/页码引用校验与 `/bid-template/layout-check` 接口，抽取/保存/规则表生成/导出前接入，前端「版式校验」页签；52 项定向测试通过。**桌面整本试导出测图片前留白/补写过渡段的内容排版规则已完成（2026-12-31，`5eb24ee` / `5dd73a9`）**：§4.31 已接入 v2 的留白检测→自动补写→复查；本轮补齐试导出优先当前 `ctx.config.export_format`（不再误读不存在的 `plan.exportFormat`）、按横向与 `two_column` 向检测器传 `twoColumn`、桌面可读字数/同宽正文段/完整行采样规则、真实布局正文 `styleId=null` 兼容、恢复时跳过已补写图片以及界面说明更新。真实 Chromium 在隔离项目 30 检出图片前 4.36cm 留白（建议 216 字），真实模型 `opencode-go/deepseek-v4.1-flash` 补写 173 字（152～216 字）并复查为 0 处；证据 `/tmp/yibiao_p2_layout_supplement_e2e_20261231/`（15 个文件，`verify.py` 16 项通过）。限制：Word 留白检测/自动补写目前只在 v2 框架提供，标准 legacy 流程无该阶段；真实 E2E 为默认纵向单栏，双栏参数由定向测试覆盖。

## 4. 移植注意事项

- **`openxmlhelper` 二进制**：不提交 git（`.gitignore` 排除 `server/vendor/openxml-tools/`、`server/vendor/mutool/`）；由测试机 `/opt/yibiao-headless/openxmlhelper` 源码用 `.NET 10 SDK` 编译 Linux x64 自包含二进制，再拷入 `/opt/yibiao-web/server/vendor/openxml-tools/openxmlhelper` 并重建 server 镜像。
- 重编前先同步桌面源码到最新提交；测试机 `/opt/yibiao-headless/openxmlhelper-4ddb` 为 `4ddb5895` 源码（`/opt/yibiao-headless/openxmlhelper` 为旧 `7ab53e03` 时点备份）。
- `extract-chapters` 请求字段为 camelCase（`startBlock`/`endBlock`/`source`/`sourceTitle`），`chapters.json` 输出为蛇形（`start_block`/`end_block`/`orientation`）。
- 测试机 rsync 同步需加 `--exclude deploy/docker/.env`，避免删除 `.env` 导致 `JWT_SECRET is required`。
- 镜像构建使用本机代理 `HTTP_PROXY=http://192.168.88.123:7890 HTTPS_PROXY=http://192.168.88.123:7890 NO_PROXY=localhost,127.0.0.1,postgres,server,web`；apt 源已改 `mirrors.pku.edu.cn`。
