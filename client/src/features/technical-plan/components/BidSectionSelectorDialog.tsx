import { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import type { DetectedBidSection } from '../types';
import { Button } from '../../../shared/ui/primitives';

interface BidSectionSelectorDialogProps {
  open: boolean;
  sections: DetectedBidSection[];
  onSelect: (sectionId: string) => void;
  onCancel: () => void;
  busy?: boolean;
}

function BidSectionSelectorDialog({
  open,
  sections,
  onSelect,
  onCancel,
  busy,
}: BidSectionSelectorDialogProps) {
  const [selectedId, setSelectedId] = useState<string>(sections[0]?.id || '');

  useEffect(() => {
    setSelectedId(open ? sections[0]?.id || '' : '');
  }, [open, sections]);

  const declaredLabel = `${sections.length} 个`;

  return (
    <Dialog.Root open={open} onOpenChange={(nextOpen) => { if (!nextOpen && !busy) onCancel(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[1px]" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-[101] flex max-h-[min(760px,calc(100vh-40px))] w-[min(680px,calc(100vw-40px))] -translate-x-1/2 -translate-y-1/2 flex-col gap-[18px] overflow-hidden rounded-lg border border-line bg-surface p-6 text-ink shadow-[var(--yb-shadow-lg)]">
          <Dialog.Title className="sr-only">选择投标范围</Dialog.Title>
          <Dialog.Description className="sr-only">检测到招标文件包含多个标段或包，请选择本次投标范围。</Dialog.Description>

          <div className="grid flex-none gap-2">
            <h2 className="m-0 text-[22px] font-semibold tracking-[-0.02em] text-ink">选择投标范围</h2>
            <p className="m-0 leading-[1.7] text-ink-secondary">检测到本招标文件共包含 <strong className="text-ink">{declaredLabel}</strong>，请选择您要投标的范围。后续解析和生成将只关注该范围相关内容。</p>
          </div>

          <div className="grid min-h-0 flex-[1_1_auto] gap-3 overflow-auto pr-1 [scrollbar-gutter:stable]" role="radiogroup" aria-label="投标范围列表">
            {sections.map((section) => {
              const isSelected = section.id === selectedId;
              return (
                <button
                  key={section.id}
                  type="button"
                  className={`grid gap-2 rounded-lg border p-4 text-left text-ink transition-[border-color,background-color,box-shadow] duration-150 disabled:cursor-not-allowed disabled:opacity-[0.72] ${isSelected ? 'border-brand/35 bg-surface shadow-[var(--yb-shadow-sm)]' : 'border-line bg-surface-subtle'} enabled:hover:border-brand-subtle enabled:hover:bg-surface-subtle`}
                  onClick={() => setSelectedId(section.id)}
                  disabled={busy}
                  role="radio"
                  aria-checked={isSelected}
                >
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-[15px] font-semibold text-ink">{section.title}</span>
                    {isSelected && (
                      <span className="inline-flex h-[22px] w-[22px] items-center justify-center rounded-full bg-surface text-[13px] font-semibold text-ink">✓</span>
                    )}
                  </div>
                  {section.headLine && (
                    <p className="m-0 text-[13px] leading-[1.65] text-ink-secondary">{section.headLine}</p>
                  )}
                  {section.description && section.description !== section.headLine && (
                    <p className="m-0 line-clamp-3 text-xs leading-[1.65] text-ink-muted">{section.description}</p>
                  )}
                </button>
              );
            })}
          </div>

          <div className="flex flex-none flex-wrap items-center justify-end gap-3">
            <Dialog.Close asChild>
              <Button variant="secondary" size="lg" type="button" disabled={busy}>取消</Button>
            </Dialog.Close>
            <Button
              variant="primary"
              size="lg"
              type="button"
              onClick={() => onSelect(selectedId)}
              disabled={busy || !selectedId}
            >
              {busy ? '导入中...' : '确认导入'}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export default BidSectionSelectorDialog;
