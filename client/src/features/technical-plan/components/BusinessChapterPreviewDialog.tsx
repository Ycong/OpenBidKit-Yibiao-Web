import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useState } from 'react';
import { Button } from '../../../shared/ui/primitives';
import BusinessChapterWordPreview from './BusinessChapterWordPreview';

interface BusinessChapterPreviewDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  nodeId: string;
  title: string;
}

export default function BusinessChapterPreviewDialog({
  open,
  onOpenChange,
  nodeId,
  title,
}: BusinessChapterPreviewDialogProps) {
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (open) setVersion((value) => value + 1);
  }, [open, nodeId]);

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
              <span className="text-xs font-extrabold tracking-[0.08em] text-brand">商务章节 Word 预览</span>
              <Dialog.Title className="mt-1 text-[18px] font-semibold text-ink">{title}</Dialog.Title>
            </div>
            <Dialog.Close asChild>
              <Button variant="secondary" size="lg" type="button">关闭</Button>
            </Dialog.Close>
          </div>
          {open && (
            <div className="min-h-0 flex-1 overflow-hidden rounded-[10px] border border-line bg-brand-subtle">
              <BusinessChapterWordPreview nodeId={nodeId} requestVersion={version} />
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
