import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useState } from 'react';
import type { OutlineItem } from '../../../shared/types';
import type { ExportFormatConfig } from '../../../shared/types/exportFormat';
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
        <Dialog.Content className="word-preview-dialog" aria-describedby={undefined}>
          <div className="word-preview-dialog-head">
            <div>
              <span className="section-kicker">Word 预览</span>
              <Dialog.Title>{title}</Dialog.Title>
            </div>
            <Dialog.Close className="secondary-action" type="button">关闭</Dialog.Close>
          </div>
          {open && (
            <div className="word-preview-dialog-body">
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
