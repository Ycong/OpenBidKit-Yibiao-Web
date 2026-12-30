import { ChevronLeft, ChevronRight, FileText, List } from 'lucide-react';

/** 工具条图标（lucide-react 语义图标，替代旧手写 svg）。 */
export function ToolbarArrowLeftIcon() {
  return <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />;
}

export function ToolbarArrowRightIcon() {
  return <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />;
}

export function ToolbarDocumentIcon() {
  return <FileText className="h-3.5 w-3.5" aria-hidden="true" />;
}

export function ToolbarOutlineIcon() {
  return <List className="h-3.5 w-3.5" aria-hidden="true" />;
}
