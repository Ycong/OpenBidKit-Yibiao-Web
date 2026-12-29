import assert from 'node:assert/strict';
import test from 'node:test';
import { CREDENTIAL_IMAGE_FIELD_KEYS, normalizeCredentialImportConfig } from './import';
import { buildCredentialSnapshot, type CredentialSnapshot } from './store';
import type { AssetItem } from '../asset-library/store';
import type { PersonnelProfile } from '../personnel/store';

test('normalizeCredentialImportConfig: 接受桌面 credential-library.json 结构并规范化', () => {
  const data = normalizeCredentialImportConfig({
    profile: {
      companyName: '示例建设有限公司',
      watermarkEnabled: true,
      images: {
        businessLicense: ['images/license.png'],
        officeEnvironment: [{ path: 'images/office.jpg', customName: '办公区' }],
      },
    },
    certificates: [
      {
        name: '施工资质',
        number: 'D1',
        validityMode: 'long-term',
        validFrom: '2024-01-01',
        validTo: '2099-01-01',
        images: { certificateImages: ['images/cert.png'] },
      },
    ],
    employees: [
      {
        name: '李四',
        position: '项目经理',
        professionalTitle: '高级工程师',
        idValidityMode: 'long-term',
        images: { employeeIdPortrait: ['images/id.webp'] },
      },
    ],
    projects: [
      {
        projectName: '示例项目',
        projectType: 'construction',
        images: { projectContract: ['images/contract.jpg'] },
      },
    ],
    otherMaterials: [
      { name: '企业简介', note: '宣传册', images: { otherMaterialImages: ['images/brochure.png'] } },
    ],
  });
  assert.equal(data.profile.record.companyName, '示例建设有限公司');
  assert.equal(data.profile.record.watermarkEnabled, true);
  assert.deepEqual(data.profile.images, [
    { fieldKey: 'businessLicense', relativePath: 'images/license.png', customName: '' },
    { fieldKey: 'officeEnvironment', relativePath: 'images/office.jpg', customName: '办公区' },
  ]);
  assert.equal(data.certificates.length, 1);
  assert.equal(data.certificates[0].record.validFrom, '');
  assert.equal(data.certificates[0].record.validTo, '');
  assert.deepEqual(data.certificates[0].images.map((item) => item.relativePath), ['images/cert.png']);
  assert.equal(data.employees[0].record.idValidFrom, '');
  assert.equal(data.employees[0].images[0].fieldKey, 'employeeIdPortrait');
  assert.equal(data.projects[0].record.projectType, 'construction');
  assert.equal(data.otherMaterials[0].record.note, '宣传册');
});

test('normalizeCredentialImportConfig: 缺省列表与未提供 images 合法', () => {
  const data = normalizeCredentialImportConfig({});
  assert.deepEqual(data.profile.record, {});
  assert.deepEqual(data.profile.images, []);
  assert.deepEqual(data.certificates, []);
  assert.deepEqual(data.employees, []);
  assert.deepEqual(data.projects, []);
  assert.deepEqual(data.otherMaterials, []);
});

test('normalizeCredentialImportConfig: 拒绝未知根字段/记录字段/图片栏目', () => {
  assert.throws(() => normalizeCredentialImportConfig(null), /根节点必须是对象/);
  assert.throws(() => normalizeCredentialImportConfig([]), /根节点必须是对象/);
  assert.throws(() => normalizeCredentialImportConfig({ profile: {}, extra: 1 }), /未知根字段：extra/);
  assert.throws(() => normalizeCredentialImportConfig({ profile: { companyNmae: '错别字' } }), /profile 包含未知字段：companyNmae/);
  assert.throws(
    () => normalizeCredentialImportConfig({ certificates: [{ images: { projectContract: ['a.png'] } }] }),
    /其他证书\[0\]\.images 包含未知图片栏目：projectContract/,
  );
  assert.throws(() => normalizeCredentialImportConfig({ employees: {} }), /employees 必须是数组/);
});

