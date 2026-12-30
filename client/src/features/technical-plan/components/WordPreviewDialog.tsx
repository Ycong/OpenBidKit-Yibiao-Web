import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useState } from 'react';
import type { OutlineItem } from '../../../shared/types';
import type { ExportFormatConfig } from '../../../shared/types/exportFormat';
import { Button } from '../../../shared/ui/primitives';
import ContentWordPreview from './ContentWordPreview';

interface WordPreviewDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  outline: OutlineItem[];
  exportFormat?: ExportFormatConfig | null;
  projectName?: string;
}

// Word 实时预览弹窗：每次打开都会按当前正文重新生成 docx，关闭后不保留旧内容。
function WordPreviewDialog({ open, onOpenChange, title, outline, exportFormat, projectName }: WordPreviewDialogProps) {
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (open) setVersion((previous) => previous + 1);
  }, [open]);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[1px]" />
        <Dialog.Content
          className="fixed left-1/2 top-1/2 z-[101] flex h-[min(860px,calc(100vh-48px))] w-[min(1180px,calc(100vw-48px))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-[10px] border border-line bg-surface px-5 pb-5 pt-[18px] text-ink shadow-[var(--yb-shadow-lg)]"
          aria-describedby={undefined}
        >
          <div className="mb-3 flex items-start justify-between gap-4">
            <div>
              <span className="text-xs font-extrabold tracking-[0.08em] text-brand">Word 预览</span>
              <Dialog.Title className="mt-1 text-[18px] font-semibold text-ink">{title}</Dialog.Title>
            </div>
            <Dialog.Close asChild>
              <Button variant="secondary" size="lg" type="button">关闭</Button>
            </Dialog.Close>
          </div>
          {open && (
            <div className="min-h-0 flex-1 overflow-hidden rounded-[10px] border border-line bg-brand-subtle">
              <ContentWordPreview
                outline={outline}
                exportFormat={exportFormat}
                projectName={projectName}
                requestVersion={version}
                contentContext={outline}
              />
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export default WordPreviewDialog;
