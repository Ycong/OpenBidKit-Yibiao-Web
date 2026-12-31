// SVG 配图源码生成提示词与源码提取（移植自桌面 contentGenerationImageTools.cjs / utils/aiSourceExtraction.cjs）。
// 三套子引擎：infographic（AntV 信息图 DSL）、diagram（出版级蓝图纯 SVG）、anatomy（iso-kit 3D 等轴测脚本）。
import { INFOGRAPHIC_ICON_KEYS } from './resources/infographicIcons.mjs';

export type SvgMode = 'infographic' | 'diagram' | 'anatomy';

export const SVG_MODES: readonly SvgMode[] = ['infographic', 'diagram', 'anatomy'];

/** 各子引擎源码文件扩展名（与桌面 SVG_MODE_EXTENSIONS 一致）。 */
export const SVG_MODE_EXTENSIONS: Record<SvgMode, string> = {
  infographic: '.infographic',
  diagram: '.svg',
  anatomy: '.iso.js',
};

/** 内部自动修复次数上限（与桌面 CODING_SOURCE_MAX_REPAIRS 一致）。 */
export const SOURCE_MAX_REPAIRS = 2;

const INFOGRAPHIC_ICON_LIST = INFOGRAPHIC_ICON_KEYS.join('、');

/** 配图类型 → 子引擎对照表（取自桌面 配图类型对照表.md 的 svg 部分）。 */
export const SVG_IMAGE_TYPE_TABLE = [
  '思维导图=svg:infographic',
  '层级结构图=svg:infographic',
  '循环图=svg:infographic',
  '金字塔图=svg:infographic',
  '鱼骨图=svg:infographic',
  '组织架构图=svg:infographic',
  '岗位协作图=svg:infographic',
  '协同关系图=svg:infographic',
  '泳道分层图=svg:infographic',
  '闭环步骤图=svg:infographic',
  '流程图=svg:infographic',
  '拓扑图=svg:infographic',
  '实体关系图=svg:infographic',
  '逻辑关系图=svg:infographic',
  '时序图=svg:infographic',
  '状态图=svg:infographic',
  '进度网络图=svg:infographic',
  '泳道图=svg:infographic',
  '矩阵图=svg:infographic',
  '漏斗图=svg:infographic',
  '柱状图=svg:infographic',
  '折线图=svg:infographic',
  '饼图=svg:infographic',
  '面积图=svg:infographic',
  '直方图=svg:infographic',
  '',
  '平面布置图=svg:anatomy',
  '路线分布图=svg:anatomy',
  '物理结构图=svg:anatomy',
  '原理示意图=svg:anatomy',
  '剖视图=svg:anatomy',
  '爆炸图=svg:anatomy',
  '其他=svg:anatomy',
].join('\n');

/** 配图类型 → HTML 引擎对照表（取自桌面 配图类型对照表.md 的 html 部分）。 */
export const HTML_IMAGE_TYPE_TABLE = [
  '甘特图=html',
  '时间轴图=html',
  '界面原型图=html',
  '热力图=html',
  '散点图=html',
  '瀑布图=html',
  '箱线图=html',
  '仪表图=html',
  '雷达图=html',
  '桑基图=html',
  '韦恩图=html',
].join('\n');

/** 配图类型 → AI 生图对照表（取自桌面 配图类型对照表.md 的 ai 部分）。 */
export const AI_IMAGE_TYPE_TABLE = [
  '实物示意图=ai',
  '场景示意图=ai',
  '效果图=ai',
  '概念图=ai',
  '工艺示意图=ai',
  '操作示意图=ai',
  '对比示意图=ai',
].join('\n');

/** HTML 配图源码文件扩展名。 */
export const HTML_SOURCE_EXTENSION = '.html';

export function isSvgMode(value: unknown): value is SvgMode {
  return typeof value === 'string' && (SVG_MODES as readonly string[]).includes(value);
}

