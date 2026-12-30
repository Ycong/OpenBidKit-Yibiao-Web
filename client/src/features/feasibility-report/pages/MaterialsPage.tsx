import { Card, Input, Select, Textarea } from '../../../shared/ui/primitives';
import type { FeasibilityProjectInfo, FeasibilityProjectType } from '../types';
import { DEFAULT_FEASIBILITY_PROJECT_INFO } from '../types';

const SECTION_KICKER = 'inline-flex items-center text-xs font-bold uppercase tracking-[0.18em] text-brand';

interface MaterialsPageProps {
  projectInfo: FeasibilityProjectInfo;
  onProjectInfoChange: (projectInfo: FeasibilityProjectInfo) => void;
}

function MaterialsPage({ projectInfo, onProjectInfoChange }: MaterialsPageProps) {
  const draft = { ...DEFAULT_FEASIBILITY_PROJECT_INFO, ...projectInfo };

  const updateField = <K extends keyof FeasibilityProjectInfo>(key: K, value: FeasibilityProjectInfo[K]) => {
    onProjectInfoChange({ ...draft, [key]: value });
  };

  return (
    <div className="grid h-full min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] gap-4 overflow-hidden">
      <Card className="grid min-h-0 content-start gap-4 overflow-auto px-6 py-[22px]">
        <div>
          <span className={SECTION_KICKER}>STEP 01</span>
          <h3 className="mt-[7px] mb-[5px] text-[24px] tracking-[-0.025em] text-ink">项目资料</h3>
          <p className="m-0 text-ink-secondary">第一阶段只保存已知投资口径，不自动计算 NPV、IRR、回收期等复杂财务指标。下一步可按需补充资料文件，不是必填。</p>
        </div>
        <div className="grid grid-cols-2 gap-x-4 gap-y-3 max-[900px]:grid-cols-1">
          <label className="grid gap-1.5 text-[13px] text-ink-secondary">
            <span>项目名称 *</span>
            <Input value={draft.projectName} onChange={(event) => updateField('projectName', event.target.value)} placeholder="例如：某某产业园一期工程" />
          </label>
          <label className="grid gap-1.5 text-[13px] text-ink-secondary">
            <span>项目类型</span>
            <Select value={draft.projectType} onChange={(event) => updateField('projectType', event.target.value as FeasibilityProjectType)}>
              <option value="government">政府投资项目</option>
              <option value="enterprise">企业投资项目</option>
            </Select>
          </label>
          <label className="grid gap-1.5 text-[13px] text-ink-secondary">
            <span>所属行业</span>
            <Input value={draft.industry} onChange={(event) => updateField('industry', event.target.value)} />
          </label>
          <label className="grid gap-1.5 text-[13px] text-ink-secondary">
            <span>建设单位</span>
            <Input value={draft.constructionUnit} onChange={(event) => updateField('constructionUnit', event.target.value)} />
          </label>
          <label className="grid gap-1.5 text-[13px] text-ink-secondary">
            <span>建设地点</span>
            <Input value={draft.location} onChange={(event) => updateField('location', event.target.value)} />
          </label>
          <label className="grid gap-1.5 text-[13px] text-ink-secondary">
            <span>总投资</span>
            <Input value={draft.totalInvestment} onChange={(event) => updateField('totalInvestment', event.target.value)} placeholder="已知则填写，未知可留空" />
          </label>
          <label className="grid gap-1.5 text-[13px] text-ink-secondary">
            <span>建设期（年）</span>
            <Input value={draft.constructionPeriodYears} onChange={(event) => updateField('constructionPeriodYears', event.target.value)} />
          </label>
          <label className="grid gap-1.5 text-[13px] text-ink-secondary">
            <span>运营期（年）</span>
            <Input value={draft.operationPeriodYears} onChange={(event) => updateField('operationPeriodYears', event.target.value)} />
          </label>
          <label className="col-span-full grid gap-1.5 text-[13px] text-ink-secondary">
            <span>资金来源</span>
            <Input value={draft.fundingSource} onChange={(event) => updateField('fundingSource', event.target.value)} />
          </label>
          <label className="col-span-full grid gap-1.5 text-[13px] text-ink-secondary">
            <span>建设内容与规模</span>
            <Textarea className="resize-y" value={draft.constructionContent} onChange={(event) => updateField('constructionContent', event.target.value)} rows={6} />
          </label>
        </div>
      </Card>
    </div>
  );
}

export default MaterialsPage;
