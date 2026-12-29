import assert from 'node:assert/strict';
import test from 'node:test';
import { buildCredentialFacts } from './facts';
import { loadCredentialSnapshot, saveCredentialProfile } from './store';

const future = new Date('2027-12-31T00:00:00.000Z');

function createFakePrisma() {
  const assetItems = [
    {
      id: 'cert-1',
      library: 'company',
      name: '建筑工程施工总承包',
      notes: '',
      files: [{ fileId: 'f1', originalName: 'cert.png', mimeType: 'image/png', size: 3, ext: '.png', fieldKey: 'certificateImages', customName: '', sortOrder: 0 }],
      details: { number: 'D1', validityMode: 'range', validFrom: '2024-01-01', validTo: '2027-12-31' },
      expiryDate: future,
      tags: [],
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    },
    {
      id: 'project-1',
      library: 'project',
      name: '示例项目',
      notes: '',
      files: [],
      details: { customerName: '示例客户', projectType: 'service', projectManager: '李四' },
      expiryDate: null,
      tags: [],
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    },
    {
      id: 'other-1',
      library: 'other',
      name: '其他资料',
      notes: '备注',
      files: [],
      details: {},
      expiryDate: null,
      tags: [],
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    },
  ];
  const profileRow = {
    id: 1,
    companyName: '示例建设有限公司',
    unifiedSocialCreditCode: '9111',
    phone: '13800000000',
    email: '',
    legalRepresentative: '张三',
    registeredCapital: '1000万元',
    operatingPeriodStart: '',
    operatingPeriodEnd: '',
    address: '示例地址',
    businessScope: '施工',
    industry: '建筑业',
    companyType: '有限责任公司',
    insuredEmployeeCount: '',
    postalCode: '',
    fax: '',
    legalRepresentativeIdNumber: '',
    lastYearEmployeeCount: '',
    lastYearRevenue: '',
    lastYearTotalAssets: '',
    companyIntro: '示例简介',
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
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  };
  const professional = new Date('2018-01-01T00:00:00.000Z');
  const profiles = [
    {
      id: 'employee-1',
      name: '李四',
      department: '工程部',
      position: '项目经理',
      phone: '13900000000',
      idNumber: '110101199001010000',
      professionalTitle: '高级工程师',
      gender: '男',
      education: '本科',
      school: '示例大学',
      major: '土木工程',
      introduction: '十年经验',
      idValidityMode: 'long-term',
      idValidFrom: '',
      idValidTo: '',
      notes: '',
      tags: [],
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      certificates: [
        {
          id: 'pc-1',
          profileId: 'employee-1',
          certName: '一级建造师',
          certType: '注册类',
          files: [],
          expiryDate: professional,
          obtainedAt: professional,
          notes: '',
          createdAt: professional,
          updatedAt: professional,
        },
      ],
    },
  ];
  const imageRows = [
    {
      id: 'img-1',
      ownerType: 'profile',
      ownerId: '1',
      fieldKey: 'businessLicense',
      fileId: 'ff-1',
      originalName: 'license.png',
      mimeType: 'image/png',
      size: 3,
      ext: '.png',
      customName: '',
      sortOrder: 0,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    },
  ];
  const calls: Record<string, unknown[]> = { upsert: [], create: [] };
  const prisma = {
    assetItem: {
      findMany: async (args: { where?: { library?: string } }) => assetItems.filter((item) => (
        !args?.where?.library || item.library === args.where.library
      )),
    },
    personnelProfile: { findMany: async () => profiles },
    credentialProfile: {
      findUnique: async () => ({ ...profileRow }),
      upsert: async (args: { create: Record<string, unknown>; update: Record<string, unknown> }) => {
        calls.upsert.push(args);
        const patch = Object.keys(profileRow).length ? args.update : args.create;
        Object.assign(profileRow, patch, { updatedAt: new Date('2026-01-02T00:00:00.000Z') });
        return profileRow;
      },
    },
    credentialImage: { findMany: async () => imageRows },
  };
  return { prisma, calls, profileRow };
}

test('loadCredentialSnapshot 读取企业档案+资质/员工/业绩/其他并生成桌面口径事实', async () => {
  const { prisma } = createFakePrisma();
  const snapshot = await loadCredentialSnapshot(prisma as never);
  assert.equal(snapshot.profile.companyName, '示例建设有限公司');
  assert.equal(snapshot.certificates[0].certificateId, 'cert-1');
  assert.equal(snapshot.certificates[0].validityMode, 'range');
  assert.equal(snapshot.certificates[0].validTo, '2027-12-31');
  assert.equal(snapshot.employees[0].employeeId, 'employee-1');
  assert.equal(snapshot.employees[0].professionalTitle, '高级工程师');
  assert.equal(snapshot.employees[0].certificates[0].certName, '一级建造师');
  assert.equal(snapshot.projects[0].projectName, '示例项目');
  assert.equal(snapshot.projects[0].customerName, '示例客户');
  assert.equal(snapshot.otherMaterials[0].note, '备注');
  assert.equal(snapshot.images.length, 2);
  assert.equal(snapshot.images[0].fileUrl, '/credential-library/images/img-1/file');
  assert.equal(snapshot.images[1].fileUrl, '/credential-library/assets/company/cert-1/files/f1');

  const facts = buildCredentialFacts(snapshot);
  assert.deepEqual(facts.基本信息, {
    公司名称: '示例建设有限公司',
    法定代表人: '张三',
    地址: '示例地址',
    所在行业: '建筑业',
    公司性质: '有限责任公司',
    注册资本: '1000万元',
    经营范围: '施工',
    公司介绍: '示例简介',
  });
  assert.deepEqual(facts.资质, [{ 名称: '建筑工程施工总承包', 编号: 'D1', 有效期: '2024-01-01 至 2027-12-31' }]);
  assert.deepEqual(facts.员工, [
    { 姓名: '李四', 职务: '项目经理', 职称: '高级工程师', 学历: '本科', 专业: '土木工程', 人员简介: '十年经验' },
  ]);
  assert.deepEqual(facts.业绩, [
    { 项目名称: '示例项目', 客户名称: '示例客户', 项目类型: '服务', 项目负责人: '李四' },
  ]);
});

test('saveCredentialProfile 仅更新传入字段，其余企业档案与图片保持原值', async () => {
  const { prisma, calls } = createFakePrisma();
  const snapshot = await saveCredentialProfile(prisma as never, { legalRepresentative: '王五', watermarkEnabled: true });
  assert.equal(calls.upsert.length, 1);
  const update = (calls.upsert[0] as { update: Record<string, unknown> }).update;
  assert.deepEqual(update, { legalRepresentative: '王五', watermarkEnabled: true });
  assert.equal(snapshot.profile.legalRepresentative, '王五');
  assert.equal(snapshot.profile.companyName, '示例建设有限公司');
  assert.equal(snapshot.profile.watermarkEnabled, true);
  assert.equal(snapshot.images.length, 2);
});