test('normalizeCredentialImportConfig: 拒绝越界、绝对路径和不支持的图片格式', () => {
  assert.throws(
    () => normalizeCredentialImportConfig({ profile: { images: { businessLicense: ['../secret.png'] } } }),
    /不能指向所选文件夹之外/,
  );
  assert.throws(
    () => normalizeCredentialImportConfig({ profile: { images: { businessLicense: ['/etc/passwd.png'] } } }),
    /必须填写文件夹内的相对路径/,
  );
  assert.throws(
    () => normalizeCredentialImportConfig({ profile: { images: { businessLicense: ['a.svg'] } } }),
    /不是支持的图片格式/,
  );
  assert.throws(
    () => normalizeCredentialImportConfig({ profile: { images: { businessLicense: [{ path: 'a.png', extra: 1 }] } } }),
    /包含未知字段：extra/,
  );
  assert.throws(
    () => normalizeCredentialImportConfig({ profile: { images: { businessLicense: 'a.png' } } }),
    /必须是数组/,
  );
});

test('normalizeCredentialImportConfig: 校验枚举与布尔类型', () => {
  assert.throws(() => normalizeCredentialImportConfig({ profile: { watermarkEnabled: 'yes' } }), /必须是 true 或 false/);
  assert.throws(
    () => normalizeCredentialImportConfig({ certificates: [{ validityMode: 'forever' }] }),
    /validityMode 无效/,
  );
  assert.throws(
    () => normalizeCredentialImportConfig({ employees: [{ idValidityMode: 'forever' }] }),
    /idValidityMode 无效/,
  );
  assert.throws(
    () => normalizeCredentialImportConfig({ projects: [{ projectType: 'unknown' }] }),
    /projectType 无效/,
  );
  const data = normalizeCredentialImportConfig({
    certificates: [{ validityMode: 'range', validFrom: '2024-01-01', validTo: '2025-01-01' }],
    employees: [{ idValidityMode: 'range', idValidFrom: '2020-01-01', idValidTo: '2040-01-01' }],
  });
  assert.equal(data.certificates[0].record.validFrom, '2024-01-01');
  assert.equal(data.employees[0].record.idValidFrom, '2020-01-01');
});

test('图片栏目白名单覆盖桌面 profile / certificate / employee / project / other', () => {
  assert.ok(CREDENTIAL_IMAGE_FIELD_KEYS.profile.includes('businessLicense'));
  assert.ok(CREDENTIAL_IMAGE_FIELD_KEYS.profile.includes('bankAccountLicense'));
  assert.deepEqual(CREDENTIAL_IMAGE_FIELD_KEYS.certificate, ['certificateImages']);
  assert.ok(CREDENTIAL_IMAGE_FIELD_KEYS.employee.includes('skillCertificate'));
  assert.ok(CREDENTIAL_IMAGE_FIELD_KEYS.project.includes('paymentInvoice'));
  assert.deepEqual(CREDENTIAL_IMAGE_FIELD_KEYS.other, ['otherMaterialImages']);
});