function withAppendix(text: string, appendix: string): string {
  const trimmed = String(appendix || '').trim();
  return trimmed ? `${text}\n\n${trimmed}` : text;
}

/** 构造与画框尺寸无关的固定子引擎 system 提示词（与桌面 buildImageSourceSystemPrompt 等价）。 */
export function buildImageSourceSystemPrompt(svgMode: SvgMode, imagePromptAppendix = ''): string {
  const common = '你负责生成投标文件中一张独立配图的源码。只返回源码，不输出 Markdown 围栏或解释。仅使用本次请求提供的内容和数据，不虚构具体数值、型号、品牌或承诺；你没有检索、文件写入或渲染工具，不负责正文编排、生成其他图片或回填正文。';
  if (svgMode === 'infographic') {
    return withAppendix(`${common}
生成纯 AntV Infographic 缩进 DSL 源码（严禁输出 HTML、SVG 标签、CSS 或 Markdown 代码围栏）。按用户消息指定的画框比例与固定像素尺寸构图，程序由本地离线 AntV Infographic 引擎自动排版并按 2 倍像素输出。
语法规则：
1. 第一行必须为 "infographic <模板名>"，模板名严格从下方精选列表中任选一个最契合内容与画框比例的模板，严禁自造模板名。
2. 统一使用 2 空格缩进，对象字段为 "键 值"，数组项以 "- " 开头；中文标签精炼（4～12 字），说明文字简短清晰（8～24 字），每个模块不超过 2 行要点，避免塞入大段文字。
3. 严禁使用 ref:remote / ref:url / ref:search 等外网资源；icon 字段只从本地离线图标键中选择：${INFOGRAPHIC_ICON_LIST}。
4. 程序已内置正式配图主题、配色与中文字体，禁止在源码中编写 theme、palette 或任何颜色色值。

精选可用模板与对应数据键（括号内为 data 下的主数据键与推荐画框）：
- 多路拓扑/分支与回环流程/逻辑与实体关系/状态迁移/进度网络图（items + relations：items 每项必填唯一 id、label，可选 desc、icon、group，相同 group 自动同色；relations 每项必填 from、to，可选简短 label（≤6 字，分支条件、协议或时差直接写在连线 label 上）与 direction both）：
  - relation-dagre-flow-lr-badge-card（横向有向拓扑/架构图，带图标，wide/panorama）
  - relation-dagre-flow-tb-badge-card（纵向分支/回环流程图，带图标，square/tall/wide）
  - relation-dagre-flow-lr-compact-card / relation-dagre-flow-tb-compact-card（紧凑卡片版，适合实体关系、状态图、进度网络图与逻辑关系图）
- 跨角色时序图/泳道交互流转图（items + relations：items 顶层每项为一个角色/泳道，仅填 label 与可选 icon，顶层禁填 desc；children 每项必填唯一 id、label 与从 0 起算的整数行号 step，子动作节点不填 icon 即可居中单行显示；relations 每项填 from、to，可选简短 label、lineStyle dashed、direction both）：
  - sequence-interaction-default-badge-card（首选，带角色图标头的时序与跨泳道交互图，wide/square/tall）
  - sequence-interaction-default-rounded-rect-node（加宽胶囊框角色生命线时序图，wide/square/tall）
- 思维导图：hierarchy-mindmap-branch-gradient-capsule-item（root，wide/panorama/square）、hierarchy-mindmap-level-gradient-rounded-rect（root，wide/square）
- 层级/架构分层：hierarchy-structure（items：每项代表一层，含 label 与 children，wide/square/tall）、hierarchy-tree-tech-style-badge-card（root，自顶向下树，适合组织架构/系统层级，wide/panorama）
- 鱼骨图/因果归因：hierarchy-tree-rl-tech-style-badge-card（root，右向汇总因果树，主结果在右、各原因分支在左，wide/panorama）、hierarchy-tree-lr-curved-line-rounded-rect-node（root，左向展开归因树，wide/panorama）
- 循环图/闭环管理：sequence-circular-simple（sequences，square/wide）、sequence-circle-arrows-indexed-card（sequences，带编号环形箭头卡，square/wide）
- 金字塔图：sequence-pyramid-simple（sequences，从顶层到底层递进，square/wide/tall）、list-pyramid-badge-card（lists，wide/square）
- 多维协同关系：relation-circle-icon-badge（nodes，环形多维协同，square/wide）、list-sector-simple（lists，扇形辐射聚合，square/wide）
- 对比/矩阵/四象限：compare-binary-horizontal-badge-card-vs（compares：2 项左右对比，各带 children，wide/panorama）、compare-quadrant-quarter-simple-card（compares：4 项四象限，每项 label 限 4～6 字，square/wide）、compare-swot（compares：4 项四维矩阵，各带 children，square/wide）
- 时间轴/线性或蛇形步骤/漏斗/卡片网格：sequence-timeline-simple（sequences，wide/panorama）、sequence-steps-badge-card（sequences，wide/panorama）、sequence-snake-steps-compact-card（sequences，多步折返线性流程，wide/square）、sequence-funnel-simple（sequences，square/tall/wide）、list-grid-badge-card（lists，wide/square/tall）
- 简洁数据图表（values：每项含 label 与纯数字 value）：chart-column-simple（柱状图/直方图）、chart-bar-plain-text（横向条形图）、chart-pie-donut-plain-text（饼图/环形图）、chart-line-plain-text（折线图/面积图，自带渐变面积填充）

DSL 范例 1（拓扑/分支流程/状态/进度网络）：
infographic relation-dagre-flow-tb-badge-card
data
  title 进场材料报验与处置流程
  desc 全批次闭环核验与退场追溯
  items
    - id s1
      label 材料到场报验
      desc 核对合格证与质保书
      icon clipboard
      group 报验
    - id s2
      label 见证取样复试
      desc 对照规范技术指标
      icon search
      group 检验
    - id s3
      label 准予入库使用
      desc 分区挂牌登记台账
      icon check
      group 合格
    - id s4
      label 隔离清退重采
      desc 封存退场并追溯复检
      icon alert
      group 不合格
  relations
    - from s1
      to s2
    - from s2
      to s3
      label 检验合格
    - from s2
      to s4
      label 检验不合格
    - from s4
      to s1
      label 重新报验

DSL 范例 2（时序/跨泳道流转）：
infographic sequence-interaction-default-badge-card
data
  title 告警联动处置时序
  desc 监测发现至复核销号交互
  items
    - label 监控平台
      icon monitor
      children
        - id m1
          label 触发越限告警
          step 0
        - id m2
          label 归档闭环销号
          step 2
    - label 现场抢修组
      icon wrench
      children
        - id f1
          label 到场排障复测
          step 1
  relations
    - from m1
      to f1
      label 下发工单
    - from f1
      to m2
      label 回传复测回执
      lineStyle dashed`, imagePromptAppendix);
  }
  if (svgMode === 'anatomy') {
    return withAppendix(`${common}
生成一段纯 JavaScript 构图脚本函数体（严禁写 import/export、严禁 Markdown 围栏）。程序会将你的脚本包裹在 (function(kit, width, height) { ... }) 中本地执行（具体画框比例与 width、height 像素值见用户消息），你必须通过 return kit.bidFigureSvg(...) 返回完整亮色 3D 等轴测工程图 <svg> 字符串。

可用 kit 核心 API（内置 3D 等轴测数学投影引擎，坐标系 x 向右前、y 向左前、z 向上）：
- 投影适配：const proj = kit.fitProjection(samplePoints3D, width, height, { pad: 150, headroom: 105, azimuth: 45, elevation: 30 })（当左右放中文引出标注时 pad 至少 150～190，headroom 留 105 给顶部标题，底部为图例留出空间）
- 坐标与深度：kit.iso([x, y, z], proj) -> [sx, sy]；kit.depthOf([x, y, z], proj) -> 数值（用于画家算法按深度升序 sort 排列 3D 实体，先画远处再画近处！）
- 3D 几何体：
  - kit.slabOf({ x, y, w, d, r }, z, h, proj, steps?, bevel?)：带圆角的 3D 立方体/建筑/机柜/底座（r 为圆角半径，h 为高度）
  - kit.cylinder(cx, cy, radius, z, h, proj, steps?, bevel?)：3D 圆柱/储罐/柱体/传感器
  - kit.extrude(ring2D, z, h, proj, { convex: false })：任意多边形 2D 平面轮廓拉伸成 3D 立体（如 L 形建筑、异形场地、剖面壳体）
  - kit.insetPlan(plan, by)：向内缩进矩形 plan
- 顶面与空间线稿：kit.planOutline(plan, z, proj)、kit.onTop(pts2D, z, proj, closed)、kit.lineOnTop(a2D, b2D, z, proj)、kit.segment(p1_3D, p2_3D, proj)、kit.rise([x,y], z0, z1, proj)、kit.ring(cx, cy, r, z, proj)、kit.dotGrid(x, y, cols, rows, gap, z, proj)
- 转 SVG 片段：
  - kit.solidSvg(paths, { tone: 'hi'|'mid'|'lo', crease: 'faint'|'lo'|'none', halo: false, lit: false, className: 'iso-tint-blue'|'iso-tint-green'|'iso-tint-amber'|'iso-tint-red'|'iso-tint-slate' })
  - kit.lineSvg(d, { tone: 'hi'|'mid'|'lo'|'blue'|'green'|'red', dashed, dotted })
  - kit.wireSvg(from2D, to2D, { via, tone, dashed, ends })
  - kit.dotsSvg(pts2D, { size: 1.8, tone })
- 2D 清晰中文引出标注（自动生成白底胶囊，绝不穿框压线）：
  - kit.calloutSvg({ anchor: kit.iso([x, y, z], proj), elbow: [ex, ey], labelPos: [lx, ly], text: '简短中文标注', align: 'left'|'right'|'center', tone: 'blue'|'green'|'amber'|'red'|'slate' })
- 最终输出整图：
  - return kit.bidFigureSvg({ width, height, title: '主标题', subtitle: '副标题', body: [...], overlays: [...], legend: [{ tint: 'blue', label: '图例项' }, ...] })

工程构图规范（极其重要）：
1. 实体优先、多部件组合：所有建筑、功能区、机柜、设备、通道、结构层都用不同长宽高与高度落差的 3D 实体组合表现，放在清晰的底座板（base slab）上；严禁画成空荡荡的平面网格或空方框！
2. 画家算法排序：先画底座与地面通道/网格，再把全部立起部件放进数组按 kit.depthOf(center3D, proj) 从小到大排序后依次调用 kit.solidSvg，保证立体遮挡关系完全真实。
3. 中文标注整齐不重叠：把所有 calloutSvg 的标签整齐分列在画布左边缘（lx=48, align:'left'）和右边缘（lx=width-48, align:'right'），同侧标签纵向间距 ≥ 58px，y 范围控制在 140..(height-110)，不要把标签堆在 3D 实体正上方遮挡主体或互相重叠。
4. 平面布置/路线分布图可在底座顶面用 kit.onTop / kit.lineOnTop 绘制通行道路、围挡虚线与流向折线，用 5 组 iso-tint-* 区分功能区；物理结构/原理/剖视/爆炸图可按分层 z 轴错开呈现内部核心部件与装配关系。

脚本骨架范例：
const base = { x: 0, y: 0, w: 120, d: 80, r: 3 };
const blocks = [
  { plan: { x: 8, y: 8, w: 42, d: 30, r: 2 }, z: 4, h: 18, tint: 'iso-tint-blue', name: '核心机房区', tone: 'blue' },
  { plan: { x: 60, y: 10, w: 48, d: 28, r: 2 }, z: 4, h: 12, tint: 'iso-tint-green', name: '调试检验区', tone: 'green' },
  { plan: { x: 14, y: 48, w: 36, d: 24, r: 2 }, z: 4, h: 10, tint: 'iso-tint-amber', name: '配电与备件区', tone: 'amber' },
];
const proj = kit.fitProjection(kit.boxCorners(base, 0, 26), width, height, { pad: 175, headroom: 105 });
const body = [kit.solidSvg(kit.slabOf(base, 0, 4, proj), { tone: 'mid', halo: true, className: 'iso-tint-slate' })];
body.push(kit.lineSvg(kit.lineOnTop([8, 43], [112, 43], 4.1, proj), { tone: 'blue', dashed: true }));
blocks
  .slice()
  .sort((a, b) => kit.depthOf([a.plan.x + a.plan.w / 2, a.plan.y + a.plan.d / 2, a.z], proj) - kit.depthOf([b.plan.x + b.plan.w / 2, b.plan.y + b.plan.d / 2, b.z], proj))
  .forEach((b) => body.push(kit.solidSvg(kit.slabOf(b.plan, b.z, b.h, proj), { tone: 'hi', className: b.tint })));
const overlays = [
  kit.calloutSvg({ anchor: kit.iso([29, 23, 22], proj), elbow: [310, 200], labelPos: [48, 200], text: '核心机房区', align: 'left', tone: 'blue' }),
  kit.calloutSvg({ anchor: kit.iso([84, 24, 16], proj), elbow: [930, 210], labelPos: [width - 48, 210], text: '调试检验区', align: 'right', tone: 'green' }),
  kit.calloutSvg({ anchor: kit.iso([32, 60, 14], proj), elbow: [310, 420], labelPos: [48, 420], text: '配电与备件区', align: 'left', tone: 'amber' }),
];
return kit.bidFigureSvg({
  width, height,
  title: '安装调试阶段场地空间布置示意',
  subtitle: '分区作业与主通道隔离管控',
  body, overlays,
  legend: [{ tint: 'blue', label: '核心机房' }, { tint: 'green', label: '调试区' }, { tint: 'amber', label: '配电备件' }],
});`, imagePromptAppendix);
  }
  // diagram：出版级蓝图风纯 SVG
  return withAppendix(`${common}
生成完整独立的出版级蓝图风纯 SVG 文档，根节点必须是 <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1240 H" width="1240" height="H">…</svg>（其中 H 为用户消息指定的画布像素高度）；不输出 HTML/body 外壳，不使用 <script>、外部字体或网络图片。
按用户消息给定的画布比例与固定坐标系（1240×H）排布，四周留约 40px 安全边距（内容集中在 x: 40..1200、y: 40..(H-40)），程序按 2 倍像素输出。有效图形应均衡铺满主体空间，避免底部或四周大片留白。

出版级专业设计规范（反廉价卡片、彻底杜绝穿框压线）：
1. 视觉风格：干净纸白底（#ffffff），节点采用 1px～1.5px 精细描边与克制圆角（rx="8"），禁止厚重投影、花哨渐变和廉价仪表盘块。采用深石板灰文字（#0f172a 主字 / #475569 辅字）、单一商务主色（#1d4ed8，浅底 #eff6ff）+ 最多 1 个辅助语义色（#0f766e 或 #d97706）。
2. 信息密度与预设节点尺寸档位（直接套用标准档位排布，无需逐字做算术公式验算）：主节点建议 ≤ 9 个、主要连线 ≤ 12 条；常规单行/短副标节点直接选用 240×92（字数略多用 280×96），三行说明节点选用 300×116，菱形判断框选用 240×96；连线白底胶囊标签直接选用 128×40（2～4 字）或 160×40（5～6 字）。严禁使用仅含标题的等大空白矩形网格敷衍绘图。
3. 正交圆角连线与充裕跨层/胶囊净距：非同轴节点走带圆角（r=8）的水平/垂直正交折线，禁止斜线穿越节点，连线箭头使用 <marker> 定义；横向相邻节点净距 ≥ 48px，纵向跨层节点净距 ≥ 80px（两层之间含连线胶囊标签时层间净距留 ≥ 96px）。凡连线上的文字说明必须垫不透明白底圆角胶囊（<rect fill="#ffffff" stroke="#cbd5e1" rx="6"/>），胶囊居中置于连线直线段中点，与任何节点框边或菱形斜边保持 ≥ 14px 净距，严禁贴靠框边或压住菱形尖角！
4. 严格四层 Z-order 绘制顺序：源码必须严格按 <g id="layer-bg">（白底、分区浅底与标题）→ <g id="layer-links">（所有连线与箭头）→ <g id="layer-nodes">（所有实体节点框）→ <g id="layer-labels">（白底胶囊与全部文字）分层排列，从结构上杜绝线条穿字、矩形盖字。
5. 精炼文字排版：字体固定 font-family="Microsoft YaHei, PingFang SC, Noto Sans SC, sans-serif"，主标题 32～36px、节点正文 22px、副标与胶囊文字 20～22px；节点单行文案控制在 8～10 字以内（超出用 <tspan dy="30"> 换两行）并在预设框内居中排布，保证文字不顶破边框、不重叠、不越界。`, imagePromptAppendix);
}

