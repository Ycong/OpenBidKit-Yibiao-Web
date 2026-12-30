// 用户管理：注册审批 + 状态切换 + 编辑账号 + 删除（禁删自己）。对标 92 Users.vue。
// 视觉沿用应用设计令牌与既有面板/表格/弹窗词汇，不再使用内联深色样式。
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  approveUser,
  deleteUser,
  disableUser,
  enableUser,
  fetchUsers,
  updateUser,
  type SystemUser,
  type UserUpdatePatch,
} from '../../../shared/api/users';
import { useAuth } from '../../../shared/api/auth';
import { useToast } from '../../../shared/ui';
import { useConfirm } from '../../../shared/ui/useConfirm';
import {
  Badge,
  Button,
  DataTable,
  DialogClose,
  DialogContent,
  Field,
  Input,
  PageHeader,
  Select,
  Tabs,
  type DataTableColumn,
} from '../../../shared/ui/primitives';
import { pageShell, textAction, textActionDanger } from '../../../shared/ui/patterns';
import { cn } from '../../../shared/lib/cn';
import { ASSIGNABLE_MODULES, GRANTABLE_MODULE_IDS } from '../../../shared/permissions';

type TabKey = 'all' | 'pending' | 'active' | 'disabled';

const TABS: { key: TabKey; label: string; status?: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'pending', label: '待审批', status: 'pending' },
  { key: 'active', label: '正常', status: 'active' },
  { key: 'disabled', label: '停用', status: 'disabled' },
];

const ROLE_LABEL: Record<string, string> = { admin: '管理员', user: '普通用户' };
const MODULE_LABEL: Record<string, string> = Object.fromEntries(
  ASSIGNABLE_MODULES.map((m) => [m.id, m.label]),
);
const STATUS_META: Record<string, { label: string }> = {
  pending: { label: '待审批' },
  active: { label: '正常' },
  disabled: { label: '已停用' },
};

