// 资信库页面（对标桌面 credential-library）：企业基本信息/介绍/资质/员工/业绩/财务/其他/水印。
// 证书复用公司资质库（AssetItem company）、员工复用人员资质库（PersonnelProfile/PersonnelCertificate），
// 因此既有「公司资质库」「人员资质库」页面与数据保持不变；本页面补充桌面版的企业档案、业绩、其他资料和分类图片。
import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import ConfirmDialog from '../../../components/ConfirmDialog';
import { useToast } from '../../../shared/ui';
import {
  addCredentialImages,
  deleteCredentialCertificate,
  deleteCredentialImage,
  deleteCredentialOtherMaterial,
  deleteCredentialProject,
  importCredentialLibrary,
  saveCredentialProfile,
  updateCredentialImage,
  useCredentialSnapshot,
} from '../api/credentialLibrary';
import { useDeleteProfile } from '../../personnel/api/personnel';
import CredentialImageField from '../components/CredentialImageField';
import CredentialRecordDialog, { type CredentialRecordDialogType } from '../components/CredentialRecordDialog';
import CredentialAssetImagesDialog, { type CredentialAssetImageTarget } from '../components/CredentialAssetImagesDialog';
import CredentialEmployeeDialog from '../components/CredentialEmployeeDialog';
import {
  CERTIFICATE_IMAGE_FIELDS,
  EMPTY_CREDENTIAL_PROFILE,
  OTHER_IMAGE_FIELDS,
  PROFILE_QUALIFICATION_IMAGE_FIELDS,
  PROJECT_IMAGE_FIELDS,
  PROJECT_TYPE_LABELS,
  type CredentialCertificate,
  type CredentialImage,
  type CredentialOtherMaterial,
  type CredentialProfile,
  type CredentialProject,
  type CredentialSnapshot,
  type CredentialTab,
} from '../types';

const TABS: Array<{ id: CredentialTab; label: string }> = [
  { id: 'basic', label: '基本信息' },
  { id: 'intro', label: '公司介绍' },
  { id: 'qualification', label: '资质' },
  { id: 'employee', label: '员工' },
  { id: 'project', label: '业绩' },
  { id: 'finance', label: '财务信息' },
  { id: 'other', label: '其他' },
  { id: 'watermark', label: '水印' },
];

type RecordDialogState = {
  type: CredentialRecordDialogType;
  record: CredentialCertificate | CredentialProject | CredentialOtherMaterial | null;
};

interface PendingDelete {
  title: string;
  description: string;
  run: () => Promise<void>;
}

