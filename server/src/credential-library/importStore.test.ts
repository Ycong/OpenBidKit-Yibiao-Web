import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { importCredentialLibrary } from './store';
import { getAssetFilePath, getCredentialImageFile } from '../document/paths';
import type { UploadedFile } from '../asset-library/multipart';

let dataDir = '';
let oldDataDir: string | undefined;

before(async () => {
  oldDataDir = process.env.YIBIAO_DATA_DIR;
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yibiao-credential-import-'));
  process.env.YIBIAO_DATA_DIR = dataDir;
});

after(async () => {
  if (oldDataDir === undefined) delete process.env.YIBIAO_DATA_DIR;
  else process.env.YIBIAO_DATA_DIR = oldDataDir;
  await fs.rm(dataDir, { recursive: true, force: true });
});

function upload(filename: string, content = 'PNG'): UploadedFile {
  return { filename, mimetype: 'image/png', buffer: Buffer.from(content) };
}

function createTransactionalFakePrisma() {
  const state = {
    assetItems: [] as Array<Record<string, unknown>>,
    profiles: [] as Array<Record<string, unknown>>,
    profileRow: null as Record<string, unknown> | null,
    images: [] as Array<Record<string, unknown>>,
  };
  const withTimestamps = (data: Record<string, unknown>) => ({
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...data,
  });
  const tx = {
    credentialImage: {
      deleteMany: async () => { state.images = []; },
      createMany: async (args: { data: Array<Record<string, unknown>> }) => {
        state.images = args.data.map((row) => ({ createdAt: new Date('2026-01-01T00:00:00.000Z'), ...row }));
      },
    },
    assetItem: {
      deleteMany: async () => { state.assetItems = []; },
      create: async (args: { data: Record<string, unknown> }) => {
        const row = withTimestamps(args.data);
        state.assetItems.push(row);
        return row;
      },
    },
    personnelProfile: {
      deleteMany: async () => { state.profiles = []; },
      create: async (args: { data: Record<string, unknown> }) => {
        const row = { ...withTimestamps(args.data), certificates: [] };
        state.profiles.push(row);
        return row;
      },
    },
    credentialProfile: {
      deleteMany: async () => { state.profileRow = null; },
      create: async (args: { data: Record<string, unknown> }) => {
        state.profileRow = withTimestamps(args.data);
        return state.profileRow;
      },
    },
  };
  const prisma = {
    ...tx,
    $transaction: async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx),
    assetItem: {
      findMany: async (args?: { where?: { library?: string } }) => state.assetItems.filter((item) => (
        !args?.where?.library || item.library === args.where.library
      )),
    },
    personnelProfile: { findMany: async () => state.profiles },
    credentialProfile: { findUnique: async () => state.profileRow },
    credentialImage: { findMany: async () => state.images },
  };
  return { prisma, state };
}