function formatDate(iso: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function UserManagementPage() {
  const { user: me } = useAuth();
  const { showToast } = useToast();
  const { confirm, dialog: confirmDialog } = useConfirm();
  const qc = useQueryClient();
  const [tab, setTab] = useState<TabKey>('all');
  const [editing, setEditing] = useState<SystemUser | null>(null);

  const activeTab = TABS.find((t) => t.key === tab)!;
  const { data, isLoading } = useQuery({
    queryKey: ['users', tab],
    queryFn: () => fetchUsers(activeTab.status),
  });

  const invalidate = async () => {
    await qc.invalidateQueries({ queryKey: ['users'] });
  };

  const wrap = async (label: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
      await invalidate();
      showToast(`${label}成功`, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const anyErr = err as { response?: { data?: { error?: string } } };
      showToast(`${label}失败：${anyErr.response?.data?.error || msg}`, 'error');
    }
  };

  const handleDelete = async (u: SystemUser) => {
    if (!(await confirm({
      title: '删除账号',
      description: `确认删除账号「${u.displayName || u.phone || u.username}」？此操作不可撤销。`,
      confirmText: '删除',
      danger: true,
    }))) return;
    await wrap('删除', () => deleteUser(u.id));
  };

  const columns: DataTableColumn<SystemUser>[] = [
    { key: 'phone', header: '手机号', render: (u) => <span className="tabular-nums">{u.phone || u.username}</span> },
    { key: 'name', header: '姓名', render: (u) => u.displayName || '—' },
    { key: 'department', header: '部门', render: (u) => u.department || '—' },
    { key: 'role', header: '角色', render: (u) => ROLE_LABEL[u.role] ?? u.role },
    {
      key: 'modules',
      header: '权限',
      render: (u) => u.role === 'admin' ? '全部' : u.modules.length === 0 ? '默认' : u.modules.map((m) => MODULE_LABEL[m] ?? m).join('、'),
    },
    {
      key: 'status',
      header: '状态',
      render: (u) => {
        const tone = u.status === 'active' ? 'success' : u.status === 'pending' ? 'warning' : 'neutral';
        return <Badge tone={tone}>{(STATUS_META[u.status] ?? STATUS_META.disabled).label}</Badge>;
      },
    },
    { key: 'createdAt', header: '创建时间', render: (u) => <span className="tabular-nums">{formatDate(u.createdAt)}</span> },
    {
      key: 'actions',
      header: '操作',
      align: 'right',
      render: (u) => {
        const isSelf = me?.id === u.id;
        return (
          <div className="flex items-center justify-end gap-3 whitespace-nowrap">
            {u.status === 'pending' && <button type="button" className={textAction} onClick={() => void wrap('审批', () => approveUser(u.id))}>审批</button>}
            {u.status === 'active' && !isSelf && <button type="button" className={textAction} onClick={() => void wrap('停用', () => disableUser(u.id))}>停用</button>}
            {u.status === 'disabled' && <button type="button" className={textAction} onClick={() => void wrap('启用', () => enableUser(u.id))}>启用</button>}
            <button type="button" className={textAction} onClick={() => setEditing(u)}>编辑</button>
            {!isSelf && <button type="button" className={textActionDanger} onClick={() => void handleDelete(u)}>删除</button>}
          </div>
        );
      },
    },
  ];

  return (
    <div className={pageShell}>
      <PageHeader
        title="账号审批与权限"
        subtitle="审批手机号注册申请，管理账号状态、角色与模板/格式权限。"
        actions={data?.pendingCount ? <Badge tone="warning">{data.pendingCount} 个账号待审批</Badge> : undefined}
      />

      <Tabs
        items={TABS.map((t) => ({ id: t.key, label: t.label, count: t.key === 'pending' ? data?.pendingCount : undefined }))}
        value={tab}
        onChange={(value) => setTab(value as TabKey)}
        ariaLabel="用户状态筛选"
      />

      <DataTable
        columns={columns}
        rows={data?.users ?? []}
        rowKey={(u) => u.id}
        loading={isLoading}
        empty="暂无用户"
        ariaLabel="用户列表"
      />

      <EditUserModal
        target={editing}
        onClose={() => setEditing(null)}
        onSaved={async () => {
          await invalidate();
          setEditing(null);
          showToast('已保存', 'success');
        }}
        onError={(msg) => showToast(msg, 'error')}
      />
      {confirmDialog}
    </div>
  );
}

interface EditUserModalProps {
  target: SystemUser | null;
  onClose: () => void;
  onSaved: () => Promise<void> | void;
  onError: (msg: string) => void;
}

function EditUserModal({ target, onClose, onSaved, onError }: EditUserModalProps) {
  if (!target) return null;
  return (
    <EditUserForm key={target.id} target={target} onClose={onClose} onSaved={onSaved} onError={onError} />
  );
}

interface EditUserFormProps {
  target: SystemUser;
  onClose: () => void;
  onSaved: () => Promise<void> | void;
  onError: (msg: string) => void;
}

function EditUserForm({ target, onClose, onSaved, onError }: EditUserFormProps) {
  const [displayName, setDisplayName] = useState(target.displayName ?? '');
  const [department, setDepartment] = useState(target.department ?? '');
  const [role, setRole] = useState(target.role);
  const [modules, setModules] = useState<string[]>(target.modules ?? []);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);

  const toggleModule = (id: string) => {
    setModules((prev) => (prev.includes(id) ? prev.filter((m) => m !== id) : [...prev, id]));
  };

  const submit = async () => {
    const patch: UserUpdatePatch = {};
    if (displayName !== (target.displayName ?? '')) patch.displayName = displayName;
    if (department !== (target.department ?? '')) patch.department = department;
    if (role !== target.role) patch.role = role;
    // 角色为管理员时 modules 无意义（管理员拥有全部权限），仅普通用户下发 modules。
    if (role === 'user') {
      const orig = (target.modules ?? []).slice().sort().join(',');
      const next = modules.slice().sort().join(',');
      if (orig !== next) patch.modules = modules;
    }
    if (password) patch.password = password;
    if (Object.keys(patch).length === 0) {
      onError('无待更新字段');
      return;
    }
    setBusy(true);
    try {
      await updateUser(target.id, patch);
      await onSaved();
    } catch (err) {
      const anyErr = err as { response?: { data?: { error?: string } } };
      const msg = err instanceof Error ? err.message : String(err);
      onError(`保存失败：${anyErr.response?.data?.error || msg}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <DialogContent
      open
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
      title="编辑账号"
      description={<span className="sr-only">编辑账号的姓名、部门、角色、模块权限或重置密码。</span>}
      size="sm"
      footer={(
        <>
          <DialogClose asChild>
            <Button variant="outline">取消</Button>
          </DialogClose>
          <Button loading={busy} onClick={() => void submit()}>
            {busy ? '保存中…' : '保存'}
          </Button>
        </>
      )}
    >
      <div className="flex flex-col gap-3.5">
        <p className="m-0 text-xs text-ink-muted">手机号：{target.phone || target.username}（不可修改）</p>
        <Field label="姓名" htmlFor="edit-user-name">
          <Input
            id="edit-user-name"
            type="text"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
          />
        </Field>
        <Field label="部门" htmlFor="edit-user-department">
          <Input
            id="edit-user-department"
            type="text"
            value={department}
            onChange={(e) => setDepartment(e.target.value)}
          />
        </Field>
        <Field label="角色" htmlFor="edit-user-role">
          <Select id="edit-user-role" value={role} onChange={(e) => setRole(e.target.value)}>
            <option value="admin">管理员</option>
            <option value="user">普通用户</option>
          </Select>
        </Field>

        <div className="flex flex-col gap-2.5 rounded-lg border border-line bg-brand-subtle p-3.5">
          <span className="text-[13px] font-bold text-ink">功能模块权限</span>
          {role === 'admin' ? (
            <p className="m-0 text-[12.5px] leading-[1.6] text-ink-muted">管理员拥有全部功能模块权限。</p>
          ) : (
            ASSIGNABLE_MODULES.map((m) => {
              const grantable = (GRANTABLE_MODULE_IDS as string[]).includes(m.id);
              const checked = grantable && modules.includes(m.id);
              return (
                <label
                  key={m.id}
                  className={cn(
                    'flex items-center gap-2.5 text-[13px] font-medium text-ink',
                    grantable ? 'cursor-pointer' : 'cursor-not-allowed text-ink-muted',
                  )}
                >
                  <input
                    type="checkbox"
                    className={cn('h-4 w-4 accent-brand', grantable ? 'cursor-pointer' : 'cursor-not-allowed')}
                    checked={checked}
                    disabled={!grantable}
                    onChange={() => grantable && toggleModule(m.id)}
                  />
                  {m.label}
                  {!grantable ? <small className="text-[11.5px] font-medium text-ink-muted">（仅管理员）</small> : null}
                </label>
              );
            })
          )}
        </div>

        <Field label="重置密码（留空不改，至少 8 位）" htmlFor="edit-user-password">
          <Input
            id="edit-user-password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••"
          />
        </Field>
      </div>
    </DialogContent>
  );
}

export default UserManagementPage;