function CredentialLibraryPage() {
  const { showToast } = useToast();
  const qc = useQueryClient();
  const { data: snapshot, isLoading, refetch } = useCredentialSnapshot();
  const deleteProfile = useDeleteProfile();

  const [activeTab, setActiveTab] = useState<CredentialTab>('basic');
  const [profile, setProfile] = useState<CredentialProfile>(EMPTY_CREDENTIAL_PROFILE);
  const [profileStatus, setProfileStatus] = useState('');
  const [employeeSearch, setEmployeeSearch] = useState('');
  const [projectSearch, setProjectSearch] = useState('');
  const [recordDialog, setRecordDialog] = useState<RecordDialogState | null>(null);
  const [employeeDialog, setEmployeeDialog] = useState<{ employeeId: string | null } | null>(null);
  const [assetImageTarget, setAssetImageTarget] = useState<CredentialAssetImageTarget | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importJson, setImportJson] = useState<File | null>(null);
  const [importImages, setImportImages] = useState<File[]>([]);
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    if (snapshot?.profile) setProfile(snapshot.profile);
  }, [snapshot?.profile]);

  const applySnapshot = (next: CredentialSnapshot) => {
    qc.setQueryData(['credential-library', 'snapshot'], next);
    qc.invalidateQueries({ queryKey: ['credential-library', 'facts'] });
    qc.invalidateQueries({ queryKey: ['asset-library'] });
    qc.invalidateQueries({ queryKey: ['personnel'] });
  };

  const refreshSnapshot = async () => {
    const result = await refetch();
    if (result.data) applySnapshot(result.data);
  };

  const images = snapshot?.images || [];
  const certificates = snapshot?.certificates || [];
  const employees = snapshot?.employees || [];
  const projects = snapshot?.projects || [];
  const otherMaterials = snapshot?.otherMaterials || [];

  const visibleEmployees = useMemo(() => {
    const keyword = employeeSearch.trim().toLowerCase();
    if (!keyword) return employees;
    return employees.filter((item) => [
      item.name, item.idNumber, item.position, item.professionalTitle, item.phone, item.education, item.major,
    ].some((value) => String(value || '').toLowerCase().includes(keyword)));
  }, [employeeSearch, employees]);

  const visibleProjects = useMemo(() => {
    const keyword = projectSearch.trim().toLowerCase();
    if (!keyword) return projects;
    return projects.filter((item) => [
      item.projectName, item.projectNumber, item.customerName, item.projectManager, item.projectStatus,
    ].some((value) => String(value || '').toLowerCase().includes(keyword)));
  }, [projectSearch, projects]);

  const profileImagesOf = (fieldKey: string): CredentialImage[] => images
    .filter((image) => image.ownerType === 'profile' && image.fieldKey === fieldKey)
    .sort((a, b) => a.sortOrder - b.sortOrder);

  const runProfileSave = async (field: keyof CredentialProfile, value: CredentialProfile[keyof CredentialProfile]) => {
    try {
      setProfileStatus('保存中…');
      const next = await saveCredentialProfile({ [field]: value } as Partial<CredentialProfile>);
      applySnapshot(next);
      setProfileStatus('已保存');
    } catch (error) {
      setProfileStatus('');
      showToast(error instanceof Error ? error.message : '保存企业档案失败', 'error');
    }
  };

  const saveProfileIfChanged = (field: keyof CredentialProfile) => {
    if (!snapshot) return;
    if (snapshot.profile[field] === profile[field]) return;
    void runProfileSave(field, profile[field]);
  };

  const updateProfile = <K extends keyof CredentialProfile>(field: K, value: CredentialProfile[K]) => {
    setProfile((current) => ({ ...current, [field]: value }));
  };

  const handleProfileImageUpload = async (fieldKey: string, files: File[]) => {
    try {
      applySnapshot(await addCredentialImages('profile', '1', fieldKey, files));
    } catch (error) {
      showToast(error instanceof Error ? error.message : '上传图片失败', 'error');
      throw error;
    }
  };

  const handleProfileImageDelete = async (image: CredentialImage) => {
    try {
      applySnapshot(await deleteCredentialImage(image.imageId));
      showToast('已删除图片', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '删除图片失败', 'error');
    }
  };

  const handleProfileImageRename = async (image: CredentialImage, customName: string) => {
    try {
      applySnapshot(await updateCredentialImage(image.imageId, { customName }));
    } catch (error) {
      showToast(error instanceof Error ? error.message : '重命名失败', 'error');
    }
  };

  const renderProfileImageField = (fieldKey: string, title: string, hint?: string) => (
    <CredentialImageField
      title={title}
      hint={hint}
      fieldKey={fieldKey}
      images={profileImagesOf(fieldKey)}
      onUpload={handleProfileImageUpload}
      onDelete={handleProfileImageDelete}
      onRename={handleProfileImageRename}
    />
  );

  const textField = (
    label: string,
    field: keyof CredentialProfile,
    options: { type?: string; placeholder?: string; wide?: boolean; rows?: number; hint?: string; min?: number } = {},
  ) => (
    <label className={`credential-form-field${options.wide ? ' is-wide' : ''}`}>
      <span>{label}</span>
      {options.rows ? (
        <textarea
          rows={options.rows}
          value={String(profile[field] ?? '')}
          placeholder={options.placeholder}
          onChange={(event) => updateProfile(field, event.target.value as never)}
          onBlur={() => saveProfileIfChanged(field)}
        />
      ) : (
        <input
          type={options.type || 'text'}
          min={options.min}
          value={String(profile[field] ?? '')}
          placeholder={options.placeholder}
          onChange={(event) => updateProfile(field, event.target.value as never)}
          onBlur={() => saveProfileIfChanged(field)}
        />
      )}
      {options.hint ? <small>{options.hint}</small> : null}
    </label>
  );

  const certificateImages = (certificateId: string) => images
    .filter((image) => image.ownerType === 'certificate' && image.ownerId === certificateId);
  const employeeImages = (employeeId: string) => images
    .filter((image) => image.ownerType === 'employee' && image.ownerId === employeeId);
  const projectImages = (projectId: string) => images
    .filter((image) => image.ownerType === 'project' && image.ownerId === projectId);
  const otherImages = (materialId: string) => images
    .filter((image) => image.ownerType === 'other' && image.ownerId === materialId);

  const confirmDelete = async () => {
    if (!pendingDelete || deleting) return;
    setDeleting(true);
    try {
      await pendingDelete.run();
      setPendingDelete(null);
    } catch (error) {
      showToast(error instanceof Error ? error.message : '删除失败', 'error');
    } finally {
      setDeleting(false);
    }
  };

  const askDeleteCertificate = (cert: CredentialCertificate) => {
    setPendingDelete({
      title: '删除证书',
      description: `确认删除「${cert.name || '未命名证书'}」？其全部图片将被清除，此操作不可撤销。`,
      run: async () => {
        applySnapshot(await deleteCredentialCertificate(cert.certificateId));
        showToast('已删除证书', 'success');
      },
    });
  };

  const askDeleteEmployee = (employeeId: string, name: string) => {
    setPendingDelete({
      title: '删除员工',
      description: `确认删除「${name || '未命名人员'}」？其全部证书、人员图片将被清除，此操作不可撤销。`,
      run: async () => {
        await deleteProfile.mutateAsync(employeeId);
        await refreshSnapshot();
        showToast('已删除员工', 'success');
      },
    });
  };

  const askDeleteProject = (project: CredentialProject) => {
    setPendingDelete({
      title: '删除业绩',
      description: `确认删除「${project.projectName || '未命名项目'}」？其全部图片将被清除，此操作不可撤销。`,
      run: async () => {
        applySnapshot(await deleteCredentialProject(project.projectId));
        showToast('已删除业绩', 'success');
      },
    });
  };

  const askDeleteOther = (material: CredentialOtherMaterial) => {
    setPendingDelete({
      title: '删除其他资料',
      description: `确认删除「${material.name || '未命名资料'}」？其全部图片将被清除，此操作不可撤销。`,
      run: async () => {
        applySnapshot(await deleteCredentialOtherMaterial(material.materialId));
        showToast('已删除资料', 'success');
      },
    });
  };

  const handleImport = async () => {
    if (!importJson || importing) {
      if (!importJson) showToast('请选择 credential-library.json', 'info');
      return;
    }
    setImporting(true);
    try {
      const result = await importCredentialLibrary(importJson, importImages);
      applySnapshot(result.snapshot);
      setImportOpen(false);
      setImportJson(null);
      setImportImages([]);
      const { counts, fileDeleteFailures } = result;
      showToast(
        `导入完成：${counts.certificates} 个证书、${counts.employees} 名员工、${counts.projects} 项业绩、${counts.otherMaterials} 条其他资料、${counts.images} 张图片`,
        'success',
      );
      if (fileDeleteFailures.length) {
        showToast(`数据已导入，但有 ${fileDeleteFailures.length} 个旧图片文件未能清理`, 'error');
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : '导入资信库失败', 'error');
    } finally {
      setImporting(false);
    }
  };

  if (isLoading) {
    return (
      <div className="asset-library-page">
        <div className="asset-library-empty">正在读取资信库…</div>
      </div>
    );
  }

  return (
    <div className="asset-library-page credential-library-page">
      <div className="asset-library-shell credential-library-shell">
        <header className="asset-library-head credential-library-head">
          <div className="asset-library-head-text">
            <span className="section-kicker">知识库</span>
            <h2>资信库</h2>
            <p>集中维护一家企业的企业档案、资质、员工、业绩、财务和其他原始资料；公司资质与人员证书和既有资质库同源。</p>
          </div>
          <div className="credential-library-summary">
            <span className="credential-library-company">{profile.companyName || '未填写公司名称'}</span>
            <small>{employees.length} 名员工 · {projects.length} 项业绩 · {images.length} 张图片</small>
            <button type="button" className="secondary-action" onClick={() => setImportOpen(true)}>导入测试数据</button>
          </div>
        </header>

        <div className="credential-tabbar" role="tablist" aria-label="资信库分类">
          {TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              className={`credential-tab${activeTab === tab.id ? ' is-active' : ''}`}
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="credential-library-panel" role="tabpanel">
          {activeTab === 'basic' ? (
            <section className="credential-section-card">
              <div className="credential-section-head">
                <div><strong>企业基本信息</strong><small>当前资信库固定维护一家企业，所有字段均可留空；离开输入框即自动保存。</small></div>
                <span className="credential-save-status" aria-live="polite">{profileStatus}</span>
              </div>
              <div className="credential-form-grid">
                {textField('公司名称', 'companyName')}
                {textField('统一社会信用代码', 'unifiedSocialCreditCode')}
                {textField('电话', 'phone', { type: 'tel' })}
                {textField('邮箱', 'email', { type: 'email' })}
                {textField('邮政编码', 'postalCode')}
                {textField('传真', 'fax', { type: 'tel' })}
                {textField('法定代表人', 'legalRepresentative')}
                {textField('法定代表人身份证号', 'legalRepresentativeIdNumber')}
                {textField('注册资本', 'registeredCapital', { placeholder: '如：1000万元' })}
                {textField('经营期限开始', 'operatingPeriodStart', { type: 'date' })}
                {textField('经营期限结束', 'operatingPeriodEnd', { type: 'date' })}
                {textField('所在行业', 'industry')}
                {textField('公司性质', 'companyType')}
                {textField('参保人数', 'insuredEmployeeCount', { type: 'number', min: 0 })}
                {textField('上年度从业人员（人）', 'lastYearEmployeeCount', { type: 'number', min: 0 })}
                {textField('上年度营业收入（万元）', 'lastYearRevenue', { placeholder: '按万元填写，如：1200' })}
                {textField('上年度资产总额（万元）', 'lastYearTotalAssets', { placeholder: '按万元填写，如：800' })}
                {textField('地址', 'address', { wide: true })}
                {textField('经营范围', 'businessScope', { wide: true, rows: 5 })}
              </div>
            </section>
          ) : null}

          {activeTab === 'intro' ? (
            <div className="credential-panel-stack">
              <section className="credential-section-card">
                <div className="credential-section-head">
                  <div><strong>公司介绍</strong><small>用于统一维护企业简介、优势和服务能力。</small></div>
                  <span className="credential-save-status">{profileStatus}</span>
                </div>
                {textField('公司介绍', 'companyIntro', { rows: 10 })}
              </section>
              {renderProfileImageField('officeEnvironment', '办公环境', '支持上传多张办公室、生产场地或服务环境原图。')}
            </div>
          ) : null}

          {activeTab === 'qualification' ? (
            <div className="credential-panel-stack">
              <div className="credential-qualification-grid">
                {PROFILE_QUALIFICATION_IMAGE_FIELDS.map((item) => (
                  <div key={item.fieldKey}>{renderProfileImageField(item.fieldKey, item.title)}</div>
                ))}
              </div>
              <section className="credential-section-card">
                <div className="credential-list-toolbar">
                  <div><strong>其他证书</strong><small>自定义证书名称、编号和有效期，证书图片支持多张；与「公司资质库」为同一份数据。</small></div>
                  <button type="button" className="primary-action" onClick={() => setRecordDialog({ type: 'certificate', record: null })}>新增证书</button>
                </div>
                {certificates.length ? (
                  <div className="credential-table-wrap">
                    <table className="credential-table">
                      <thead>
                        <tr><th>名称</th><th>编号</th><th>有效期</th><th>图片</th><th>操作</th></tr>
                      </thead>
                      <tbody>
                        {certificates.map((item) => (
                          <tr key={item.certificateId}>
                            <td><strong>{item.name || '未命名证书'}</strong></td>
                            <td>{item.number || '—'}</td>
                            <td>{item.validityMode === 'long-term' ? '长期' : item.validityMode === 'range' ? [item.validFrom, item.validTo].filter(Boolean).join(' 至 ') || '—' : '—'}</td>
                            <td>{certificateImages(item.certificateId).length} 张</td>
                            <td className="credential-table-actions">
                              <button type="button" className="text-button" onClick={() => setRecordDialog({ type: 'certificate', record: item })}>编辑</button>
                              <button type="button" className="text-button" onClick={() => setAssetImageTarget({ library: 'company', itemId: item.certificateId, title: item.name || '未命名证书', fields: CERTIFICATE_IMAGE_FIELDS })}>图片</button>
                              <button type="button" className="text-button is-danger" onClick={() => askDeleteCertificate(item)}>删除</button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="credential-inline-empty">暂无其他证书。营业执照等固定资料可在上方上传；自定义证书从这里新增。</p>
                )}
              </section>
            </div>
          ) : null}

          {activeTab === 'employee' ? (
            <section className="credential-section-card credential-list-card">
              <div className="credential-list-toolbar">
                <div><strong>员工档案</strong><small>集中维护人员信息、身份证明、劳动关系和技能证书；与「人员资质库」为同一份数据。</small></div>
                <div className="credential-list-actions">
                  <input type="search" value={employeeSearch} placeholder="搜索姓名、职务、身份证号" onChange={(event) => setEmployeeSearch(event.target.value)} />
                  <button type="button" className="primary-action" onClick={() => setEmployeeDialog({ employeeId: null })}>新增员工</button>
                </div>
              </div>
              {visibleEmployees.length ? (
                <div className="credential-table-wrap">
                  <table className="credential-table">
                    <thead>
                      <tr><th>姓名</th><th>职务 / 职称</th><th>联系电话</th><th>学历 / 专业</th><th>证书 / 图片</th><th>操作</th></tr>
                    </thead>
                    <tbody>
                      {visibleEmployees.map((item) => (
                        <tr key={item.employeeId}>
                          <td><strong>{item.name || '未命名人员'}</strong><small>{item.idNumber || '未填写身份证号'}</small></td>
                          <td>{[item.position, item.professionalTitle].filter(Boolean).join(' / ') || '—'}</td>
                          <td>{item.phone || '—'}</td>
                          <td>{[item.education, item.major].filter(Boolean).join(' / ') || '—'}</td>
                          <td>{item.certificates?.length || 0} 本 / {employeeImages(item.employeeId).length} 张</td>
                          <td className="credential-table-actions">
                            <button type="button" className="text-button" onClick={() => setEmployeeDialog({ employeeId: item.employeeId })}>编辑</button>
                            <button type="button" className="text-button is-danger" onClick={() => askDeleteEmployee(item.employeeId, item.name)}>删除</button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="credential-inline-empty">{employeeSearch ? '没有匹配的员工，请调整搜索关键词。' : '暂无员工档案，点击“新增员工”录入人员信息和证明材料。'}</p>
              )}
            </section>
          ) : null}

          {activeTab === 'project' ? (
            <section className="credential-section-card credential-list-card">
              <div className="credential-list-toolbar">
                <div><strong>项目业绩</strong><small>维护合同、中标、验收和回款材料。</small></div>
                <div className="credential-list-actions">
                  <input type="search" value={projectSearch} placeholder="搜索项目、客户或负责人" onChange={(event) => setProjectSearch(event.target.value)} />
                  <button type="button" className="primary-action" onClick={() => setRecordDialog({ type: 'project', record: null })}>新增业绩</button>
                </div>
              </div>
              {visibleProjects.length ? (
                <div className="credential-table-wrap">
                  <table className="credential-table">
                    <thead>
                      <tr><th>项目名称</th><th>客户 / 类型</th><th>负责人</th><th>合同金额</th><th>状态</th><th>图片</th><th>操作</th></tr>
                    </thead>
                    <tbody>
                      {visibleProjects.map((item) => (
                        <tr key={item.projectId}>
                          <td><strong>{item.projectName || '未命名项目'}</strong><small>{item.projectNumber || '未填写项目编号'}</small></td>
                          <td>{[item.customerName, PROJECT_TYPE_LABELS[item.projectType]].filter(Boolean).join(' / ') || '—'}</td>
                          <td>{item.projectManager || '—'}</td>
                          <td>{item.contractAmount || '—'}</td>
                          <td>{item.projectStatus || '—'}</td>
                          <td>{projectImages(item.projectId).length} 张</td>
                          <td className="credential-table-actions">
                            <button type="button" className="text-button" onClick={() => setRecordDialog({ type: 'project', record: item })}>编辑</button>
                            <button type="button" className="text-button" onClick={() => setAssetImageTarget({ library: 'project', itemId: item.projectId, title: item.projectName || '未命名项目', fields: PROJECT_IMAGE_FIELDS })}>图片</button>
                            <button type="button" className="text-button is-danger" onClick={() => askDeleteProject(item)}>删除</button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="credential-inline-empty">{projectSearch ? '没有匹配的业绩，请调整搜索关键词。' : '暂无项目业绩，点击“新增业绩”录入项目和证明材料。'}</p>
              )}
            </section>
          ) : null}

          {activeTab === 'finance' ? (
            <div className="credential-panel-stack">
              {([
                { title: '纳税证明', dateKey: 'taxCertificateDate', noteKey: 'taxCertificateNote', imageKey: 'taxCertificate' },
                { title: '财务审计报告', dateKey: 'auditReportDate', noteKey: 'auditReportNote', imageKey: 'auditReport' },
                { title: '社保缴纳证明', dateKey: 'socialSecurityCertificateDate', noteKey: 'socialSecurityCertificateNote', imageKey: 'socialSecurityCertificate' },
              ] as const).map((proof) => (
                <section className="credential-section-card" key={proof.imageKey}>
                  <div className="credential-section-head">
                    <div><strong>{proof.title}</strong><small>当前类别保存一条信息，图片可上传多张。</small></div>
                    <span className="credential-save-status">{profileStatus}</span>
                  </div>
                  <div className="credential-form-grid">
                    {textField('信息时间', proof.dateKey, { type: 'date' })}
                    {textField('备注', proof.noteKey, { wide: true, rows: 3 })}
                  </div>
                  {renderProfileImageField(proof.imageKey, `${proof.title}图片`)}
                </section>
              ))}
              <section className="credential-section-card">
                <div className="credential-section-head">
                  <div><strong>开户行信息</strong><small>维护企业基本账户及开户许可证原图。</small></div>
                  <span className="credential-save-status">{profileStatus}</span>
                </div>
                <div className="credential-form-grid">
                  {textField('开户名称', 'bankAccountName')}
                  {textField('银行账号', 'bankAccountNumber')}
                  {textField('开户银行', 'bankName')}
                  {textField('银行行号', 'bankRoutingNumber')}
                </div>
                {renderProfileImageField('bankAccountLicense', '开户许可证')}
              </section>
            </div>
          ) : null}

          {activeTab === 'other' ? (
            <section className="credential-section-card credential-list-card">
              <div className="credential-list-toolbar">
                <div><strong>其他资料</strong><small>保存未归入固定分类的图片资料和备注。</small></div>
                <button type="button" className="primary-action" onClick={() => setRecordDialog({ type: 'other', record: null })}>新增资料</button>
              </div>
              {otherMaterials.length ? (
                <div className="credential-table-wrap">
                  <table className="credential-table">
                    <thead>
                      <tr><th>资料名称</th><th>备注</th><th>图片</th><th>操作</th></tr>
                    </thead>
                    <tbody>
                      {otherMaterials.map((item) => (
                        <tr key={item.materialId}>
                          <td><strong>{item.name || '未命名资料'}</strong></td>
                          <td>{item.note || '—'}</td>
                          <td>{otherImages(item.materialId).length} 张</td>
                          <td className="credential-table-actions">
                            <button type="button" className="text-button" onClick={() => setRecordDialog({ type: 'other', record: item })}>编辑</button>
                            <button type="button" className="text-button" onClick={() => setAssetImageTarget({ library: 'other', itemId: item.materialId, title: item.name || '未命名资料', fields: OTHER_IMAGE_FIELDS })}>图片</button>
                            <button type="button" className="text-button is-danger" onClick={() => askDeleteOther(item)}>删除</button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="credential-inline-empty">暂无其他资料，点击“新增资料”保存自定义名称、图片和备注。</p>
              )}
            </section>
          ) : null}

          {activeTab === 'watermark' ? (
            <section className="credential-section-card">
              <div className="credential-section-head">
                <div><strong>图片水印</strong><small>工作区始终保存用户上传的原图；后续使用图片时再按此配置添加水印。</small></div>
                <span className="credential-save-status">{profileStatus}</span>
              </div>
              <div className="credential-switch-row">
                <div>
                  <strong>自动添加水印</strong>
                  <small>{profile.watermarkEnabled ? '使用资信图片时自动添加水印' : '使用资信图片时保持原图'}</small>
                </div>
                <input
                  type="checkbox"
                  role="switch"
                  aria-checked={profile.watermarkEnabled}
                  checked={profile.watermarkEnabled}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    updateProfile('watermarkEnabled', checked);
                    void runProfileSave('watermarkEnabled', checked);
                  }}
                />
              </div>
              <div className="credential-form-grid">
                {textField('水印内容', 'watermarkContent', { rows: 5, hint: '例如：仅限某某项目投标使用' })}
              </div>
            </section>
          ) : null}
        </div>
      </div>

      <CredentialRecordDialog
        open={Boolean(recordDialog)}
        type={recordDialog?.type || 'certificate'}
        record={recordDialog?.record || null}
        onClose={() => setRecordDialog(null)}
        onSnapshot={applySnapshot}
      />

      <CredentialAssetImagesDialog
        target={assetImageTarget}
        images={images}
        onClose={() => setAssetImageTarget(null)}
        onSnapshot={applySnapshot}
      />

      <CredentialEmployeeDialog
        open={Boolean(employeeDialog)}
        employee={employeeDialog?.employeeId
          ? employees.find((item) => item.employeeId === employeeDialog.employeeId) || null
          : null}
        images={images}
        onClose={() => setEmployeeDialog(null)}
        onSnapshot={applySnapshot}
        onRefresh={refreshSnapshot}
      />

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title={pendingDelete?.title || '确认删除'}
        description={pendingDelete?.description}
        confirmText="删除"
        busy={deleting}
        onConfirm={() => void confirmDelete()}
        onCancel={() => { if (!deleting) setPendingDelete(null); }}
      />

      <Dialog.Root open={importOpen} onOpenChange={(next) => { if (!next && !importing) setImportOpen(false); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="content-regenerate-modal" />
          <Dialog.Content className="credential-dialog" aria-describedby={undefined}>
            <header className="credential-dialog-head">
              <div>
                <Dialog.Title>导入测试数据</Dialog.Title>
                <Dialog.Description>
                  选择 credential-library.json 与其中引用的图片文件。导入会完整替换当前资信库文本、记录和原图（公司资质库与人员资质库也会被替换），需先在设置中开启开发者模式。
                </Dialog.Description>
              </div>
              <Dialog.Close className="detail-help-close" type="button" aria-label="关闭" disabled={importing}>×</Dialog.Close>
            </header>
            <div className="credential-dialog-body credential-form-grid">
              <label className="credential-form-field is-wide">
                <span>credential-library.json</span>
                <input
                  type="file"
                  accept="application/json,.json"
                  disabled={importing}
                  onChange={(event) => setImportJson(event.target.files?.[0] || null)}
                />
                {importJson ? <small>已选择：{importJson.name}</small> : null}
              </label>
              <label className="credential-form-field is-wide">
                <span>图片文件</span>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/jpg,image/webp,image/gif,image/bmp"
                  multiple
                  disabled={importing}
                  onChange={(event) => setImportImages(Array.from(event.target.files || []))}
                />
                <small>可一次选择多张；文件名需与 JSON 中图片路径的文件名一致（如 images/license.png 对应 license.png）。{importImages.length ? ` 已选择 ${importImages.length} 张。` : ''}</small>
              </label>
            </div>
            <footer className="credential-dialog-actions">
              <button type="button" className="secondary-action" onClick={() => setImportOpen(false)} disabled={importing}>取消</button>
              <button type="button" className="danger-action" onClick={() => void handleImport()} disabled={importing || !importJson}>
                {importing ? '导入中…' : '完整替换并导入'}
              </button>
            </footer>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}

export default CredentialLibraryPage;