test('buildCredentialSnapshot: 聚合企业档案/证书/员工/业绩/其他与两类图片来源', () => {
  const asset = (
    id: string,
    library: string,
    name: string,
    details: Record<string, unknown>,
    files: AssetItem['files'],
    expiryDate: string | null = null,
  ): AssetItem => ({
    id,
    library,
    name,
    notes: '',
    files,
    details,
    expiryDate,
    tags: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  });
  const profile = {
    id: 'p1',
    name: '李四',
    department: '',
    position: '项目经理',
    phone: '139',
    idNumber: '110',
    professionalTitle: '高级工程师',
    gender: '男',
    education: '本科',
    school: '示例大学',
    major: '土木工程',
    introduction: '简介',
    idValidityMode: 'long-term',
    idValidFrom: '',
    idValidTo: '',
    notes: '',
    tags: [],
    certificates: [],
    certCount: 0,
    expiringCount: 0,
    expiredCount: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  } satisfies PersonnelProfile;
  const snapshot: CredentialSnapshot = buildCredentialSnapshot({
    profileRow: {
      id: 1,
      companyName: '示例建设有限公司',
      unifiedSocialCreditCode: '',
      phone: '',
      email: '',
      legalRepresentative: '张三',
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
      watermarkEnabled: true,
      watermarkContent: '',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    } as never,
    companyItems: [
      asset(
        'c1',
        'company',
        '施工资质',
        { number: 'D1', validityMode: 'range', validFrom: '2024-01-01', validTo: '2027-12-31' },
        [{ fileId: 'f1', originalName: 'cert.png', mimeType: 'image/png', size: 3, ext: '.png', fieldKey: 'certificateImages', customName: '资质图', sortOrder: 0 }],
        '2027-12-31T00:00:00.000Z',
      ),
      // 旧公司资质：无 details，仅有 expiryDate → 仍能读取为 range。
      asset('c2', 'company', '旧资质', {}, [], '2026-06-30T00:00:00.000Z'),
    ],
    projectItems: [
      asset('pj1', 'project', '示例项目', { projectType: 'service', customerName: '客户' }, [
        { fileId: 'pf1', originalName: 'contract.jpg', mimeType: 'image/jpeg', size: 2, ext: '.jpg', fieldKey: 'projectContract', customName: '', sortOrder: 0 },
      ]),
    ],
    otherItems: [asset('o1', 'other', '企业简介', {}, [])],
    personnelProfiles: [profile],
    imageRows: [
      {
        id: 'img1',
        ownerType: 'profile',
        ownerId: '1',
        fieldKey: 'businessLicense',
        fileId: 'ff1',
        originalName: 'license.png',
        mimeType: 'image/png',
        size: 4,
        ext: '.png',
        customName: '',
        sortOrder: 0,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
      },
      {
        id: 'img2',
        ownerType: 'employee',
        ownerId: 'p1',
        fieldKey: 'employeeIdPortrait',
        fileId: 'ff2',
        originalName: 'id.png',
        mimeType: 'image/png',
        size: 4,
        ext: '.png',
        customName: '身份证',
        sortOrder: 0,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
      },
    ] as never,
  });
  assert.equal(snapshot.profile.companyName, '示例建设有限公司');
  assert.equal(snapshot.profile.watermarkEnabled, true);
  assert.equal(snapshot.certificates[0].validityMode, 'range');
  assert.equal(snapshot.certificates[0].validFrom, '2024-01-01');
  assert.equal(snapshot.certificates[0].validTo, '2027-12-31');
  assert.equal(snapshot.certificates[1].validityMode, 'range');
  assert.equal(snapshot.certificates[1].validTo, '2026-06-30');
  assert.equal(snapshot.employees[0].employeeId, 'p1');
  assert.equal(snapshot.employees[0].professionalTitle, '高级工程师');
  assert.equal(snapshot.employees[0].idValidityMode, 'long-term');
  assert.equal(snapshot.projects[0].projectType, 'service');
  assert.equal(snapshot.projects[0].customerName, '客户');
  assert.equal(snapshot.otherMaterials[0].name, '企业简介');
  const profileImage = snapshot.images.find((img) => img.imageId === 'img1');
  assert.ok(profileImage);
  assert.equal(profileImage?.fileUrl, '/credential-library/images/img1/file');
  assert.equal(profileImage?.ownerType, 'profile');
  const employeeImage = snapshot.images.find((img) => img.imageId === 'img2');
  assert.equal(employeeImage?.ownerId, 'p1');
  assert.equal(employeeImage?.customName, '身份证');
  const certImage = snapshot.images.find((img) => img.ownerType === 'certificate');
  assert.equal(certImage?.fieldKey, 'certificateImages');
  assert.equal(certImage?.customName, '资质图');
  assert.equal(certImage?.fileUrl, '/credential-library/assets/company/c1/files/f1');
  const projectImage = snapshot.images.find((img) => img.ownerType === 'project');
  assert.equal(projectImage?.fileUrl, '/credential-library/assets/project/pj1/files/pf1');
});
