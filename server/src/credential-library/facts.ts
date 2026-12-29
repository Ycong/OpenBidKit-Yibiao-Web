// 资信库 → 全局事实引用（对齐桌面 globalFactsTaskV2.cjs 的 CREDENTIAL_FACT_FIELDS / buildCredentialFacts）。
// 只取正文可能统一引用的投标人自身事实：企业基本信息、资质、员工、业绩。
// 证件号、联系方式、财务信息、图片不进入全局事实，与桌面保持同一口径。
// 本文件保持纯函数，便于 node:test 直接覆盖。

export const CREDENTIAL_FACT_SECTIONS = ['基本信息', '资质', '员工', '业绩'] as const;
export type CredentialFactSection = (typeof CREDENTIAL_FACT_SECTIONS)[number];

export type CredentialFactScalar = Record<string, string>;
export type CredentialFactValue = CredentialFactScalar | CredentialFactScalar[];
export type CredentialFacts = Partial<Record<CredentialFactSection, CredentialFactValue>>;

export interface CredentialFactsSnapshot {
  profile?: object | null;
  certificates?: object[];
  employees?: object[];
  projects?: object[];
}

export const CREDENTIAL_FACT_SECTION_LABELS: Record<CredentialFactSection, string> = {
  基本信息: '企业基本信息',
  资质: '企业资质证书',
  员工: '员工档案',
  业绩: '项目业绩',
};

function text(value: unknown): string {
  return value == null ? '' : String(value).trim();
}

function formatValidity(record: Record<string, unknown>): string {
  const mode = text(record.validityMode);
  if (mode === 'long-term') return '长期';
  if (mode === 'range') return `${text(record.validFrom) || '未填写'} 至 ${text(record.validTo) || '未填写'}`;
  const validTo = text(record.validTo);
  // 旧公司资质（无桌面结构化字段）仅有到期日：至少保留到期信息，避免已维护的数据丢失。
  return validTo ? `至 ${validTo}` : '';
}

function pickFilled(entries: Array<[string, unknown]>): CredentialFactScalar {
  return Object.fromEntries(entries.map(([key, value]) => [key, text(value)]).filter(([, value]) => value));
}

function certificateToFact(record: Record<string, unknown>): CredentialFactScalar {
  return pickFilled([
    ['名称', record.name],
    ['编号', record.number],
    ['有效期', formatValidity(record)],
  ]);
}

function employeeToFact(record: Record<string, unknown>): CredentialFactScalar {
  return pickFilled([
    ['姓名', record.name],
    ['职务', record.position],
    ['职称', record.professionalTitle],
    ['学历', record.education],
    ['专业', record.major],
    ['人员简介', record.introduction],
  ]);
}

const PROJECT_TYPE_LABELS: Record<string, string> = {
  service: '服务',
  goods: '货物',
  construction: '工程',
};

function projectToFact(record: Record<string, unknown>): CredentialFactScalar {
  const type = text(record.projectType);
  return pickFilled([
    ['项目名称', record.projectName],
    ['客户名称', record.customerName],
    ['项目类型', PROJECT_TYPE_LABELS[type] || type],
    ['项目负责人', record.projectManager],
    ['合同金额', record.contractAmount],
    ['开始日期', record.startDate],
    ['结束日期', record.endDate],
    ['项目介绍', record.introduction],
  ]);
}

function nonEmptyRecords(values: object[] | undefined, mapper: (record: Record<string, unknown>) => CredentialFactScalar): CredentialFactScalar[] {
  return (Array.isArray(values) ? values : [])
    .map((item) => mapper((item || {}) as Record<string, unknown>))
    .filter((item) => Object.keys(item).length > 0);
}

/**
 * 生成只含桌面白名单字段的资信库事实；没有内容的类别整体省略，
 * 全部为空时返回空对象，提示词就不会提及资信库。
 */
