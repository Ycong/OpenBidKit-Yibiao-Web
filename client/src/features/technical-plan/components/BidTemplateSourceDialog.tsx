import { useEffect, useMemo, useState } from 'react';
import type { BidTemplateMetaInfo } from '../../../shared/api/technical-plan';
import { Badge, Button, DialogContent, Field, Select } from '../../../shared/ui/primitives';

type BidTemplateChapter = NonNullable<BidTemplateMetaInfo['chapters']>[number];

interface BidTemplateSourceDialogProps {
  open: boolean;
  chapters: BidTemplateChapter[];
  busy?: boolean;
  onCancel: () => void;
  onConfirm: (selections: Record<string, string>) => void;
}

function fileNameOf(path: string): string {
  return path.split('/').filter(Boolean).pop() || path;
}

/** 只挑出有 id 且命中两份以上原件的章节；单来源章节继续走自动抽取。 */
export function collectAmbiguousBidTemplateChapters(chapters: BidTemplateChapter[]): BidTemplateChapter[] {
  return chapters.filter((chapter) => chapter.id && (chapter.source_candidates?.length || 0) > 1);
}

/** 默认沿用当前来源；当前来源不在候选内时取第一份候选原件。 */
export function buildDefaultBidTemplateSourceSelections(chapters: BidTemplateChapter[]): Record<string, string> {
  const selections: Record<string, string> = {};
  for (const chapter of collectAmbiguousBidTemplateChapters(chapters)) {
    const candidates = chapter.source_candidates || [];
    const current = chapter.source && candidates.includes(chapter.source) ? chapter.source : '';
    selections[chapter.id || ''] = current || candidates[0] || '';
  }
  return selections;
}

// P1-7：多份 Word 原件命中同一商务章节时，让用户指定每个章节的抽章来源后重抽。
export default function BidTemplateSourceDialog({
  open,
  chapters,
  busy = false,
  onCancel,
  onConfirm,
}: BidTemplateSourceDialogProps) {
  const ambiguousChapters = useMemo(() => collectAmbiguousBidTemplateChapters(chapters), [chapters]);
  const [selections, setSelections] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!open) return;
    setSelections(buildDefaultBidTemplateSourceSelections(ambiguousChapters));
  }, [open, ambiguousChapters]);

  return (
    <DialogContent
      open={open}
      onOpenChange={(nextOpen) => { if (!nextOpen && !busy) onCancel(); }}
      size="lg"
      title="选择商务模板原件来源"
      description="同一章节在多份 Word 原件中命中时，可指定用于抽章的来源。选定后按所选来源重新抽取，未列出的章节继续自动选用。"
      footer={(
        <>
          <Button variant="outline" onClick={onCancel} disabled={busy}>取消</Button>
          <Button
            loading={busy}
            disabled={busy || ambiguousChapters.length === 0}
            onClick={() => onConfirm(selections)}
          >
            按所选来源重新抽取
          </Button>
        </>
      )}
    >
      {ambiguousChapters.length ? (
        <div className="flex flex-col gap-4">
          {ambiguousChapters.map((chapter) => {
            const chapterId = chapter.id || '';
            const candidates = chapter.source_candidates || [];
            return (
              <div key={chapterId} className="rounded-lg border border-line bg-surface-subtle p-3">
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  <strong className="text-[13px] font-semibold text-ink">{chapter.title || '未命名章节'}</strong>
                  <Badge tone="info">{candidates.length} 份候选原件</Badge>
                  {chapter.content_mode && (
                    <span className="text-xs text-ink-muted">{chapter.content_mode}</span>
                  )}
                </div>
                <Field label="用于抽章的原件" htmlFor={`bid-source-${chapterId}`}>
                  <Select
                    id={`bid-source-${chapterId}`}
                    value={selections[chapterId] || ''}
                    disabled={busy}
                    onChange={(event) => {
                      const source = event.target.value;
                      setSelections((current) => ({ ...current, [chapterId]: source }));
                    }}
                  >
                    {candidates.map((candidate) => (
                      <option key={candidate} value={candidate} title={candidate}>
                        {fileNameOf(candidate)}
                      </option>
                    ))}
                  </Select>
                </Field>
                <p className="mt-1 break-all text-[11px] leading-[1.6] text-ink-muted">
                  候选原件：{candidates.map(fileNameOf).join('、')}
                </p>
              </div>
            );
          })}
          <p className="text-xs leading-[1.6] text-ink-muted">
            重抽只改变所选章节的来源；已填写并回填的模板字段将被重新生成的模板字段清单替换。
          </p>
        </div>
      ) : (
        <p className="text-[13px] text-ink-secondary">当前没有同时命中多份 Word 原件的商务章节，无需人工选源。</p>
      )}
    </DialogContent>
  );
}
