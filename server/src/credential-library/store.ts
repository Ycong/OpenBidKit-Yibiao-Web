// 资信库存储层（公司共享，无 userId 隔离）。
// 持久化复用：证书（company）→ asset_items；业绩（project）/其他资料（other）→ asset_items；
// 员工 → personnel_profiles + personnel_certificates；企业档案 → credential_profile（单例 id=1）；
// 企业档案/员工分类图片 → credential_images（证书/业绩/其他图片仍在 asset_items.files 中带 fieldKey 元数据）。
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { PrismaClient, Prisma } from '@prisma/client';
import {
  createAssetLibraryStore,
  type AssetFileMeta,
  type AssetItem,
} from '../asset-library/store';
import { createPersonnelStore, type PersonnelProfile } from '../personnel/store';
import { mimeFor, persistUploaded, type UploadedFile } from '../asset-library/multipart';
import {
  getAssetFilePath,
  getAssetItemDir,
  getCredentialImageFile,
  getPersonnelProfileDir,
} from '../document/paths';
import {
  CREDENTIAL_IMAGE_FIELD_KEYS,
  normalizeCredentialImportConfig,
  SUPPORTED_CREDENTIAL_IMAGE_EXTENSIONS,
  type CredentialImportImageRef,
} from './import';

export const CREDENTIAL_IMAGE_FIELD_LABELS: Record<string, string> = {
  officeEnvironment: '办公环境',
  businessLicense: '营业执照',
  legalRepresentativeIdEmblem: '法定代表人身份证国徽面',
  legalRepresentativeIdPortrait: '法定代表人身份证人像面',
  legalRepresentativeAuthorization: '法定代表人授权委托书',
  authorizedRepresentativeIdEmblem: '授权代表身份证国徽面',
  authorizedRepresentativeIdPortrait: '授权代表身份证人像面',
  basicDepositAccountInfo: '企业基本存款账户信息单',
  creditChinaReport: '信用中国网站企业信用信息报告',
  governmentProcurementRecord: '中国政府采购网严重违法失信行为记录查询截图',
  enterpriseCreditReport: '国家企业信用信息公示系统企业信用信息公示报告',
  dishonestEnforcementQuery: '中国执行信息公开网失信被执行人查询截图',
  certificateImages: '证书图片',
  employeeSocialSecurity: '社保信息',
  employeeIdEmblem: '身份证国徽面',
  employeeIdPortrait: '身份证人像面',
  laborContract: '劳动合同',
  educationCertificate: '学历证书',
  driverLicense: '驾驶证',
  skillCertificate: '技能证书',
  projectContract: '合同',
  bidWinningNotice: '中标通知书',
  projectAcceptanceCertificate: '项目验收证明',
  paymentInvoice: '回款发票',
  taxCertificate: '纳税证明',
  auditReport: '财务审计报告',
  socialSecurityCertificate: '社保缴纳证明',
  bankAccountLicense: '开户许可证',
  otherMaterialImages: '资料图片',
};

export const CREDENTIAL_PROFILE_STRING_FIELDS = [
  'companyName', 'unifiedSocialCreditCode', 'phone', 'email', 'legalRepresentative',
  'registeredCapital', 'operatingPeriodStart', 'operatingPeriodEnd', 'address', 'businessScope',
  'industry', 'companyType', 'insuredEmployeeCount', 'postalCode', 'fax',
  'legalRepresentativeIdNumber', 'lastYearEmployeeCount', 'lastYearRevenue', 'lastYearTotalAssets',
  'companyIntro', 'taxCertificateDate', 'taxCertificateNote', 'auditReportDate', 'auditReportNote',
  'socialSecurityCertificateDate', 'socialSecurityCertificateNote', 'bankAccountName',
  'bankAccountNumber', 'bankName', 'bankRoutingNumber', 'watermarkContent',
] as const;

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