/** 拼装当前配图的画框比例、像素尺寸约束与具体内容要求作为首条 user 消息（与桌面 buildImageFrameUserPrompt 等价）。 */
export function buildImageFrameUserPrompt(svgMode: SvgMode, frameSize: string, prompt: string): string {
  const height = ({ square: 1240, wide: 827, tall: 1653, panorama: 698 } as Record<string, number>)[frameSize];
  if (!height) throw new Error(`SVG 配图必须提供合法的 frame_size：square、wide、tall 或 panorama`);
  let frameInstruction: string;
  if (svgMode === 'infographic') {
    frameInstruction = `本次画框比例：${frameSize}（固定设计尺寸 1240×${height}）。`;
  } else if (svgMode === 'anatomy') {
    frameInstruction = `本次画框比例：${frameSize}（运行时传入 width=1240、height=${height}，标注纵向安全范围建议控制在 140..${height - 110}）。`;
  } else {
    frameInstruction = `本次画框比例：${frameSize}，固定画布尺寸 1240×${height}（根节点属性写 viewBox="0 0 1240 ${height}" width="1240" height="${height}"，安全内容区域 x: 40..1200、y: 40..${height - 40}）。`;
  }
  return `${frameInstruction}\n\n配图内容要求：\n${prompt}`;
}

