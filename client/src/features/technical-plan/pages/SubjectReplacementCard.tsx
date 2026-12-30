// 代称替换表编辑卡（STEP 04）。
// 受控外观：接收当前 value，编辑后内部草稿 + 600ms 防抖，再 emit onChange。
// 透传给父级（GlobalFactsPage → TechnicalPlanHome）做 PATCH 落库。
import { useEffect, useRef, useState } from 'react';
import type { SubjectReplacement } from '../../../shared/api/projects';
import { Button, Card } from '../../../shared/ui/primitives';

interface SubjectReplacementCardProps {
  value: SubjectReplacement[];
  onChange: (next: SubjectReplacement[]) => void;
  onConfirmIdentity?: () => void;
}

function createId(): string {
  return `sr_${window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
}

function withIds(list: SubjectReplacement[]): Array<SubjectReplacement & { _id: string }> {
  return list.map((item) => ({ ...item, _id: createId() }));
}

function stripIds(list: Array<SubjectReplacement & { _id: string }>): SubjectReplacement[] {
  return list.map(({ _id: _omit, ...rest }) => {
    const trimmed = rest.fullname.trim();
    const synonyms = Array.from(new Set(rest.synonyms.map((s) => s.trim()).filter(Boolean)));
    return { fullname: trimmed, synonyms };
  });
}

function samePayload(a: SubjectReplacement[], b: SubjectReplacement[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((group, i) => {
    const other = b[i];
    if (!other) return false;
    if (group.fullname.trim() !== other.fullname.trim()) return false;
    const sa = group.synonyms.map((s) => s.trim()).filter(Boolean);
    const sb = other.synonyms.map((s) => s.trim()).filter(Boolean);
    return sa.length === sb.length && sa.every((s, j) => s === sb[j]);
  });
}

function SubjectReplacementCard({ value, onChange, onConfirmIdentity }: SubjectReplacementCardProps) {
  const [draft, setDraft] = useState<Array<SubjectReplacement & { _id: string }>>(() => withIds(value));
  const lastEmittedRef = useRef<SubjectReplacement[]>(value);
  const [newSynonymInputs, setNewSynonymInputs] = useState<Record<string, string>>({});

  // 外部 value 变化（如自动播种、刷新回显）→ 回填 draft，前提是与上次 emit 不同。
  useEffect(() => {
    if (samePayload(value, stripIds(draft))) return;
    lastEmittedRef.current = value;
    setDraft(withIds(value));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  // 草稿变更 → 防抖 emit。
  useEffect(() => {
    const payload = stripIds(draft);
    if (samePayload(payload, lastEmittedRef.current)) return;
    const timer = setTimeout(() => {
      lastEmittedRef.current = payload;
      onChange(payload);
    }, 600);
    return () => clearTimeout(timer);
  }, [draft, onChange]);

  const updateFullname = (id: string, fullname: string) => {
    setDraft((prev) => prev.map((group) => (group._id === id ? { ...group, fullname } : group)));
  };

  const removeSynonym = (id: string, synIndex: number) => {
    setDraft((prev) => prev.map((group) => (
      group._id === id ? { ...group, synonyms: group.synonyms.filter((_, i) => i !== synIndex) } : group
    )));
  };

  const commitSynonym = (id: string) => {
    const raw = (newSynonymInputs[id] || '').trim();
    if (!raw) return;
    setDraft((prev) => prev.map((group) => {
      if (group._id !== id) return group;
      if (group.synonyms.some((s) => s.trim() === raw)) return group;
      return { ...group, synonyms: [...group.synonyms, raw] };
    }));
    setNewSynonymInputs((prev) => ({ ...prev, [id]: '' }));
  };

  const addGroup = () => {
    const created = { _id: createId(), fullname: '', synonyms: [] as string[] };
    setDraft((prev) => [...prev, created]);
  };

  const removeGroup = (id: string) => {
    setDraft((prev) => prev.filter((group) => group._id !== id));
  };

  return (
    <Card className="grid gap-3.5 px-[22px] py-[18px]">
      <div className="flex min-w-0 flex-col gap-1.5">
        <span className="inline-flex items-center text-xs font-bold uppercase tracking-[0.18em] text-brand">代称替换表 · {draft.length} 组</span>
        <strong className="m-0 text-base tracking-[-0.01em] text-ink">投标主体身份替换</strong>
        <p className="m-0 text-[13px] leading-[1.6] text-ink-secondary">正文落库前会按本表把「代称」确定性替换为「公司全称」。投标是响应不是复述：中标人/供应商/我方 → 我方全称；采购人/招标人/甲方 → 采购人全称。</p>
      </div>

      <div className="grid gap-3">
            {draft.length === 0 && (
              <div className="rounded-lg border border-dashed border-brand-subtle p-[18px] text-center">
                <strong className="text-sm text-ink">暂无替换组</strong>
                <p className="mt-1 text-[13px] text-ink-secondary">在 STEP 04 确认投标主体后可自动生成；或点击下方新增一组。</p>
              </div>
            )}
            {draft.map((group) => (
              <div className="grid grid-cols-[minmax(220px,320px)_minmax(0,1fr)_auto] items-start gap-4 rounded-lg border border-line bg-surface p-3.5 max-[900px]:grid-cols-1" key={group._id}>
                <div>
                  <label className="grid gap-1">
                    <span className="text-xs text-ink-secondary">公司全称</span>
                    <input
                      type="text"
                      className="h-10 w-full rounded-[10px] border border-brand-subtle px-3 text-sm text-ink outline-none transition-colors focus:border-brand"
                      value={group.fullname}
                      onChange={(event) => updateFullname(group._id, event.target.value)}
                      placeholder="如：湖南金盾信息评估中心有限公司"
                      autoComplete="off"
                    />
                  </label>
                </div>
                <div className="grid content-start gap-1">
                  <span className="text-xs text-ink-secondary">替换代称</span>
                  <div className="flex flex-wrap items-center gap-2">
                    {group.synonyms.map((synonym, synIndex) => (
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-brand-subtle bg-brand-subtle py-1 pl-2.5 pr-1.5 text-[13px] text-brand" key={`${synonym}-${synIndex}`}>
                        {synonym}
                        <button
                          type="button"
                          className="inline-flex h-[18px] w-[18px] cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 text-[15px] leading-none text-brand hover:bg-brand-subtle"
                          onClick={() => removeSynonym(group._id, synIndex)}
                          aria-label={`移除代称 ${synonym}`}
                        >
                          ×
                        </button>
                      </span>
                    ))}
                    <input
                      type="text"
                      className="h-[30px] flex-[0_1_140px] rounded-full border border-dashed border-brand-subtle bg-transparent px-2.5 text-[13px] text-ink outline-none focus:border-solid focus:border-brand"
                      value={newSynonymInputs[group._id] || ''}
                      onChange={(event) => setNewSynonymInputs((prev) => ({ ...prev, [group._id]: event.target.value }))}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          commitSynonym(group._id);
                        }
                      }}
                      onBlur={() => commitSynonym(group._id)}
                      placeholder="+ 加代称"
                      autoComplete="off"
                    />
                  </div>
                </div>
                <Button
                  variant="danger"
                  size="lg"
                  className="self-start whitespace-nowrap"
                  onClick={() => removeGroup(group._id)}
                >
                  删除组
                </Button>
              </div>
            ))}
          </div>

      <div className="flex flex-wrap gap-2.5">
        {onConfirmIdentity && (
          <Button variant="secondary" size="lg" onClick={onConfirmIdentity}>确认主体与代称</Button>
        )}
        <Button variant="secondary" size="lg" onClick={addGroup}>+ 新增一组</Button>
      </div>
    </Card>
  );
}

export default SubjectReplacementCard;
