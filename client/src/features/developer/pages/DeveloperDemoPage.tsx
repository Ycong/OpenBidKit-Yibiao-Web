import type { SectionId } from '../../../shared/types/navigation';
import { PageHeader } from '../../../shared/ui/primitives';
import { pageShell } from '../../../shared/ui/patterns';

type DeveloperDemoSectionId = 'developer-prompt-lab' | 'developer-parser-sandbox' | 'developer-export-preview';

interface DeveloperDemoPageProps {
  sectionId: DeveloperDemoSectionId;
}

interface DeveloperDemoConfig {
  kicker: string;
  title: string;
  description: string;
  accent: string;
  metrics: Array<{ label: string; value: string; detail: string }>;
  steps: Array<{ title: string; text: string }>;
  preview: string[];
}

const demoConfigs: Record<DeveloperDemoSectionId, DeveloperDemoConfig> = {
  'developer-prompt-lab': {
    kicker: 'Prompt Lab',
    title: 'Prompt调试台',
    description: '把 Prompt 版本、变量注入、输出格式和模型反馈集中到同一张观察台，方便定位生成质量波动。',
    accent: '版本化提示词',
    metrics: [
      { label: 'Prompt 片段', value: '18', detail: '系统、任务、格式约束' },
      { label: '变量槽位', value: '42', detail: '招标文件、目录、事实设定' },
      { label: '输出规则', value: '9', detail: 'JSON、Markdown、字数约束' },
    ],
    steps: [
      { title: '选择业务链路', text: '从目录生成、正文生成、查重和废标检查中选择调试目标。' },
      { title: '检查变量注入', text: '对比实际入参、截断策略和敏感字段过滤结果。' },
      { title: '沉淀调试记录', text: '记录模型、温度、输出结构和失败原因，便于复现。' },
    ],
    preview: ['系统 Prompt', '任务 Prompt', '输出 Schema', '模型返回摘要'],
  },
  'developer-parser-sandbox': {
    kicker: 'Parser Sandbox',
    title: '文件解析沙盘',
    description: '用统一视角检查本地解析、MinerU 解析、图片资产导入和 Markdown 清洗结果，降低解析问题排查成本。',
    accent: '解析链路体检',
    metrics: [
      { label: '解析通道', value: '2', detail: '本地解析 / MinerU' },
      { label: '资产批次', value: '7', detail: '图片、表格、附件' },
      { label: '清洗规则', value: '13', detail: '标题、空行、图片引用' },
    ],
    steps: [
      { title: '导入样本文件', text: '选择招标文件、投标文件或历史异常样本。' },
      { title: '对比解析结果', text: '同时查看 Markdown、图片引用、页码和结构化摘要。' },
      { title: '定位异常阶段', text: '把失败点归因到上传、解析、清洗或资产落盘。' },
    ],
    preview: ['原始文件信息', 'Markdown 片段', '图片资产清单', '解析耗时分布'],
  },
  'developer-export-preview': {
    kicker: 'Export Preview',
    title: '导出链路预演',
    description: '预演正文、Markdown、Mermaid 和图片资产进入 Word 导出的完整路径，提前发现样式和资源缺失问题。',
    accent: '导出前检查',
    metrics: [
      { label: '导出目标', value: '3', detail: 'Word、Markdown、图片' },
      { label: '图表转换', value: 'Mermaid', detail: 'Renderer 预览 / Main 转图' },
      { label: '检查项', value: '16', detail: '目录、正文、图片、表格' },
    ],
    steps: [
      { title: '读取权威正文', text: '以 outlineData.outline[*].content 作为导出内容来源。' },
      { title: '转换图表资源', text: '把 Mermaid 和导入图片统一转换为 Word 可用资源。' },
      { title: '输出检查报告', text: '展示缺图、空章节、转换失败和导出耗时。' },
    ],
    preview: ['章节正文', 'Mermaid 图表', '图片资源', '导出进度事件'],
  },
};

export function isDeveloperDemoSection(sectionId: SectionId): sectionId is DeveloperDemoSectionId {
  return sectionId === 'developer-prompt-lab' || sectionId === 'developer-parser-sandbox' || sectionId === 'developer-export-preview';
}