test('importCredentialLibrary: 完整替换企业档案/证书/员工/业绩/其他资料并落盘图片', async () => {
  const { prisma, state } = createTransactionalFakePrisma();
  // 模拟已有旧数据与旧文件，导入后应被替换并清理。
  const oldItemPath = getAssetFilePath(undefined, 'company', 'old-cert', 'old-file', '.png');
  await fs.mkdir(path.dirname(oldItemPath), { recursive: true });
  await fs.writeFile(oldItemPath, 'OLD');
  state.assetItems.push({
    id: 'old-cert',
    library: 'company',
    name: '旧证书',
    notes: '',
    files: [{ fileId: 'old-file', originalName: 'old.png', mimeType: 'image/png', size: 3, ext: '.png' }],
    details: {},
    expiryDate: null,
    tags: [],
    createdAt: new Date('2025-01-01T00:00:00.000Z'),
    updatedAt: new Date('2025-01-01T00:00:00.000Z'),
  });
  const oldImagePath = getCredentialImageFile(undefined, 'old-image-file', '.png');
  await fs.mkdir(path.dirname(oldImagePath), { recursive: true });
  await fs.writeFile(oldImagePath, 'OLD');
  state.images.push({
    id: 'old-image',
    ownerType: 'profile',
    ownerId: '1',
    fieldKey: 'businessLicense',
    fileId: 'old-image-file',
    originalName: 'old-image.png',
    mimeType: 'image/png',
    size: 3,
    ext: '.png',
    customName: '',
    sortOrder: 0,
    createdAt: new Date('2025-01-01T00:00:00.000Z'),
  });

  const config = {
    profile: {
      companyName: '新示例建设有限公司',
      legalRepresentative: '张三',
      watermarkEnabled: true,
      images: {
        businessLicense: ['images/license.png'],
        officeEnvironment: [{ path: 'images/office.jpg', customName: '办公区' }],
      },
    },
    certificates: [
      {
        name: '施工总承包资质',
        number: 'D1',
        validityMode: 'range',
        validFrom: '2024-01-01',
        validTo: '2028-12-31',
        images: { certificateImages: ['images/cert.png'] },
      },
    ],
    employees: [
      {
        name: '李四',
        idNumber: '110101199001010000',
        position: '项目经理',
        professionalTitle: '高级工程师',
        idValidityMode: 'long-term',
        images: { employeeIdPortrait: ['images/id.png'] },
      },
    ],
    projects: [
      {
        projectName: '新示例项目',
        customerName: '示例客户',
        projectType: 'construction',
        images: { projectContract: ['images/contract.png'] },
      },
    ],
    otherMaterials: [
      { name: '宣传册', note: '企业介绍', images: { otherMaterialImages: ['images/brochure.png'] } },
    ],
  };
  const uploads = [
    upload('license.png', 'LICENSE'),
    upload('office.jpg', 'OFFICE'),
    upload('cert.png', 'CERT'),
    upload('id.png', 'IDCARD'),
    upload('contract.png', 'CONTRACT'),
    upload('brochure.png', 'BROCHURE'),
  ];
  const result = await importCredentialLibrary(prisma as never, config, uploads);

  assert.deepEqual(result.counts, { certificates: 1, employees: 1, projects: 1, otherMaterials: 1, images: 6 });
  assert.deepEqual(result.fileDeleteFailures, []);
  assert.equal(result.snapshot.profile.companyName, '新示例建设有限公司');
  assert.equal(result.snapshot.profile.watermarkEnabled, true);
  assert.equal(result.snapshot.certificates[0].name, '施工总承包资质');
  assert.equal(result.snapshot.certificates[0].validityMode, 'range');
  assert.equal(result.snapshot.certificates[0].validTo, '2028-12-31');
  assert.equal(result.snapshot.employees[0].name, '李四');
  assert.equal(result.snapshot.employees[0].idValidityMode, 'long-term');
  assert.equal(result.snapshot.projects[0].projectName, '新示例项目');
  assert.equal(result.snapshot.otherMaterials[0].note, '企业介绍');
  assert.equal(result.snapshot.images.length, 6);
  assert.equal(result.snapshot.images.filter((image) => image.ownerType === 'profile').length, 2);
  assert.equal(result.snapshot.images.filter((image) => image.ownerType === 'employee').length, 1);
  assert.equal(result.snapshot.images.filter((image) => image.ownerType === 'certificate').length, 1);
  assert.equal(result.snapshot.images.filter((image) => image.ownerType === 'project').length, 1);
  assert.equal(result.snapshot.images.filter((image) => image.ownerType === 'other').length, 1);
  assert.equal(result.snapshot.images.find((image) => image.ownerType === 'profile' && image.fieldKey === 'officeEnvironment')?.customName, '办公区');
  // 字节落盘到对应目录且内容正确。
  const profileImage = result.snapshot.images.find((image) => image.ownerType === 'profile' && image.fieldKey === 'businessLicense');
  assert.ok(profileImage);
  assert.equal((await fs.readFile(getCredentialImageFile(undefined, profileImage!.fileId, profileImage!.ext), 'utf8')), 'LICENSE');
  const certImage = result.snapshot.images.find((image) => image.ownerType === 'certificate');
  assert.ok(certImage);
  assert.equal((await fs.readFile(getAssetFilePath(undefined, 'company', certImage!.assetItemId!, certImage!.fileId, certImage!.ext), 'utf8')), 'CERT');
  // 旧文件已清理。
  await assert.rejects(fs.access(oldItemPath));
  await assert.rejects(fs.access(oldImagePath));
});

test('importCredentialLibrary: 引用图片缺失时失败且不写入新数据', async () => {
  const { prisma, state } = createTransactionalFakePrisma();
  await assert.rejects(
    () => importCredentialLibrary(prisma as never, {
      profile: { companyName: '不完整导入', images: { businessLicense: ['images/missing.png'] } },
    }, []),
    /图片不存在：images\/missing\.png/,
  );
  assert.equal(state.profileRow, null);
  assert.equal(state.assetItems.length, 0);
});