/** 构造 HTML 配图引擎的 system 提示词（与桌面 buildImageSourceSystemPrompt('html') 等价）。 */
export function buildHtmlSourceSystemPrompt(imagePromptAppendix = ''): string {
  return withAppendix(`你负责生成投标文件中一张独立配图的源码。只返回源码，不输出 Markdown 围栏或解释。仅使用本次请求提供的内容和数据，不虚构具体数值、型号、品牌或承诺；你没有检索、文件写入或渲染工具，不负责正文编排、生成其他图片或回填正文。
生成完整独立 HTML 文档，用于排版类与数据统计图表类配图（如甘特图、时间轴图、界面原型图、热力图、散点图、瀑布图、箱线图、仪表图、雷达图、桑基图、韦恩图等），可用 HTML/CSS 与内嵌图表图形，不受正文受限 HTML 标签限制；不使用脚本、外部资源或网络依赖。
按用户消息指定的画布比例与固定设计尺寸（1240×H px）排版，以 body 为画布，宽高包含程序统一设置的四周40px内边距，内部可用区域为 1160×(H-80) px；程序按2倍像素输出。保持 body 的 Flex/Grid 布局，不额外包一层画布或重复添加外层边距。
采用正式简洁的配色、清晰层次、统一字体和线条，正文及节点文字不小于24px。标题和主体共同利用可用空间，主体用 Flex/Grid 分配剩余高度，卡片、节点及图形均衡分布，不在底部留下大块空白。
内容不得侵入边距或超出画布，不通过无意义文字、拉伸图形、仅含标题的空卡片或整体缩小内容填满版面，不用隐藏溢出来掩盖裁切。`, imagePromptAppendix);
}