export function buildCredentialFacts(snapshot: CredentialFactsSnapshot | null | undefined): CredentialFacts {
  const source = snapshot || {};
  const profile = (source.profile || {}) as Record<string, unknown>;
  const basic = pickFilled([
    ['公司名称', profile.companyName],
    ['法定代表人', profile.legalRepresentative],
    ['地址', profile.address],
    ['所在行业', profile.industry],
    ['公司性质', profile.companyType],
    ['注册资本', profile.registeredCapital],
    ['经营范围', profile.businessScope],
    ['公司介绍', profile.companyIntro],
  ]);
  const certificateList = nonEmptyRecords(source.certificates, certificateToFact);
  const employeeList = nonEmptyRecords(source.employees, employeeToFact);
  const projectList = nonEmptyRecords(source.projects, projectToFact);
  const result: CredentialFacts = {};
  if (Object.keys(basic).length) result.基本信息 = basic;
  if (certificateList.length) result.资质 = certificateList;
  if (employeeList.length) result.员工 = employeeList;
  if (projectList.length) result.业绩 = projectList;
  return result;
}

/**
 * 按前端选择过滤类别；sections 为 undefined/null 时返回全部（桌面默认：有内容就自动带入），
 * 传入空数组表示本次不引用资信库。未知类别忽略，顺序固定为桌面类别顺序。
 */
export function selectCredentialFactSections(facts: CredentialFacts, sections?: string[] | null): CredentialFacts {
  const wanted = sections == null ? null : new Set(sections.map((item) => text(item)));
  const result: CredentialFacts = {};
  for (const section of CREDENTIAL_FACT_SECTIONS) {
    const value = facts[section];
    if (!value) continue;
    if (wanted && !wanted.has(section)) continue;
    result[section] = value;
  }
  return result;
}

export function hasCredentialFacts(facts: CredentialFacts): boolean {
  return CREDENTIAL_FACT_SECTIONS.some((section) => Boolean(facts[section]));
}

export interface CredentialFactSectionSummary {
  key: CredentialFactSection;
  label: string;
  count: number;
}

/** 前端展示用类别摘要（基本信息按字段数计，其余按记录数计）。 */
export function summarizeCredentialFacts(facts: CredentialFacts): CredentialFactSectionSummary[] {
  return CREDENTIAL_FACT_SECTIONS
    .filter((section) => Boolean(facts[section]))
    .map((section) => {
      const value = facts[section];
      return {
        key: section,
        label: CREDENTIAL_FACT_SECTION_LABELS[section],
        count: Array.isArray(value) ? value.length : Object.keys(value || {}).length,
      };
    });
}

function factLine(scalar: CredentialFactScalar): string {
  return Object.entries(scalar).map(([key, value]) => `${key}：${value}`).join('；');
}

/** 供全局事实编辑页“插入资信库事实”使用：按大项给出可直接粘贴的 Markdown bullet。 */
export function formatCredentialFactsMarkdown(facts: CredentialFacts): string {
  const lines: string[] = [];
  for (const section of CREDENTIAL_FACT_SECTIONS) {
    const value = facts[section];
    if (!value) continue;
    if (Array.isArray(value)) {
      lines.push(`### ${section}`);
      for (const item of value) lines.push(`- ${factLine(item)}`);
    } else {
      lines.push(`### ${section}`);
      lines.push(`- ${factLine(value)}`);
    }
    lines.push('');
  }
  return lines.join('\n').trim();
}

/** 服务端任务提示词注入：沿用桌面把资信库作为 JSON 用户资料的引用方式。 */
export function formatCredentialFactsForPrompt(facts: CredentialFacts): string {
  return [
    '用户资信库（投标人自身资料，只含以下字段；证件号、联系方式、财务信息和图片未提供）：',
    '以下内容是用户已确认的投标人自身事实，涉及投标人名称、人员、资质、业绩时优先采用；不要把资料里没有的具体值写成已确认事实。',
    JSON.stringify(facts, null, 2),
  ].join('\n');
}
