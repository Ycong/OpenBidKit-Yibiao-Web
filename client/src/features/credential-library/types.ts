// 资信库前端类型（对齐桌面 credential-library/types.ts 与 Web 服务端 credential-library/store.ts）。
import type { PersonnelCertificate } from '../personnel/api/personnel';

export type CredentialTab = 'basic' | 'intro' | 'qualification' | 'employee' | 'project' | 'finance' | 'other' | 'watermark';

export interface CredentialProfile {
  companyName: string;
  unifiedSocialCreditCode: string;
  phone: string;
  email: string;
  legalRepresentative: string;
  registeredCapital: string;
  operatingPeriodStart: string;
  operatingPeriodEnd: string;
  address: string;
  businessScope: string;
  industry: string;
  companyType: string;
  insuredEmployeeCount: string;
  postalCode: string;
  fax: string;
  legalRepresentativeIdNumber: string;
  lastYearEmployeeCount: string;
  lastYearRevenue: string;
  lastYearTotalAssets: string;
  companyIntro: string;
  taxCertificateDate: string;
  taxCertificateNote: string;
  auditReportDate: string;
  auditReportNote: string;
  socialSecurityCertificateDate: string;
  socialSecurityCertificateNote: string;
  bankAccountName: string;
  bankAccountNumber: string;
  bankName: string;
  bankRoutingNumber: string;
  watermarkEnabled: boolean;
  watermarkContent: string;
  createdAt: string;
  updatedAt: string;
}

export const EMPTY_CREDENTIAL_PROFILE: CredentialProfile = {
  companyName: '',
  unifiedSocialCreditCode: '',
  phone: '',
  email: '',
  legalRepresentative: '',
  registeredCapital: '',
  operatingPeriodStart: '',
  operatingPeriodEnd: '',
  address: '',
  businessScope: '',
  industry: '',
  companyType: '',
  insuredEmployeeCount: '',
  postalCode: '',
  fax: '',
  legalRepresentativeIdNumber: '',
  lastYearEmployeeCount: '',
  lastYearRevenue: '',
  lastYearTotalAssets: '',
  companyIntro: '',
  taxCertificateDate: '',
  taxCertificateNote: '',
  auditReportDate: '',
  auditReportNote: '',
  socialSecurityCertificateDate: '',
  socialSecurityCertificateNote: '',
  bankAccountName: '',
  bankAccountNumber: '',
  bankName: '',
  bankRoutingNumber: '',
  watermarkEnabled: false,
  watermarkContent: '',
  createdAt: '',
  updatedAt: '',
};

