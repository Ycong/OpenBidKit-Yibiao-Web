import { useCallback, useEffect } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import type { SectionId } from '../shared/types/navigation';
import { parseEditingTemplateId, sectionIdToPath, type SectionRouteParams } from './routes/sectionRoutes';
import { getAppMenuItemById } from './menuConfig';
import { canAccessSection } from '../shared/permissions';
import { useAuth } from '../shared/api/auth';
import DashboardPage from '../features/dashboard/pages/DashboardPage';
import ProjectSummaryPage from '../features/dashboard/pages/ProjectSummaryPage';
import UserManagementPage from '../features/user-management/pages/UserManagementPage';
import PromptManagementPage from '../features/prompt-management/pages/PromptManagementPage';
import BusinessBidPage from '../features/business-bid/pages/BusinessBidPage';
import ContentExpansionReplaceTestPage from '../features/developer/pages/ContentExpansionReplaceTestPage';
import DeveloperDemoPage, { isDeveloperDemoSection } from '../features/developer/pages/DeveloperDemoPage';
import OpenCodeAgentTestPage from '../features/developer/pages/OpenCodeAgentTestPage';
import DeveloperTestPage from '../features/developer/pages/DeveloperTestPage';
import DeveloperMultimodalTestPage from '../features/developer/pages/DeveloperMultimodalTestPage';
import ContentLayoutBudgetTestPage from '../features/developer/pages/ContentLayoutBudgetTestPage';
import ExportFormatPage from '../features/export-format/pages/ExportFormatPage';
import MyTemplatesPage from '../features/export-format/pages/MyTemplatesPage';
import DuplicateCheckPage from '../features/duplicate-check/pages/DuplicateCheckPage';
import KnowledgeBasePage from '../features/knowledge-base/pages/KnowledgeBasePage';
import ImageKnowledgeBasePage from '../features/knowledge-base/pages/ImageKnowledgeBasePage';
import AssetLibraryPage from '../features/asset-library/pages/AssetLibraryPage';
import CredentialLibraryPage from '../features/credential-library/pages/CredentialLibraryPage';
import PersonnelLibraryPage from '../features/personnel/pages/PersonnelLibraryPage';
import RejectionCheckPage from '../features/rejection-check/pages/RejectionCheckPage';
import BlindCheckPage from '../features/blind-check/pages/BlindCheckPage';
import SettingsPage from '../features/settings/pages/SettingsPage';
import DocsPage from '../features/docs/pages/DocsPage';
import FaqPage from '../features/feedback/pages/FaqPage';
import TechnicalPlanHome from '../features/technical-plan/pages/TechnicalPlanHome';
import FeasibilityReportHome from '../features/feasibility-report/pages/FeasibilityReportHome';
import SecondaryMenuPage from '../shared/ui/SecondaryMenuPage';
import ResponseDeviationWorkbenchPage from '../features/response-deviation/pages/ResponseDeviationWorkbenchPage';
import NoticesPage from '../features/remote-content/pages/NoticesPage';
import ChangelogsPage from '../features/remote-content/pages/ChangelogsPage';
import FeaturedResourcesPage from '../features/remote-content/pages/FeaturedResourcesPage';
import PluginGuidePage from '../features/remote-content/pages/PluginGuidePage';
import DualLayerPdfPage from '../features/dual-layer-pdf/pages/DualLayerPdfPage';

interface AppRouterProps {
  activeSection: SectionId;
  developerMode: boolean;
  onDeveloperModeChange: (developerMode: boolean) => void;
  onSectionChange: (section: SectionId, params?: SectionRouteParams) => void;
  registerLeaveGuard?: (guard: ((nextSection?: string) => Promise<boolean>) | null) => void;
}

