export type SectionId =
  | 'dashboard'
  | 'project-summary'
  | 'bid-generation'
  | 'technical-plan'
  | 'feasibility-report'
  | 'existing-plan-expansion'
  | 'business-bid'
  | 'response-deviation-table'
  | 'dual-layer-pdf'
  | 'knowledge-base'
  | 'document-knowledge-base'
  | 'image-knowledge-base'
  | 'credential-library'
  | 'tool-asset-library'
  | 'company-qualification-library'
  | 'personnel-qualification-library'
  | 'bid-check'
  | 'duplicate-check'
  | 'rejection-check'
  | 'blind-check'
  | 'template-settings'
  | 'my-templates'
  | 'new-template'
  | 'export-format'
  | 'developer-test'
  | 'developer-multimodal-test'
  | 'developer-layout-budget-test'
  | 'developer-json-test'
  | 'developer-prompt-lab'
  | 'developer-parser-sandbox'
  | 'developer-export-preview'
  | 'developer-expansion-replace-test'
  | 'developer-opencode-agent-test'
  | 'settings'
  | 'docs'
  | 'docs-usage'
  | 'docs-config'
  | 'faq'
  | 'service-center'
  | 'notices'
  | 'changelogs'
  | 'featured-resources'
  | 'plugin-guide'
  | 'user-management'
  | 'prompt-management';

export interface AppMenuNotice {
  message: string;
  actionLabel?: string;
  externalUrl?: string;
}

export interface AppSubMenuItem {
  id: SectionId;
  label: string;
  description: string;
  icon?: 'document' | 'expand' | 'briefcase' | 'compare' | 'shield' | 'code' | 'prompt' | 'file' | 'export' | 'tool';
  notice?: AppMenuNotice;
}

export interface AppMenuItem {
  id: SectionId;
  label: string;
  description: string;
  children?: AppSubMenuItem[];
  notice?: AppMenuNotice;
}