export interface CredentialCertificateRecord {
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

export interface CredentialEmployeeRecord {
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
  certificates: PersonnelProfile['certificates'];
  createdAt: string;
  updatedAt: string;
}

export interface CredentialProjectRecord {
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

export interface CredentialOtherMaterialRecord {
  materialId: string;
  name: string;
  note: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export type CredentialImageOwnerType = 'profile' | 'certificate' | 'employee' | 'project' | 'other';

export interface CredentialImageRecord {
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
  /** 仅 asset-backed 图片：来源资产库与实际资产条目 id（CredentialImage 为空）。 */
  assetLibrary?: string;
  assetItemId?: string;
}

export interface CredentialSnapshot {
  profile: CredentialProfile;
  certificates: CredentialCertificateRecord[];
  employees: CredentialEmployeeRecord[];
  projects: CredentialProjectRecord[];
  otherMaterials: CredentialOtherMaterialRecord[];
  images: CredentialImageRecord[];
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

function text(value: unknown): string {
  return value == null ? '' : String(value);
}

function cleanTags(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => text(item).trim()).filter(Boolean);
  return text(value).split(',').map((item) => item.trim()).filter(Boolean);
}

function dateSlice(value: string | null | undefined): string {
  return value ? String(value).slice(0, 10) : '';
}

function dateValue(value: unknown): string | null {
  const raw = text(value).trim();
  if (!raw) return null;
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T00:00:00.000Z` : raw;
}

export function emptyCredentialProfile(): CredentialProfile {
  const base = Object.fromEntries(CREDENTIAL_PROFILE_STRING_FIELDS.map((field) => [field, ''])) as Record<string, string>;
  return {
    ...(base as unknown as CredentialProfile),
    watermarkEnabled: false,
    createdAt: '',
    updatedAt: '',
  };
}

function profileFromRow(row: Prisma.CredentialProfileGetPayload<object> | null): CredentialProfile {
  if (!row) return emptyCredentialProfile();
  const result = {
    ...emptyCredentialProfile(),
    watermarkEnabled: Boolean(row.watermarkEnabled),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  } as Record<string, unknown>;
  for (const field of CREDENTIAL_PROFILE_STRING_FIELDS) {
    result[field] = text((row as unknown as Record<string, unknown>)[field]);
  }
  return result as unknown as CredentialProfile;
}

function certificateFromItem(item: AssetItem): CredentialCertificateRecord {
  const details = item.details || {};
  const modeText = text(details.validityMode);
  // 公司资质库页面仍可修改到期日；以 expiryDate 为准，旧记录没有结构化字段时也靠它兜底。
  const validTo = dateSlice(item.expiryDate) || text(details.validTo);
  const validityMode: CredentialCertificateRecord['validityMode'] =
    modeText === 'long-term' || modeText === 'range' ? modeText : (validTo ? 'range' : '');
  return {
    certificateId: item.id,
    name: item.name,
    number: text(details.number),
    validityMode,
    validFrom: text(details.validFrom),
    validTo: validityMode === 'range' ? validTo : '',
    notes: item.notes,
    tags: item.tags,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

function projectFromItem(item: AssetItem): CredentialProjectRecord {
  const details = item.details || {};
  const type = text(details.projectType);
  return {
    projectId: item.id,
    projectName: item.name,
    projectNumber: text(details.projectNumber),
    customerName: text(details.customerName),
    projectType: type === 'service' || type === 'goods' || type === 'construction' ? type : '',
    projectManager: text(details.projectManager),
    contractAmount: text(details.contractAmount),
    startDate: text(details.startDate),
    endDate: text(details.endDate),
    projectStatus: text(details.projectStatus),
    introduction: text(details.introduction),
    notes: item.notes,
    tags: item.tags,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

function otherMaterialFromItem(item: AssetItem): CredentialOtherMaterialRecord {
  return {
    materialId: item.id,
    name: item.name,
    note: item.notes,
    tags: item.tags,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

function employeeFromProfile(profile: PersonnelProfile): CredentialEmployeeRecord {
  const mode = text(profile.idValidityMode);
  return {
    employeeId: profile.id,
    name: profile.name,
    idNumber: profile.idNumber,
    position: profile.position,
    professionalTitle: profile.professionalTitle,
    gender: profile.gender,
    phone: profile.phone,
    idValidityMode: mode === 'range' || mode === 'long-term' ? mode : '',
    idValidFrom: profile.idValidFrom,
    idValidTo: profile.idValidTo,
    education: profile.education,
    school: profile.school,
    major: profile.major,
    introduction: profile.introduction,
    department: profile.department,
    notes: profile.notes,
    tags: profile.tags,
    certificates: profile.certificates,
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
  };
}

function defaultAssetFieldKey(library: 'company' | 'project' | 'other'): string {
  if (library === 'company') return 'certificateImages';
  if (library === 'project') return 'projectContract';
  return 'otherMaterialImages';
}

function assetOwnerType(library: 'company' | 'project' | 'other'): CredentialImageOwnerType {
  if (library === 'company') return 'certificate';
  if (library === 'project') return 'project';
  return 'other';
}

function imageFromRow(row: Prisma.CredentialImageGetPayload<object>): CredentialImageRecord {
  return {
    imageId: row.id,
    ownerType: row.ownerType as CredentialImageOwnerType,
    ownerId: row.ownerId,
    fieldKey: row.fieldKey,
    originalName: row.originalName,
    fileUrl: `/credential-library/images/${encodeURIComponent(row.id)}/file`,
    customName: row.customName,
    sortOrder: row.sortOrder,
    createdAt: row.createdAt.toISOString(),
    fileId: row.fileId,
    mimeType: row.mimeType,
    size: row.size,
    ext: row.ext,
  };
}

function imagesFromAssetItem(item: AssetItem, library: 'company' | 'project' | 'other'): CredentialImageRecord[] {
  const ownerType = assetOwnerType(library);
  return (item.files || []).map((file, index) => ({
    imageId: `asset:${library}:${item.id}:${file.fileId}`,
    ownerType,
    ownerId: item.id,
    fieldKey: file.fieldKey || defaultAssetFieldKey(library),
    originalName: file.originalName,
    fileUrl: `/credential-library/assets/${library}/${encodeURIComponent(item.id)}/files/${encodeURIComponent(file.fileId)}`,
    customName: file.customName || '',
    sortOrder: file.sortOrder ?? index,
    createdAt: item.createdAt,
    fileId: file.fileId,
    mimeType: file.mimeType,
    size: file.size,
    ext: file.ext,
    assetLibrary: library,
    assetItemId: item.id,
  }));
}

export function buildCredentialSnapshot(params: {
  profileRow: Prisma.CredentialProfileGetPayload<object> | null;
  companyItems: AssetItem[];
  projectItems: AssetItem[];
  otherItems: AssetItem[];
  personnelProfiles: PersonnelProfile[];
  imageRows: Prisma.CredentialImageGetPayload<object>[];
}): CredentialSnapshot {
  const images: CredentialImageRecord[] = [
    ...params.imageRows.map(imageFromRow),
    ...params.companyItems.flatMap((item) => imagesFromAssetItem(item, 'company')),
    ...params.projectItems.flatMap((item) => imagesFromAssetItem(item, 'project')),
    ...params.otherItems.flatMap((item) => imagesFromAssetItem(item, 'other')),
  ];
  return {
    profile: profileFromRow(params.profileRow),
    certificates: params.companyItems.map(certificateFromItem),
    employees: params.personnelProfiles.map(employeeFromProfile),
    projects: params.projectItems.map(projectFromItem),
    otherMaterials: params.otherItems.map(otherMaterialFromItem),
    images,
  };
}

export async function loadCredentialSnapshot(prisma: PrismaClient): Promise<CredentialSnapshot> {
  const assetStore = createAssetLibraryStore(prisma);
  const personnelStore = createPersonnelStore(prisma);
  const [profileRow, companyItems, projectItems, otherItems, personnelProfiles, imageRows] = await Promise.all([
    prisma.credentialProfile.findUnique({ where: { id: 1 } }),
    assetStore.listItems('company'),
    assetStore.listItems('project'),
    assetStore.listItems('other'),
    personnelStore.listProfiles(),
    prisma.credentialImage.findMany({
      orderBy: [{ ownerType: 'asc' }, { ownerId: 'asc' }, { fieldKey: 'asc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }],
    }),
  ]);
  return buildCredentialSnapshot({
    profileRow,
    companyItems,
    projectItems,
    otherItems,
    personnelProfiles,
    imageRows,
  });
}

export async function saveCredentialProfile(prisma: PrismaClient, patch: Record<string, unknown>): Promise<CredentialSnapshot> {
  const data: Record<string, unknown> = {};
  for (const field of CREDENTIAL_PROFILE_STRING_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(patch || {}, field)) data[field] = text(patch[field]);
  }
  if (Object.prototype.hasOwnProperty.call(patch || {}, 'watermarkEnabled')) {
    data.watermarkEnabled = Boolean(patch.watermarkEnabled);
  }
  if (Object.keys(data).length) {
    await prisma.credentialProfile.upsert({
      where: { id: 1 },
      create: { id: 1, ...(data as unknown as Prisma.CredentialProfileCreateInput) },
      update: data as unknown as Prisma.CredentialProfileUpdateInput,
    });
  } else {
    // 保证企业单例存在（首次打开即建立空档案），与桌面一致。
    await prisma.credentialProfile.upsert({
      where: { id: 1 },
      create: { id: 1 },
      update: {},
    });
  }
  return loadCredentialSnapshot(prisma);
}

function validityModeOf(value: unknown): '' | 'range' | 'long-term' {
  const mode = text(value);
  return mode === 'range' || mode === 'long-term' ? mode : '';
}

export async function saveCertificateRecord(prisma: PrismaClient, payload: Record<string, unknown>): Promise<CredentialSnapshot> {
  const store = createAssetLibraryStore(prisma);
  const id = text(payload.certificateId).trim();
  const mode = validityModeOf(payload.validityMode);
  const validFrom = mode === 'range' ? text(payload.validFrom) : '';
  const validTo = mode === 'range' ? text(payload.validTo) : '';
  const name = text(payload.name).trim() || '未命名证书';
  const tags = payload.tags !== undefined ? cleanTags(payload.tags) : undefined;
  const data = {
    name,
    notes: text(payload.notes),
    expiryDate: mode === 'range' ? dateValue(validTo) : null,
    ...(tags !== undefined ? { tags } : {}),
    details: {
      number: text(payload.number),
      validityMode: mode,
      validFrom,
      validTo,
    },
  };
  if (id) {
    const current = await store.getItem('company', id);
    if (!current) throw new Error('证书不存在');
    await store.updateItem('company', id, data);
  } else {
    await store.createItem('company', { ...data, tags: tags ?? [] });
  }
  return loadCredentialSnapshot(prisma);
}

export async function saveProjectRecord(prisma: PrismaClient, payload: Record<string, unknown>): Promise<CredentialSnapshot> {
  const store = createAssetLibraryStore(prisma);
  const id = text(payload.projectId).trim();
  const type = text(payload.projectType);
  const tags = payload.tags !== undefined ? cleanTags(payload.tags) : undefined;
  const data = {
    name: text(payload.projectName).trim() || '未命名项目',
    notes: text(payload.notes),
    expiryDate: null,
    ...(tags !== undefined ? { tags } : {}),
    details: {
      projectNumber: text(payload.projectNumber),
      customerName: text(payload.customerName),
      projectType: type === 'service' || type === 'goods' || type === 'construction' ? type : '',
      projectManager: text(payload.projectManager),
      contractAmount: text(payload.contractAmount),
      startDate: text(payload.startDate),
      endDate: text(payload.endDate),
      projectStatus: text(payload.projectStatus),
      introduction: text(payload.introduction),
    },
  };
  if (id) {
    const current = await store.getItem('project', id);
    if (!current) throw new Error('业绩不存在');
    await store.updateItem('project', id, data);
  } else {
    await store.createItem('project', { ...data, tags: tags ?? [] });
  }
  return loadCredentialSnapshot(prisma);
}

export async function saveOtherMaterialRecord(prisma: PrismaClient, payload: Record<string, unknown>): Promise<CredentialSnapshot> {
  const store = createAssetLibraryStore(prisma);
  const id = text(payload.materialId).trim();
  const tags = payload.tags !== undefined ? cleanTags(payload.tags) : undefined;
  const data = {
    name: text(payload.name).trim() || '未命名资料',
    notes: text(payload.note),
    expiryDate: null,
    ...(tags !== undefined ? { tags } : {}),
    details: {},
  };
  if (id) {
    const current = await store.getItem('other', id);
    if (!current) throw new Error('其他资料不存在');
    await store.updateItem('other', id, data);
  } else {
    await store.createItem('other', { ...data, tags: tags ?? [] });
  }
  return loadCredentialSnapshot(prisma);
}

export async function deleteCertificateRecord(prisma: PrismaClient, id: string): Promise<CredentialSnapshot> {
  await createAssetLibraryStore(prisma).deleteItem('company', text(id).trim());
  return loadCredentialSnapshot(prisma);
}

export async function deleteProjectRecord(prisma: PrismaClient, id: string): Promise<CredentialSnapshot> {
  await createAssetLibraryStore(prisma).deleteItem('project', text(id).trim());
  return loadCredentialSnapshot(prisma);
}

export async function deleteOtherMaterialRecord(prisma: PrismaClient, id: string): Promise<CredentialSnapshot> {
  await createAssetLibraryStore(prisma).deleteItem('other', text(id).trim());
  return loadCredentialSnapshot(prisma);
}

function assertImageField(ownerType: string, fieldKey: string): void {
  const allowed = CREDENTIAL_IMAGE_FIELD_KEYS[ownerType as keyof typeof CREDENTIAL_IMAGE_FIELD_KEYS];
  if (!allowed || !allowed.includes(fieldKey)) {
    throw new Error(`未知图片栏目：${ownerType}.${fieldKey}`);
  }
}

async function removeFilesQuietly(paths: string[]): Promise<string[]> {
  const failures: string[] = [];
  for (const target of paths) {
    try {
      await fs.rm(target, { force: true });
    } catch {
      failures.push(path.basename(target));
    }
  }
  return failures;
}

/** 给企业档案（ownerType=profile, ownerId=1）或员工（ownerType=employee）追加分类图片。 */
export async function addCredentialImages(
  prisma: PrismaClient,
  ownerType: 'profile' | 'employee',
  ownerId: string,
  fieldKey: string,
  uploads: UploadedFile[],
  customNames: string[] = [],
): Promise<CredentialSnapshot> {
  assertImageField(ownerType, fieldKey);
  if (!uploads.length) throw new Error('未选择图片');
  if (ownerType === 'employee') {
    const exists = await prisma.personnelProfile.findUnique({ where: { id: ownerId } });
    if (!exists) throw new Error('人员不存在');
  }
  for (const upload of uploads) {
    const ext = path.extname(upload.filename).toLowerCase();
    if (!SUPPORTED_CREDENTIAL_IMAGE_EXTENSIONS.has(ext)) {
      throw new Error(`不支持的图片格式：${path.basename(upload.filename)}`);
    }
  }
  const maxOrder = await prisma.credentialImage.aggregate({
    where: { ownerType, ownerId, fieldKey },
    _max: { sortOrder: true },
  });
  let nextOrder = (maxOrder._max.sortOrder ?? -1) + 1;
  const metas = await persistUploaded(uploads, (fileId, ext) => getCredentialImageFile(undefined, fileId, ext));
  const writtenPaths = metas.map((meta) => getCredentialImageFile(undefined, meta.fileId, meta.ext));
  try {
    for (let index = 0; index < metas.length; index += 1) {
      const meta = metas[index];
      await prisma.credentialImage.create({
        data: {
          ownerType,
          ownerId,
          fieldKey,
          fileId: meta.fileId,
          originalName: meta.originalName,
          mimeType: meta.mimeType,
          size: meta.size,
          ext: meta.ext,
          customName: customNames[index] || '',
          sortOrder: nextOrder,
        },
      });
      nextOrder += 1;
    }
  } catch (error) {
    await removeFilesQuietly(writtenPaths);
    throw error;
  }
  return loadCredentialSnapshot(prisma);
}

export async function updateCredentialImage(
  prisma: PrismaClient,
  imageId: string,
  patch: { customName?: string; sortOrder?: number },
): Promise<CredentialSnapshot> {
  const row = await prisma.credentialImage.findUnique({ where: { id: imageId } });
  if (!row) throw new Error('图片不存在');
  await prisma.credentialImage.update({
    where: { id: imageId },
    data: {
      ...(patch.customName !== undefined ? { customName: text(patch.customName) } : {}),
      ...(patch.sortOrder !== undefined && Number.isFinite(patch.sortOrder) ? { sortOrder: Math.trunc(patch.sortOrder) } : {}),
    },
  });
  return loadCredentialSnapshot(prisma);
}

export async function deleteCredentialImage(prisma: PrismaClient, imageId: string): Promise<CredentialSnapshot> {
  const row = await prisma.credentialImage.findUnique({ where: { id: imageId } });
  if (!row) throw new Error('图片不存在');
  await prisma.credentialImage.delete({ where: { id: imageId } });
  await fs.rm(getCredentialImageFile(undefined, row.fileId, row.ext), { force: true }).catch(() => undefined);
  return loadCredentialSnapshot(prisma);
}

/** 给证书/业绩/其他资料（AssetItem）追加分类图片，元数据写回 asset_items.files。 */
export async function addAssetRecordImages(
  prisma: PrismaClient,
  library: 'company' | 'project' | 'other',
  itemId: string,
  fieldKey: string,
  uploads: UploadedFile[],
  customNames: string[] = [],
): Promise<CredentialSnapshot> {
  assertImageField(library === 'company' ? 'certificate' : library, fieldKey);
  if (!uploads.length) throw new Error('未选择图片');
  const store = createAssetLibraryStore(prisma);
  const item = await store.getItem(library, itemId);
  if (!item) throw new Error(library === 'company' ? '证书不存在' : library === 'project' ? '业绩不存在' : '其他资料不存在');
  for (const upload of uploads) {
    const ext = path.extname(upload.filename).toLowerCase();
    if (!SUPPORTED_CREDENTIAL_IMAGE_EXTENSIONS.has(ext)) {
      throw new Error(`不支持的图片格式：${path.basename(upload.filename)}`);
    }
  }
  let nextOrder = (item.files || []).reduce((max, file) => Math.max(max, file.sortOrder ?? -1), -1) + 1;
  const metas = await persistUploaded(
    uploads,
    (fileId, ext) => getAssetFilePath(undefined, library, itemId, fileId, ext),
  );
  const newFiles: AssetFileMeta[] = metas.map((meta, index) => ({
    ...meta,
    fieldKey,
    customName: customNames[index] || '',
    sortOrder: nextOrder + index,
  }));
  try {
    await store.updateItem(library, itemId, { files: [...item.files, ...newFiles] });
  } catch (error) {
    await removeFilesQuietly(metas.map((meta) => getAssetFilePath(undefined, library, itemId, meta.fileId, meta.ext)));
    throw error;
  }
  return loadCredentialSnapshot(prisma);
}

export async function deleteAssetRecordImage(
  prisma: PrismaClient,
  library: 'company' | 'project' | 'other',
  itemId: string,
  fileId: string,
): Promise<CredentialSnapshot> {
  const store = createAssetLibraryStore(prisma);
  const item = await store.getItem(library, itemId);
  if (!item) throw new Error('记录不存在');
  const meta = item.files.find((file) => file.fileId === fileId);
  if (!meta) throw new Error('图片不存在');
  await store.updateItem(library, itemId, { files: item.files.filter((file) => file.fileId !== fileId) });
  await fs.rm(getAssetFilePath(undefined, library, itemId, meta.fileId, meta.ext), { force: true }).catch(() => undefined);
  return loadCredentialSnapshot(prisma);
}

export async function updateAssetRecordImage(
  prisma: PrismaClient,
  library: 'company' | 'project' | 'other',
  itemId: string,
  fileId: string,
  patch: { customName?: string; sortOrder?: number },
): Promise<CredentialSnapshot> {
  const store = createAssetLibraryStore(prisma);
  const item = await store.getItem(library, itemId);
  if (!item) throw new Error('记录不存在');
  const files = item.files.map((file) => (
    file.fileId === fileId
      ? {
        ...file,
        ...(patch.customName !== undefined ? { customName: text(patch.customName) } : {}),
        ...(patch.sortOrder !== undefined && Number.isFinite(patch.sortOrder) ? { sortOrder: Math.trunc(patch.sortOrder) } : {}),
      }
      : file
  ));
  await store.updateItem(library, itemId, { files });
  return loadCredentialSnapshot(prisma);
}

export async function readCredentialImageFile(
  prisma: PrismaClient,
  imageId: string,
): Promise<{ absPath: string; mimeType: string; originalName: string } | null> {
  const row = await prisma.credentialImage.findUnique({ where: { id: imageId } });
  if (!row) return null;
  return {
    absPath: getCredentialImageFile(undefined, row.fileId, row.ext),
    mimeType: row.mimeType || mimeFor(row.originalName),
    originalName: row.originalName,
  };
}

export async function readAssetImageFile(
  prisma: PrismaClient,
  library: 'company' | 'project' | 'other',
  itemId: string,
  fileId: string,
): Promise<{ absPath: string; mimeType: string; originalName: string } | null> {
  const item = await createAssetLibraryStore(prisma).getItem(library, itemId);
  if (!item) return null;
  const meta = item.files.find((file) => file.fileId === fileId);
  if (!meta) return null;
  return {
    absPath: getAssetFilePath(undefined, library, itemId, meta.fileId, meta.ext),
    mimeType: meta.mimeType || mimeFor(meta.originalName),
    originalName: meta.originalName,
  };
}

// ---------------------------------------------------------------------------
// 测试数据导入（完整替换，对齐桌面 importTestData）
// ---------------------------------------------------------------------------

interface PreparedImage extends CredentialImportImageRef {
  upload: UploadedFile;
  fileId: string;
  ext: string;
  originalName: string;
}

function normalizeUploadKey(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
}

function resolveImportImages(
  refs: CredentialImportImageRef[],
  uploads: UploadedFile[],
  ownerLabel: string,
): PreparedImage[] {
  const byPath = new Map<string, UploadedFile>();
  for (const upload of uploads) {
    const key = normalizeUploadKey(upload.filename);
    byPath.set(key, upload);
    const base = path.posix.basename(key);
    if (!byPath.has(base)) byPath.set(base, upload);
  }
  return refs.map((ref, index) => {
    const key = normalizeUploadKey(ref.relativePath);
    const upload = byPath.get(key) || byPath.get(path.posix.basename(key));
    if (!upload) throw new Error(`${ownerLabel} 第 ${index + 1} 张图片不存在：${ref.relativePath}`);
    const ext = path.extname(key).toLowerCase();
    if (!SUPPORTED_CREDENTIAL_IMAGE_EXTENSIONS.has(ext)) {
      throw new Error(`${ownerLabel} 第 ${index + 1} 张图片格式不支持：${ref.relativePath}`);
    }
    return {
      ...ref,
      relativePath: key,
      upload,
      fileId: crypto.randomUUID(),
      ext,
      originalName: path.posix.basename(key),
    };
  });
}

/** 导入 credential-library.json 与图片（相对路径按上传文件名/相对路径匹配），成功返回新快照。 */
export async function importCredentialLibrary(
  prisma: PrismaClient,
  rawConfig: unknown,
  uploads: UploadedFile[],
): Promise<CredentialImportResult> {
  const data = normalizeCredentialImportConfig(rawConfig);
  const oldAssetItems = [
    ...(await createAssetLibraryStore(prisma).listItems('company')),
    ...(await createAssetLibraryStore(prisma).listItems('project')),
    ...(await createAssetLibraryStore(prisma).listItems('other')),
  ];
  const oldImages = await prisma.credentialImage.findMany();
  const oldProfiles = await createPersonnelStore(prisma).listProfiles();

  const writtenPaths: string[] = [];
  const credentialImageRows: Array<{
    id: string;
    ownerType: string;
    ownerId: string;
    fieldKey: string;
    fileId: string;
    originalName: string;
    mimeType: string;
    size: number;
    ext: string;
    customName: string;
    sortOrder: number;
  }> = [];
  const pushFiles = async (targets: Array<{ absPath: string; upload: UploadedFile }>) => {
    for (const target of targets) {
      await fs.mkdir(path.dirname(target.absPath), { recursive: true });
      await fs.writeFile(target.absPath, target.upload.buffer);
      writtenPaths.push(target.absPath);
    }
  };

  try {
    // 企业档案图片
    const profileImages = resolveImportImages(data.profile.images, uploads, 'profile');
    const employeeIds = data.employees.map(() => `employee-${crypto.randomUUID()}`);
    const certIds = data.certificates.map(() => `cert-${crypto.randomUUID()}`);
    const projectIds = data.projects.map(() => `project-${crypto.randomUUID()}`);
    const otherIds = data.otherMaterials.map(() => `material-${crypto.randomUUID()}`);

    const profileWrites: Array<{ absPath: string; upload: UploadedFile }> = [];
    for (const image of profileImages) {
      const absPath = getCredentialImageFile(undefined, image.fileId, image.ext);
      profileWrites.push({ absPath, upload: image.upload });
    }
    await pushFiles(profileWrites);
    const profileFieldOrders = new Map<string, number>();
    for (const image of profileImages) {
      const order = profileFieldOrders.get(image.fieldKey) ?? 0;
      profileFieldOrders.set(image.fieldKey, order + 1);
      credentialImageRows.push({
        id: `image-${crypto.randomUUID()}`,
        ownerType: 'profile',
        ownerId: '1',
        fieldKey: image.fieldKey,
        fileId: image.fileId,
        originalName: image.originalName,
        mimeType: mimeFor(image.relativePath),
        size: image.upload.buffer.length,
        ext: image.ext,
        customName: image.customName,
        sortOrder: order,
      });
    }

    // 资产记录（证书/业绩/其他）图片
    const prepareAsset = async (
      library: 'company' | 'project' | 'other',
      recordId: string,
      refs: CredentialImportImageRef[],
      ownerLabel: string,
    ): Promise<AssetFileMeta[]> => {
      const prepared = resolveImportImages(refs, uploads, ownerLabel);
      const writes: Array<{ absPath: string; upload: UploadedFile }> = [];
      for (const image of prepared) {
        writes.push({
          absPath: getAssetFilePath(undefined, library, recordId, image.fileId, image.ext),
          upload: image.upload,
        });
      }
      await pushFiles(writes);
      const orders = new Map<string, number>();
      return prepared.map((image) => {
        const order = orders.get(image.fieldKey) ?? 0;
        orders.set(image.fieldKey, order + 1);
        return {
          fileId: image.fileId,
          originalName: image.originalName,
          mimeType: mimeFor(image.relativePath),
          size: image.upload.buffer.length,
          ext: image.ext,
          fieldKey: image.fieldKey,
          customName: image.customName,
          sortOrder: order,
        };
      });
    };

    const certFiles: AssetFileMeta[][] = [];
    for (let index = 0; index < data.certificates.length; index += 1) {
      certFiles.push(await prepareAsset('company', certIds[index], data.certificates[index].images, `其他证书[${index}]`));
    }
    const projectFiles: AssetFileMeta[][] = [];
    for (let index = 0; index < data.projects.length; index += 1) {
      projectFiles.push(await prepareAsset('project', projectIds[index], data.projects[index].images, `业绩[${index}]`));
    }
    const otherFiles: AssetFileMeta[][] = [];
    for (let index = 0; index < data.otherMaterials.length; index += 1) {
      otherFiles.push(await prepareAsset('other', otherIds[index], data.otherMaterials[index].images, `其他资料[${index}]`));
    }

    // 员工图片
    const employeePrepared: PreparedImage[][] = data.employees.map((employee, index) => (
      resolveImportImages(employee.images, uploads, `员工[${index}]`)
    ));
    const employeeWrites: Array<{ absPath: string; upload: UploadedFile }> = [];
    for (const images of employeePrepared) {
      for (const image of images) {
        employeeWrites.push({
          absPath: getCredentialImageFile(undefined, image.fileId, image.ext),
          upload: image.upload,
        });
      }
    }
    await pushFiles(employeeWrites);
    employeePrepared.forEach((images, index) => {
      const fieldOrders = new Map<string, number>();
      for (const image of images) {
        const order = fieldOrders.get(image.fieldKey) ?? 0;
        fieldOrders.set(image.fieldKey, order + 1);
        credentialImageRows.push({
          id: `image-${crypto.randomUUID()}`,
          ownerType: 'employee',
          ownerId: employeeIds[index],
          fieldKey: image.fieldKey,
          fileId: image.fileId,
          originalName: image.originalName,
          mimeType: mimeFor(image.relativePath),
          size: image.upload.buffer.length,
          ext: image.ext,
          customName: image.customName,
          sortOrder: order,
        });
      }
    });

    const profileRecord = data.profile.record;
    const profileData: Record<string, unknown> = {};
    for (const field of CREDENTIAL_PROFILE_STRING_FIELDS) profileData[field] = text(profileRecord[field]);
    if (Object.prototype.hasOwnProperty.call(profileRecord, 'watermarkEnabled')) {
      profileData.watermarkEnabled = Boolean(profileRecord.watermarkEnabled);
    }

    await prisma.$transaction(async (tx) => {
      await tx.credentialImage.deleteMany();
      await tx.assetItem.deleteMany({ where: { library: { in: ['company', 'project', 'other'] } } });
      await tx.personnelProfile.deleteMany();
      await tx.credentialProfile.deleteMany();
      await tx.credentialProfile.create({ data: { id: 1, ...(profileData as Prisma.CredentialProfileCreateInput) } });

      for (let index = 0; index < data.certificates.length; index += 1) {
        const record = data.certificates[index].record;
        const mode = validityModeOf(record.validityMode);
        const validTo = mode === 'range' ? text(record.validTo) : '';
        await tx.assetItem.create({
          data: {
            id: certIds[index],
            library: 'company',
            name: text(record.name).trim() || '未命名证书',
            notes: '',
            files: certFiles[index] as unknown as Prisma.InputJsonValue,
            details: {
              number: text(record.number),
              validityMode: mode,
              validFrom: mode === 'range' ? text(record.validFrom) : '',
              validTo,
            } as Prisma.InputJsonValue,
            expiryDate: mode === 'range' && validTo ? new Date(validTo) : null,
            tags: [],
          },
        });
      }
      for (let index = 0; index < data.projects.length; index += 1) {
        const record = data.projects[index].record;
        const type = text(record.projectType);
        await tx.assetItem.create({
          data: {
            id: projectIds[index],
            library: 'project',
            name: text(record.projectName).trim() || '未命名项目',
            notes: '',
            files: projectFiles[index] as unknown as Prisma.InputJsonValue,
            details: {
              projectNumber: text(record.projectNumber),
              customerName: text(record.customerName),
              projectType: type === 'service' || type === 'goods' || type === 'construction' ? type : '',
              projectManager: text(record.projectManager),
              contractAmount: text(record.contractAmount),
              startDate: text(record.startDate),
              endDate: text(record.endDate),
              projectStatus: text(record.projectStatus),
              introduction: text(record.introduction),
            } as Prisma.InputJsonValue,
            expiryDate: null,
            tags: [],
          },
        });
      }
      for (let index = 0; index < data.otherMaterials.length; index += 1) {
        const record = data.otherMaterials[index].record;
        await tx.assetItem.create({
          data: {
            id: otherIds[index],
            library: 'other',
            name: text(record.name).trim() || '未命名资料',
            notes: text(record.note),
            files: otherFiles[index] as unknown as Prisma.InputJsonValue,
            details: {} as Prisma.InputJsonValue,
            expiryDate: null,
            tags: [],
          },
        });
      }
      for (let index = 0; index < data.employees.length; index += 1) {
        const record = data.employees[index].record;
        const idMode = validityModeOf(record.idValidityMode);
        await tx.personnelProfile.create({
          data: {
            id: employeeIds[index],
            name: text(record.name).trim() || '未命名人员',
            department: '',
            position: text(record.position),
            phone: text(record.phone),
            idNumber: text(record.idNumber),
            professionalTitle: text(record.professionalTitle),
            gender: text(record.gender),
            education: text(record.education),
            school: text(record.school),
            major: text(record.major),
            introduction: text(record.introduction),
            idValidityMode: idMode,
            idValidFrom: idMode === 'range' ? text(record.idValidFrom) : '',
            idValidTo: idMode === 'range' ? text(record.idValidTo) : '',
            notes: '',
            tags: [],
          },
        });
      }
      if (credentialImageRows.length) {
        await tx.credentialImage.createMany({ data: credentialImageRows });
      }
    });

    // 导入成功后再清理旧文件（失败不影响新数据）。
    const fileDeleteFailures: string[] = [];
    for (const item of oldAssetItems) {
      try {
        await fs.rm(getAssetItemDir(undefined, item.library, item.id), { recursive: true, force: true });
      } catch {
        fileDeleteFailures.push(`${item.library}/${item.id}`);
      }
    }
    for (const profile of oldProfiles) {
      try {
        await fs.rm(getPersonnelProfileDir(undefined, profile.id), { recursive: true, force: true });
      } catch {
        fileDeleteFailures.push(`personnel/${profile.id}`);
      }
    }
    for (const row of oldImages) {
      try {
        await fs.rm(getCredentialImageFile(undefined, row.fileId, row.ext), { force: true });
      } catch {
        fileDeleteFailures.push(row.originalName);
      }
    }

    const snapshot = await loadCredentialSnapshot(prisma);
    return {
      snapshot,
      fileDeleteFailures,
      counts: {
        certificates: data.certificates.length,
        employees: data.employees.length,
        projects: data.projects.length,
        otherMaterials: data.otherMaterials.length,
        images: snapshot.images.length,
      },
    };
  } catch (error) {
    await removeFilesQuietly(writtenPaths);
    throw error;
  }
}