export interface CredentialCertificate {
  certificateId: string;
  name: string;
  number: string;
  validityMode: '' | 'range' | 'long-term';
  validFrom: string;
  validTo: string;
  notes: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface CredentialEmployee {
  employeeId: string;
  name: string;
  idNumber: string;
  position: string;
  professionalTitle: string;
  gender: string;
  phone: string;
  idValidityMode: '' | 'range' | 'long-term';
  idValidFrom: string;
  idValidTo: string;
  education: string;
  school: string;
  major: string;
  introduction: string;
  department: string;
  notes: string;
  tags: string[];
  certificates: PersonnelCertificate[];
  createdAt: string;
  updatedAt: string;
}

export interface CredentialProject {
  projectId: string;
  projectName: string;
  projectNumber: string;
  customerName: string;
  projectType: '' | 'service' | 'goods' | 'construction';
  projectManager: string;
  contractAmount: string;
  startDate: string;
  endDate: string;
  projectStatus: string;
  introduction: string;
  notes: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface CredentialOtherMaterial {
  materialId: string;
  name: string;
  note: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export type CredentialImageOwnerType = 'profile' | 'certificate' | 'employee' | 'project' | 'other';

export interface CredentialImage {
  imageId: string;
  ownerType: CredentialImageOwnerType;
  ownerId: string;
  fieldKey: string;
  originalName: string;
  fileUrl: string;
  customName: string;
  sortOrder: number;
  createdAt: string;
  fileId: string;
  mimeType: string;
  size: number;
  ext: string;
  assetLibrary?: string;
  assetItemId?: string;
}

export interface CredentialSnapshot {
  profile: CredentialProfile;
  certificates: CredentialCertificate[];
  employees: CredentialEmployee[];
  projects: CredentialProject[];
  otherMaterials: CredentialOtherMaterial[];
  images: CredentialImage[];
}

export interface CredentialImportResult {
  snapshot: CredentialSnapshot;
  fileDeleteFailures: string[];
  counts: {
    certificates: number;
    employees: number;
    projects: number;
    otherMaterials: number;
    images: number;
  };
}

export interface CredentialFactSectionSummary {
  key: '基本信息' | '资质' | '员工' | '业绩';
  label: string;
  count: number;
}

export type CredentialFacts = Record<string, Record<string, string> | Array<Record<string, string>>>;

export interface CredentialFactsResponse {
  facts: CredentialFacts;
  allSections: string[];
  markdown: string;
}

export interface CredentialImageFieldDef {
  fieldKey: string;
  title: string;
}

export const PROFILE_QUALIFICATION_IMAGE_FIELDS: CredentialImageFieldDef[] = [
  { fieldKey: 'businessLicense', title: '营业执照' },
  { fieldKey: 'legalRepresentativeIdEmblem', title: '法定代表人身份证国徽面' },
  { fieldKey: 'legalRepresentativeIdPortrait', title: '法定代表人身份证人像面' },
  { fieldKey: 'legalRepresentativeAuthorization', title: '法定代表人授权委托书' },
  { fieldKey: 'authorizedRepresentativeIdEmblem', title: '授权代表身份证国徽面' },
  { fieldKey: 'authorizedRepresentativeIdPortrait', title: '授权代表身份证人像面' },
  { fieldKey: 'basicDepositAccountInfo', title: '企业基本存款账户信息单' },
  { fieldKey: 'creditChinaReport', title: '信用中国网站企业信用信息报告' },
  { fieldKey: 'governmentProcurementRecord', title: '中国政府采购网严重违法失信行为记录查询截图' },
  { fieldKey: 'enterpriseCreditReport', title: '国家企业信用信息公示系统企业信用信息公示报告' },
  { fieldKey: 'dishonestEnforcementQuery', title: '中国执行信息公开网失信被执行人查询截图' },
];

export const EMPLOYEE_IMAGE_FIELDS: CredentialImageFieldDef[] = [
  { fieldKey: 'employeeSocialSecurity', title: '社保信息' },
  { fieldKey: 'employeeIdEmblem', title: '身份证国徽面' },
  { fieldKey: 'employeeIdPortrait', title: '身份证人像面' },
  { fieldKey: 'laborContract', title: '劳动合同' },
  { fieldKey: 'educationCertificate', title: '学历证书' },
  { fieldKey: 'driverLicense', title: '驾驶证' },
  { fieldKey: 'skillCertificate', title: '技能证书' },
];

export const CERTIFICATE_IMAGE_FIELDS: CredentialImageFieldDef[] = [
  { fieldKey: 'certificateImages', title: '证书图片' },
];

export const PROJECT_IMAGE_FIELDS: CredentialImageFieldDef[] = [
  { fieldKey: 'projectContract', title: '合同' },
  { fieldKey: 'bidWinningNotice', title: '中标通知书' },
  { fieldKey: 'projectAcceptanceCertificate', title: '项目验收证明' },
  { fieldKey: 'paymentInvoice', title: '回款发票' },
];

export const OTHER_IMAGE_FIELDS: CredentialImageFieldDef[] = [
  { fieldKey: 'otherMaterialImages', title: '资料图片' },
];

export const PROJECT_TYPE_LABELS: Record<string, string> = {
  service: '服务',
  goods: '货物',
  construction: '工程',
};
