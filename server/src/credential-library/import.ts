// 资信库测试数据导入的纯校验逻辑（对齐桌面 credentialLibraryService.cjs 的
// readTestImportConfig / normalizeImportImages / normalizeImportEntity / normalizeTestImportData）。
// Web 无法选择本地文件夹：调用方把 credential-library.json 与图片文件一起 multipart 上传，
// 这里的 relativePath 作为图片的上传文件名/相对路径键保存，由存储层匹配实际字节。
import path from 'node:path';

export const SUPPORTED_CREDENTIAL_IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif']);

export const CREDENTIAL_RECORD_TYPES = ['certificate', 'employee', 'project', 'other'] as const;
export type CredentialRecordType = (typeof CREDENTIAL_RECORD_TYPES)[number];

export const CREDENTIAL_PROFILE_IMPORT_FIELDS = [
  'companyName', 'unifiedSocialCreditCode', 'phone', 'email', 'legalRepresentative',
  'registeredCapital', 'operatingPeriodStart', 'operatingPeriodEnd', 'address', 'businessScope',
  'industry', 'companyType', 'insuredEmployeeCount', 'postalCode', 'fax',
  'legalRepresentativeIdNumber', 'lastYearEmployeeCount', 'lastYearRevenue', 'lastYearTotalAssets',
  'companyIntro', 'taxCertificateDate', 'taxCertificateNote', 'auditReportDate', 'auditReportNote',
  'socialSecurityCertificateDate', 'socialSecurityCertificateNote', 'bankAccountName',
  'bankAccountNumber', 'bankName', 'bankRoutingNumber', 'watermarkEnabled', 'watermarkContent',
] as const;

export const CREDENTIAL_RECORD_IMPORT_FIELDS: Record<CredentialRecordType, readonly string[]> = {
  certificate: ['name', 'number', 'validityMode', 'validFrom', 'validTo'],
  employee: [
    'name', 'idNumber', 'position', 'professionalTitle', 'gender', 'phone',
    'idValidityMode', 'idValidFrom', 'idValidTo', 'education', 'school', 'major', 'introduction',
  ],
  project: [
    'projectName', 'projectNumber', 'customerName', 'projectType', 'projectManager',
    'contractAmount', 'startDate', 'endDate', 'projectStatus', 'introduction',
  ],
  other: ['name', 'note'],
};

export const CREDENTIAL_IMAGE_FIELD_KEYS: Record<'profile' | CredentialRecordType, readonly string[]> = {
  profile: [
    'officeEnvironment', 'businessLicense', 'legalRepresentativeIdEmblem', 'legalRepresentativeIdPortrait',
    'legalRepresentativeAuthorization', 'authorizedRepresentativeIdEmblem', 'authorizedRepresentativeIdPortrait',
    'basicDepositAccountInfo', 'creditChinaReport', 'governmentProcurementRecord', 'enterpriseCreditReport',
    'dishonestEnforcementQuery', 'taxCertificate', 'auditReport', 'socialSecurityCertificate',
    'bankAccountLicense',
  ],
  certificate: ['certificateImages'],
  employee: [
    'employeeSocialSecurity', 'employeeIdEmblem', 'employeeIdPortrait', 'laborContract',
    'educationCertificate', 'driverLicense', 'skillCertificate',
  ],
  project: ['projectContract', 'bidWinningNotice', 'projectAcceptanceCertificate', 'paymentInvoice'],
  other: ['otherMaterialImages'],
};

export interface CredentialImportImageRef {
  fieldKey: string;
  relativePath: string;
  customName: string;
}

export interface CredentialImportEntity {
  record: Record<string, unknown>;
  images: CredentialImportImageRef[];
}

export interface CredentialImportData {
  profile: CredentialImportEntity;
  certificates: CredentialImportEntity[];
  employees: CredentialImportEntity[];
  projects: CredentialImportEntity[];
  otherMaterials: CredentialImportEntity[];
}

function text(value: unknown): string {
  return value == null ? '' : String(value);
}

function plainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeImportImages(
  imageGroups: unknown,
  ownerType: 'profile' | CredentialRecordType,
  label: string,
): CredentialImportImageRef[] {
  if (imageGroups === undefined) return [];
  if (!plainObject(imageGroups)) throw new Error(`${label}.images 必须是对象`);
  const allowed = new Set(CREDENTIAL_IMAGE_FIELD_KEYS[ownerType]);
  const additions: CredentialImportImageRef[] = [];
  for (const [fieldKey, entries] of Object.entries(imageGroups)) {
    if (!allowed.has(fieldKey)) throw new Error(`${label}.images 包含未知图片栏目：${fieldKey}`);
    if (!Array.isArray(entries)) throw new Error(`${label}.images.${fieldKey} 必须是数组`);
    entries.forEach((entry, index) => {
      const itemLabel = `${label}.images.${fieldKey}[${index}]`;
      if (typeof entry !== 'string' && !plainObject(entry)) {
        throw new Error(`${itemLabel} 必须是相对路径或图片对象`);
      }
      if (typeof entry !== 'string') {
        const unknownKey = Object.keys(entry).find((key) => !['path', 'customName'].includes(key));
        if (unknownKey) throw new Error(`${itemLabel} 包含未知字段：${unknownKey}`);
      }
      const rawPath = text(typeof entry === 'string' ? entry : entry.path).trim();
      if (!rawPath || path.isAbsolute(rawPath)) throw new Error(`${itemLabel} 必须填写文件夹内的相对路径`);
      const normalizedPath = rawPath.replace(/\\/g, '/');
      if (normalizedPath.split('/').some((part) => part === '..')) {
        throw new Error(`${itemLabel} 不能指向所选文件夹之外`);
      }
      const extension = path.extname(normalizedPath).toLowerCase();
      if (!SUPPORTED_CREDENTIAL_IMAGE_EXTENSIONS.has(extension)) {
        throw new Error(`${itemLabel} 不是支持的图片格式`);
      }
      additions.push({
        fieldKey,
        relativePath: normalizedPath,
        customName: text(typeof entry === 'string' ? '' : entry.customName),
      });
    });
  }
  return additions;
}

function normalizeImportEntity(
  value: unknown,
  ownerType: 'profile' | CredentialRecordType,
  label: string,
  allowedFields: readonly string[],
): CredentialImportEntity {
  if (!plainObject(value)) throw new Error(`${label} 必须是对象`);
  const allowedKeys = new Set([...allowedFields, 'images']);
  const unknownKey = Object.keys(value).find((key) => !allowedKeys.has(key));
  if (unknownKey) throw new Error(`${label} 包含未知字段：${unknownKey}`);
  const record = Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'images'));
  return { record, images: normalizeImportImages(value.images, ownerType, label) };
}

/** 校验并规范化 credential-library.json 内容；结构与桌面测试数据文件一致。 */
export function normalizeCredentialImportConfig(config: unknown): CredentialImportData {
  if (!plainObject(config)) throw new Error('根节点必须是对象');
  const allowedRootKeys = new Set(['profile', 'certificates', 'employees', 'projects', 'otherMaterials']);
  const unknownRootKey = Object.keys(config).find((key) => !allowedRootKeys.has(key));
  if (unknownRootKey) throw new Error(`存在未知根字段：${unknownRootKey}`);
  const profile = normalizeImportEntity(
    config.profile || {},
    'profile',
    'profile',
    CREDENTIAL_PROFILE_IMPORT_FIELDS,
  );
  if (Object.prototype.hasOwnProperty.call(profile.record, 'watermarkEnabled')
    && typeof profile.record.watermarkEnabled !== 'boolean') {
    throw new Error('profile.watermarkEnabled 必须是 true 或 false');
  }
  const listConfigs: Array<[
    'certificates' | 'employees' | 'projects' | 'otherMaterials',
    CredentialRecordType,
    string,
  ]> = [
    ['certificates', 'certificate', '其他证书'],
    ['employees', 'employee', '员工'],
    ['projects', 'project', '业绩'],
    ['otherMaterials', 'other', '其他资料'],
  ];
  const data: CredentialImportData = {
    profile,
    certificates: [],
    employees: [],
    projects: [],
    otherMaterials: [],
  };
  for (const [property, ownerType, label] of listConfigs) {
    const values = config[property] === undefined ? [] : config[property];
    if (!Array.isArray(values)) throw new Error(`${property} 必须是数组`);
    data[property] = values.map((value, index) => normalizeImportEntity(
      value,
      ownerType,
      `${label}[${index}]`,
      CREDENTIAL_RECORD_IMPORT_FIELDS[ownerType],
    ));
  }
  for (const [index, item] of data.certificates.entries()) {
    const mode = text(item.record.validityMode);
    if (!['', 'range', 'long-term'].includes(mode)) throw new Error(`其他证书[${index}].validityMode 无效`);
    if (mode !== 'range') Object.assign(item.record, { validFrom: '', validTo: '' });
  }
  for (const [index, item] of data.employees.entries()) {
    const mode = text(item.record.idValidityMode);
    if (!['', 'range', 'long-term'].includes(mode)) throw new Error(`员工[${index}].idValidityMode 无效`);
    if (mode !== 'range') Object.assign(item.record, { idValidFrom: '', idValidTo: '' });
  }
  for (const [index, item] of data.projects.entries()) {
    if (!['', 'service', 'goods', 'construction'].includes(text(item.record.projectType))) {
      throw new Error(`业绩[${index}].projectType 无效`);
    }
  }
  return data;
}