const SECTION_TITLE = 'flex items-center gap-3 px-5 py-5 min-[861px]:px-9';
const SECTION_TITLE_BAR = 'h-6 w-1 shrink-0 rounded-full bg-brand';
const PANEL = 'min-w-0 rounded-lg border border-line bg-surface p-6 shadow-[0_1px_2px_rgba(15,23,42,0.04)] max-[860px]:px-5 max-[860px]:py-[22px]';

function DeveloperDemoPage({ sectionId }: DeveloperDemoPageProps) {
  const config = demoConfigs[sectionId];

  return (
    <div className={`${pageShell} h-full min-h-0 overflow-hidden max-[1100px]:overflow-auto`}>
      <PageHeader title={config.title} subtitle={config.description} />
      <section className="grid grid-cols-[minmax(0,1fr)_minmax(240px,340px)] gap-6 overflow-hidden rounded-lg border border-line bg-surface p-8 shadow-[0_1px_2px_rgba(15,23,42,0.04)] max-[1100px]:grid-cols-1 max-[860px]:px-5 max-[860px]:py-[22px]">
        <div className="grid min-h-[190px] content-end gap-2.5 rounded-lg bg-surface p-6 text-ink shadow-lg">
          <span className="text-ink-secondary">演示入口</span>
          <strong className="text-[26px] font-semibold leading-[1.25]">{config.accent}</strong>
          <small className="text-xs text-ink-secondary">用于观察二级菜单页跳转后的页面承载效果。</small>
        </div>
      </section>

      <div className="grid min-h-0 grid-cols-[minmax(280px,0.85fr)_minmax(340px,1fr)_minmax(260px,0.72fr)] gap-[18px] overflow-auto max-[1100px]:grid-cols-1">
        <section className={PANEL}>
          <div className={SECTION_TITLE}>
            <span className={SECTION_TITLE_BAR} aria-hidden="true" />
            <strong className="text-[22px] font-semibold leading-[1.2] text-ink">调试指标</strong>
          </div>
          <div className="mt-[18px] grid gap-3">
            {config.metrics.map((metric) => (
              <article key={metric.label} className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1.5 rounded-lg border border-line bg-surface p-4">
                <span className="text-ink-secondary">{metric.label}</span>
                <strong className="row-span-2 text-[28px] leading-none text-brand">{metric.value}</strong>
                <small className="text-ink-secondary">{metric.detail}</small>
              </article>
            ))}
          </div>
        </section>

        <section className={PANEL}>
          <div className={SECTION_TITLE}>
            <span className={SECTION_TITLE_BAR} aria-hidden="true" />
            <strong className="text-[22px] font-semibold leading-[1.2] text-ink">预期流程</strong>
          </div>
          <div className="mt-[18px] grid gap-3">
            {config.steps.map((step, index) => (
              <article key={step.title} className="grid grid-cols-[46px_minmax(0,1fr)] gap-3.5 rounded-lg border border-line bg-surface p-4">
                <span className="grid h-[42px] w-[42px] place-items-center rounded-lg bg-surface font-black text-ink">{String(index + 1).padStart(2, '0')}</span>
                <div>
                  <strong className="text-ink">{step.title}</strong>
                  <p className="mt-1.5 text-[13px] leading-[1.7] text-ink-secondary">{step.text}</p>
                </div>
              </article>
            ))}
          </div>
        </section>

        <aside className={`${PANEL} flex flex-col`}>
          <div className={SECTION_TITLE}>
            <span className={SECTION_TITLE_BAR} aria-hidden="true" />
            <strong className="text-[22px] font-semibold leading-[1.2] text-ink">结果预览</strong>
          </div>
          <div className="mt-[18px] grid gap-3">
            {config.preview.map((item) => (
              <span key={item} className="rounded-lg border border-line bg-surface px-4 py-3.5 text-ink-secondary">{item}</span>
            ))}
          </div>
          <p className="mt-auto pt-[18px] leading-[1.7] text-ink-secondary">此页当前只用于二级菜单效果演示，不接入真实业务执行。</p>
        </aside>
      </div>
    </div>
  );
}

export default DeveloperDemoPage;