function AppRouter({ activeSection, developerMode, onDeveloperModeChange, onSectionChange, registerLeaveGuard }: AppRouterProps) {
  const { user } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const params = useParams<{ step?: string; tab?: string; articleId?: string; projectId?: string }>();
  const activeMenuItem = getAppMenuItemById(activeSection, developerMode);
  const editingTemplateId = parseEditingTemplateId(location.pathname);

  const onWorkflowStepChange = useCallback((step: string, options?: { replace?: boolean }) => {
    const target = sectionIdToPath(activeSection, { step });
    if (location.pathname.replace(/\/+$/, '') !== target) {
      navigate(target, { replace: options?.replace });
    }
  }, [activeSection, location.pathname, navigate]);

  // 可访问性回退：当前 section 无权访问时回到仪表盘（处理直链/权限被改后落地）。
  useEffect(() => {
    if (activeSection !== 'dashboard' && !canAccessSection(user?.role, user?.modules, activeSection)) {
      onSectionChange('dashboard');
    }
  }, [activeSection, user?.role, user?.modules, onSectionChange]);

  if (activeMenuItem?.children?.length) {
    return <SecondaryMenuPage menuItem={activeMenuItem} onNavigate={onSectionChange} />;
  }

  if (isDeveloperDemoSection(activeSection)) {
    return <DeveloperDemoPage sectionId={activeSection} />;
  }

  switch (activeSection) {
    case 'dashboard':
      return <DashboardPage onSectionChange={onSectionChange} />;
    case 'project-summary':
      return <ProjectSummaryPage onSectionChange={onSectionChange} />;
    case 'user-management':
      return <UserManagementPage />;
    case 'prompt-management':
      return <PromptManagementPage />;
    case 'technical-plan':
      return (
        <TechnicalPlanHome
          workflowKind="technical-plan"
          registerLeaveGuard={registerLeaveGuard}
          onSectionChange={onSectionChange}
          urlStep={params.step}
          onStepChange={onWorkflowStepChange}
        />
      );
    case 'feasibility-report':
      return (
        <FeasibilityReportHome
          registerLeaveGuard={registerLeaveGuard}
          urlStep={params.step}
          onStepChange={onWorkflowStepChange}
        />
      );
    case 'existing-plan-expansion':
      return (
        <TechnicalPlanHome
          workflowKind="existing-plan-expansion"
          registerLeaveGuard={registerLeaveGuard}
          onSectionChange={onSectionChange}
          urlStep={params.step}
          onStepChange={onWorkflowStepChange}
        />
      );
    case 'business-bid':
      return <BusinessBidPage />;
    case 'response-deviation-table':
      return <ResponseDeviationWorkbenchPage />;
    case 'dual-layer-pdf':
      return <DualLayerPdfPage />;
    case 'document-knowledge-base':
      return <KnowledgeBasePage />;
    case 'image-knowledge-base':
      return <ImageKnowledgeBasePage onBack={() => onSectionChange('knowledge-base')} />;
    case 'credential-library':
      return <CredentialLibraryPage />;
    case 'tool-asset-library':
      return <AssetLibraryPage library="tool" />;
    case 'company-qualification-library':
      return <AssetLibraryPage library="company" />;
    case 'personnel-qualification-library':
      return <PersonnelLibraryPage />;
    case 'duplicate-check':
      return <DuplicateCheckPage />;
    case 'rejection-check':
      return <RejectionCheckPage />;
    case 'blind-check':
      return <BlindCheckPage />;
    case 'my-templates':
      return editingTemplateId
        ? <ExportFormatPage mode="edit" templateId={editingTemplateId} onBack={() => onSectionChange('my-templates')} />
        : (
          <MyTemplatesPage
            onCreateTemplate={() => onSectionChange('new-template')}
            onEditTemplate={(templateId) => onSectionChange('my-templates', { templateId })}
          />
        );
    case 'new-template':
      return <ExportFormatPage mode="create" />;
    case 'export-format':
      return <ExportFormatPage mode="create" />;
    case 'developer-test':
      return null;
    case 'developer-multimodal-test':
      return <DeveloperMultimodalTestPage />;
    case 'developer-layout-budget-test':
      return <ContentLayoutBudgetTestPage />;
    case 'developer-json-test':
      return <DeveloperTestPage />;
    case 'developer-expansion-replace-test':
      return <ContentExpansionReplaceTestPage />;
    case 'developer-opencode-agent-test':
      return <OpenCodeAgentTestPage />;
    case 'settings':
      return <SettingsPage onDeveloperModeChange={onDeveloperModeChange} />;
    case 'docs-usage':
      return <DocsPage section="usage" />;
    case 'docs-config':
      return <DocsPage section="config" />;
    case 'faq':
      return <FaqPage />;
    case 'notices':
      return <NoticesPage />;
    case 'changelogs':
      return <ChangelogsPage />;
    case 'featured-resources':
      return <FeaturedResourcesPage />;
    case 'plugin-guide':
      return <PluginGuidePage onSectionChange={onSectionChange} />;
    default:
      return null;
  }
}

export default AppRouter;