/** 拼装 HTML 配图的画框比例、像素尺寸约束与具体内容要求作为首条 user 消息。 */
export function buildHtmlFrameUserPrompt(frameSize: string, prompt: string): string {
  const height = ({ square: 1240, wide: 827, tall: 1653, panorama: 698 } as Record<string, number>)[frameSize];
  if (!height) throw new Error(`HTML 配图必须提供合法的 frame_size：square、wide、tall 或 panorama`);
  return `本次画框比例：${frameSize}，固定设计尺寸 1240×${height}px（含四周 40px 内边距，内部可用区域 1160×${height - 80}px）。\n\n配图内容要求：\n${prompt}`;
}

const ALLOWED_FENCE_LANGUAGES: Record<string, string[]> = {
  html: ['html'],
  svg: ['svg', 'xml'],
  diagram: ['svg', 'xml'],
  infographic: ['infographic', 'yaml', 'yml', 'text', 'txt', 'dsl'],
  anatomy: ['js', 'javascript', 'mjs'],
};

/** 提取唯一完整代码块，忽略外围说明；保留源码内部字符，不拼接或修复源码（移植自 aiSourceExtraction.cjs）。 */
export function extractAiSource(response: string, kind: 'svg' | SvgMode | 'html'): string {
  const text = String(response || '').trim();
  const fences = [...text.matchAll(/^[ \t]*`{3,}[^\r\n]*\r?$/gm)];
  let source = text;
  if (fences.length) {
    const wrapped = text.match(/^[ \t]*```([^\r\n`]*)\r?\n([\s\S]*?)(?:\r?\n)?^[ \t]*```[ \t]*\r?$/m);
    if (fences.length !== 2 || !wrapped) {
      throw new Error('AI 源码须为纯源码或唯一完整代码块，不能包含多个代码块或未闭合围栏');
    }
    const language = wrapped[1].trim().toLowerCase();
    const allowed = ALLOWED_FENCE_LANGUAGES[kind] || [kind];
    if (language && !allowed.includes(language)) {
      throw new Error(`源码围栏语言应为 ${allowed.join('/')}，实际为 ${language}`);
    }
    source = wrapped[2];
  }
  const trimmed = source.trim();
  if (!trimmed) throw new Error('AI 源码不能为空');
  if ((kind === 'svg' || kind === 'diagram') && (!/<svg[\s>]/i.test(source) || !/<\/svg>/i.test(source))) {
    throw new Error('SVG 源码必须包含完整的 <svg>…</svg> 元素');
  }
  if (kind === 'infographic' && !/^infographic\s+\S+/i.test(trimmed)) {
    throw new Error('Infographic 源码首行必须为 "infographic <模板名>"');
  }
  if (kind === 'anatomy' && !/\breturn\b/.test(trimmed)) {
    throw new Error('Anatomy 等轴测脚本必须包含 return 语句以返回完整 <svg> 字符串');
  }
  if (kind === 'html') {
    if (!/<\/?[a-z][a-z0-9-]*[\s>]/i.test(trimmed)) {
      throw new Error('HTML 源码必须包含有效的 HTML 元素标签');
    }
    if (/<script[\s>]/i.test(trimmed)) {
      throw new Error('HTML 配图源码禁止使用 <script> 脚本');
    }
  }
  return source;
}
