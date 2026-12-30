import type { ExportFormatConfig } from '../../shared/types/exportFormat';

// 模板设置页的真实 Word 预览样张。结构与正式导出共用同一套受限 HTML 约定：
// section[data-yb-export-page-template] + h1..h6（可带 data-yb-outline-number）+ 正文/表格。
export const TEMPLATE_PREVIEW_SAMPLE_HTML = [
  '<section data-yb-export-template="true" data-yb-export-page-template="true">',
  '<h1 data-yb-outline-number="1">项目实施方案</h1>',
  '<p>本节展示模板设置在导出文档中的基础排版效果，包括页边距、正文样式、标题层级和表格展示。</p>',
  '<h2 data-yb-outline-number="1.1">总体目标</h2>',
  '<p>围绕项目建设目标，结合招标文件要求，形成可执行、可检查、可交付的技术实施方案。</p>',
  '<h3 data-yb-outline-number="1.1.1">实施安排</h3>',
  '<p>项目团队将按阶段推进需求确认、方案设计、系统实施、联调测试和验收交付等工作。</p>',
  '<h4 data-yb-outline-number="1.1.1.1">需求确认</h4>',
  '<p>明确业务边界、交付范围和关键验收指标，形成统一的实施依据。</p>',
  '<h5 data-yb-outline-number="1.1.1.1.1">资料收集</h5>',
  '<p>整理招标文件、现状资料和接口清单，支撑后续方案细化。</p>',
  '<h6 data-yb-outline-number="1.1.1.1.1.1">记录归档</h6>',
  '<p>按项目阶段整理归档目录、会议纪要、问题闭环记录和验收支撑材料。</p>',
  '<table><thead><tr><th>实施阶段</th><th>主要工作</th><th>交付成果</th></tr></thead><tbody>',
  '<tr><td>需求确认</td><td>梳理业务范围、接口清单和验收指标</td><td>需求确认单</td></tr>',
  '<tr><td>系统实施</td><td>完成部署、配置、联调和试点验证</td><td>实施记录与测试报告</td></tr>',
  '<tr><td>验收交付</td><td>完成培训、文档移交和问题闭环</td><td>验收报告与交付清单</td></tr>',
  '</tbody></table>',
  '<ul><li>所有章节标题与正文样式均按当前模板配置生成。</li><li>页眉、页脚、页码和标题边框与最终导出一致。</li></ul>',
  '</section>',
  '<section data-yb-export-template="true" data-yb-export-page-template="true">',
  '<h1 data-yb-outline-number="2">运维保障方案</h1>',
  '<p>本章展示第二个一级目录，用于预览一级标题另起页、页眉页脚延续和多页排版效果。</p>',
  '<h2 data-yb-outline-number="2.1">监控中心值守</h2>',
  '<p>值守团队按照 7×24 小时轮班机制开展监控、告警确认、事件记录和问题派单。</p>',
  '<h2 data-yb-outline-number="2.2">故障响应机制</h2>',
  '<p>发现系统异常后，按照分级响应流程定位影响范围，组织软件、网络和硬件人员协同处理。</p>',
  '<h2 data-yb-outline-number="2.3">巡检维护计划</h2>',
  '<p>定期检查系统运行状态、设备资源和关键链路，形成巡检记录和问题整改清单。</p>',
  '</section>',
].join('\n');

export interface TemplatePreviewIncrement {
  html: string;
  exportFormat: Record<string, unknown>;
  signature: string;
}

/** 生成一次模板预览请求的最小增量描述；配置未变时 signature 相同，可直接复用上次 docx。 */
export function buildTemplatePreviewIncrement(config: ExportFormatConfig): TemplatePreviewIncrement {
  const html = TEMPLATE_PREVIEW_SAMPLE_HTML;
  const exportFormat = { ...config, template_name: '' } as unknown as Record<string, unknown>;
  return {
    html,
    exportFormat,
    signature: JSON.stringify({ html, exportFormat }),
  };
}
