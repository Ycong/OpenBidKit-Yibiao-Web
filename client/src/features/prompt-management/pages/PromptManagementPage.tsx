// 提示词管理页（admin-only）：编辑招标解析/废标检查的提示词来源。
// 把硬编码常量改为 DB 驱动（带兜底）。列表按 模块(runnerKey) → 分组(groupName) 聚合；
// 系统提示词与内置项可编辑正文/恢复默认，自定义项可增删改。禁用优先于必填。
import { useMemo, useState } from 'react';
import { usePromptCatalog, useUpdatePrompt, useResetAllPrompts, type PromptCatalogItem, type PromptRunnerKey } from '../api/prompts';
import { useToast } from '../../../shared/ui';
import { useConfirm } from '../../../shared/ui/useConfirm';
import { Badge, Button, PageHeader } from '../../../shared/ui/primitives';
import { pageShell, textAction } from '../../../shared/ui/patterns';
import { cn } from '../../../shared/lib/cn';
import PromptEditDialog from '../components/PromptEditDialog';
import CreatePromptDialog from '../components/CreatePromptDialog';

const RUNNER_LABEL: Record<PromptRunnerKey, string> = {
  'bid-analysis': '招标解析',
  'rejection-check': '废标检查',
  'mirror-procurement': '镜像采购需求',
};

const GROUP_ORDER = ['关键项', '采购与响应', '投标流程', '评审要求', '主体与合同'];

function groupKey(groupName: string): string {
  const idx = GROUP_ORDER.indexOf(groupName);
  return idx === -1 ? `~${groupName}` : String(idx).padStart(2, '0');
}

interface ItemRowProps {
  item: PromptCatalogItem;
  onEdit: (id: string) => void;
  onToggleEnabled: (item: PromptCatalogItem, next: boolean) => void;
}

function ItemRow({ item, onEdit, onToggleEnabled }: ItemRowProps) {
  return (
    <tr className={cn(item.enabled ? '' : 'opacity-[0.55]')}>
      <td className="px-3.5 py-[11px] align-middle text-ink">
        <div className="flex flex-wrap items-center gap-2">
          <strong className="font-bold text-ink">{item.label}</strong>
          {item.isSystem && <Badge tone="brand">系统</Badge>}
          {item.builtin ? <Badge tone="success">内置</Badge> : <Badge tone="warning">自定义</Badge>}
          {item.required && <Badge tone="danger">必填</Badge>}
        </div>
      </td>
      <td className="px-3.5 py-[11px] align-middle font-mono text-xs text-ink-muted">{item.itemKey}</td>
      <td className="px-3.5 py-[11px] align-middle text-xs font-bold text-ink-secondary">{item.output.toUpperCase()}</td>
      <td className="w-14 px-3.5 py-[11px] align-middle">
        <label className="relative inline-flex cursor-pointer items-center">
          <input
            type="checkbox"
            className="peer sr-only"
            aria-label={`启用 ${item.label}`}
            checked={item.enabled}
            onChange={(e) => onToggleEnabled(item, e.target.checked)}
          />
          <span
            className={cn(
              'inline-block h-[22px] w-[38px] rounded-full transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--focus-ring)]',
              item.enabled ? 'bg-brand' : 'bg-ink/20',
            )}
          >
            <span
              className={cn(
                'ml-0.5 mt-0.5 block h-[18px] w-[18px] rounded-full bg-surface shadow-[0_1px_3px_rgba(15,23,42,0.28)] transition-transform',
                item.enabled && 'translate-x-4',
              )}
            />
          </span>
        </label>
      </td>
      <td className="whitespace-nowrap px-3.5 py-[11px] align-middle">
        <button type="button" className={textAction} onClick={() => onEdit(item.id)}>编辑</button>
      </td>
    </tr>
  );
}

function PromptManagementPage() {
  const { showToast } = useToast();
  const { confirm, dialog: confirmDialog } = useConfirm();
  const { data: items, isLoading } = usePromptCatalog();
  const updateMut = useUpdatePrompt();
  const resetAllMut = useResetAllPrompts();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [createRunner, setCreateRunner] = useState<PromptRunnerKey>('bid-analysis');

  // 按 runnerKey → groupName 聚合。system 项单列置顶（groupName=''）。
  const grouped = useMemo(() => {
    const byRunner: Record<string, PromptCatalogItem[]> = {};
    for (const it of items ?? []) {
      (byRunner[it.runnerKey] ??= []).push(it);
    }
    const result: Array<{ runnerKey: PromptRunnerKey; system?: PromptCatalogItem; groups: Array<{ name: string; items: PromptCatalogItem[] }> }> = [];
    for (const runnerKey of ['bid-analysis', 'rejection-check', 'mirror-procurement'] as PromptRunnerKey[]) {
      const list = (byRunner[runnerKey] ?? []).slice().sort((a, b) => a.sortOrder - b.sortOrder);
      const system = list.find((it) => it.isSystem);
      const rest = list.filter((it) => !it.isSystem);
      const groupMap = new Map<string, PromptCatalogItem[]>();
      for (const it of rest) {
        const name = it.groupName || '其他';
        (groupMap.get(name) ?? groupMap.set(name, []).get(name)!).push(it);
      }
      const groups = Array.from(groupMap.entries())
        .map(([name, gItems]) => ({ name, items: gItems }))
        .sort((a, b) => groupKey(a.name).localeCompare(groupKey(b.name)));
      result.push({ runnerKey, system, groups });
    }
    return result;
  }, [items]);

  const handleToggleEnabled = async (item: PromptCatalogItem, next: boolean) => {
    // 关闭内置必填项会让该项不进目录/必填校验，需二次确认。
    if (!next && item.builtin && item.required) {
      if (!(await confirm({
        title: '关闭必填项',
        description: `关闭必填项「${item.label}」后，该项将不再参与招标解析与必填校验。确定？`,
        confirmText: '确定关闭',
        danger: true,
      }))) return;
    }
    try {
      await updateMut.mutateAsync({ id: item.id, patch: { enabled: next } });
      showToast(next ? '已启用' : '已禁用', 'success');
    } catch (err) {
      const anyErr = err as { response?: { data?: { error?: string } } };
      showToast(`操作失败：${anyErr.response?.data?.error || (err instanceof Error ? err.message : String(err))}`, 'error');
    }
  };

  const handleResetAll = async () => {
    if (!(await confirm({
      title: '恢复全部默认正文',
      description: '恢复全部内置提示词为默认正文？所有内置项的正文编辑将被覆盖（自定义项与元数据保留）。',
      confirmText: '恢复默认',
    }))) return;
    try {
      const res = await resetAllMut.mutateAsync(undefined);
      showToast(`已恢复 ${res.count} 项默认正文`, 'success');
    } catch (err) {
      const anyErr = err as { response?: { data?: { error?: string } } };
      showToast(`恢复失败：${anyErr.response?.data?.error || (err instanceof Error ? err.message : String(err))}`, 'error');
    }
  };

  const busy = updateMut.isPending || resetAllMut.isPending;

  return (
    <div className={pageShell}>
      <PageHeader
        title="招标解析与废标检查提示词"
        subtitle="编辑招标解析（18 项 + 系统提示词）与废标检查的提示词正文。内置项可恢复默认，可新增自定义项。解析管线不变。"
        actions={(
          <>
            <Button variant="outline" onClick={() => void handleResetAll()} disabled={busy}>恢复全部默认</Button>
            <Button onClick={() => { setCreateRunner('bid-analysis'); setCreateOpen(true); }}>新建自定义</Button>
          </>
        )}
      />
      <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-[18px]">

        {isLoading && <div className="py-10 text-center text-[13.5px] text-ink-muted">加载中…</div>}
        {!isLoading && (items?.length ?? 0) === 0 && <div className="py-10 text-center text-[13.5px] text-ink-muted">暂无提示词（未 seed？runner 将走硬编码兜底）。</div>}

        {grouped.map((section) => (
          <section key={section.runnerKey} className="flex flex-col gap-3">
            <h3 className="m-0 text-[17px] font-bold tracking-[-0.01em] text-ink">{RUNNER_LABEL[section.runnerKey]}</h3>

            {section.system && (
              <div className="overflow-x-auto rounded-lg border border-line bg-surface text-[13.5px]">
                <table className="w-full border-collapse text-left">
                  <tbody>
                    <ItemRow item={section.system} onEdit={setEditingId} onToggleEnabled={handleToggleEnabled} />
                  </tbody>
                </table>
              </div>
            )}

            {section.groups.map((group) => (
              <div key={group.name} className="flex flex-col gap-1.5">
                <h4 className="mx-0.5 mt-2 text-[12.5px] font-bold text-ink-secondary">{group.name}</h4>
                <div className="overflow-x-auto rounded-lg border border-line bg-surface text-[13.5px]">
                  <table className="w-full border-collapse text-left">
                    <thead>
                      <tr className="bg-surface-subtle">
                        <th className="border-b border-line px-3.5 py-[11px] text-left text-xs font-bold text-ink-muted">名称</th>
                        <th className="border-b border-line px-3.5 py-[11px] text-left text-xs font-bold text-ink-muted">itemKey</th>
                        <th className="border-b border-line px-3.5 py-[11px] text-left text-xs font-bold text-ink-muted">输出</th>
                        <th className="w-14 border-b border-line px-3.5 py-[11px] text-left text-xs font-bold text-ink-muted">启用</th>
                        <th className="border-b border-line px-3.5 py-[11px] text-left text-xs font-bold text-ink-muted">操作</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {group.items.map((it) => (
                        <ItemRow key={it.id} item={it} onEdit={setEditingId} onToggleEnabled={handleToggleEnabled} />
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}

            {section.groups.length === 0 && !section.system && (
              <div className="py-10 text-center text-[13.5px] text-ink-muted">该模块暂无提示词。</div>
            )}
          </section>
        ))}
      </div>

      <PromptEditDialog promptId={editingId} onClose={() => setEditingId(null)} />
      <CreatePromptDialog open={createOpen} defaultRunnerKey={createRunner} onClose={() => setCreateOpen(false)} />
      {confirmDialog}
    </div>
  );
}

export default PromptManagementPage;
