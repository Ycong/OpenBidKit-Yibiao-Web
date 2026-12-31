import assert from 'node:assert/strict';
import test from 'node:test';
import type { PrismaClient } from '@prisma/client';
import { DEFAULT_EXPORT_TEMPLATE_ID, SYSTEM_EXPORT_TEMPLATES } from './systemTemplates';
import { createTemplateStore, syncSystemTemplates } from './store';

function collectHexColors(value: unknown, path = ''): Array<{ path: string; value: string }> {
  if (typeof value === 'string') {
    return (value.match(/#[0-9a-f]{6}\b/gi) || []).map((color) => ({ path, value: color.toLowerCase() }));
  }
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => collectHexColors(item, `${path}[${index}]`));
  }
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, item]) => collectHexColors(item, path ? `${path}.${key}` : key));
  }
  return [];
}

function isGrayscaleHex(color: string): boolean {
  const raw = color.slice(1).toLowerCase();
  return raw.slice(0, 2) === raw.slice(2, 4) && raw.slice(2, 4) === raw.slice(4, 6);
}

test('系统导出模板: 三套预设均不使用彩色主题', () => {
  for (const template of SYSTEM_EXPORT_TEMPLATES) {
    const colors = collectHexColors(template.config);
    assert.ok(colors.length > 0, `${template.template_id} 应包含模板配色`);
    const colored = colors.filter(({ value }) => !isGrayscaleHex(value));
    assert.deepEqual(
      colored,
      [],
      `${template.template_id} 仍包含彩色主题：${colored.map(({ path, value }) => `${path}=${value}`).join(', ')}`,
    );
  }
});

test('系统导出模板: 三套预设与桌面 id 一致，A3 横版保留双栏与高级样式字段', () => {
  assert.equal(DEFAULT_EXPORT_TEMPLATE_ID, 'tpl-system-standard-bid');
  assert.deepEqual(SYSTEM_EXPORT_TEMPLATES.map((item) => item.template_id), [
    'tpl-system-standard-bid',
    'tpl-system-a4-visual',
    'tpl-system-a3-landscape-visual',
  ]);
  const [standard, a4, a3] = SYSTEM_EXPORT_TEMPLATES;
  assert.equal(standard.config.template_name, '标准投标简版');
  const standardBody = standard.config.body_text as Record<string, unknown>;
  assert.equal(standardBody.alignment, '两端对齐');
  assert.equal(standardBody.line_spacing_multiple, 1.5);
  const a4Page = a4.config.page as Record<string, unknown>;
  assert.equal(a4Page.header_footer_style, 'band');
  assert.equal(a4Page.footer_color, '#ffffff');
  const a4Body = a4.config.body_text as Record<string, unknown>;
  assert.equal(a4Body.spacing_after_pt, 4);
  assert.equal(a4Body.line_spacing_multiple, 1.3);
  const a4Border = a4.config.heading_border as Record<string, unknown>;
  assert.equal(a4Border.heading_bottom_border_enabled, true);
  assert.equal(a4Border.heading_top_border_space_pt, 5);
  const a3Page = a3.config.page as Record<string, unknown>;
  assert.equal(a3Page.paper_size, 'a3');
  assert.equal(a3Page.orientation, 'landscape');
  assert.equal(a3Page.two_column, true);
  assert.equal(a3Page.header_footer_style, 'frame');
  const a3Table = a3.config.table as Record<string, unknown>;
  assert.equal(a3Table.caption_font, '黑体');
  assert.equal(a3Table.first_column && (a3Table.first_column as Record<string, unknown>).background_color, '#ffffff');
});

type Row = Record<string, any>;

function fakePrisma(seed: Row[] = []) {
  const rows = new Map<string, Row>(seed.map((row) => [row.templateId, row]));
  const admin = { id: 7, role: 'admin', displayName: '管理员' };
  const withUser = (row: Row) => ({ ...row, user: { displayName: row.userId === admin.id ? admin.displayName : '用户' } });
  const api: any = {
    user: { findFirst: async () => admin },
    exportTemplate: {
      findMany: async () => [...rows.values()].map(withUser),
      findFirst: async ({ where }: { where: { templateId: string } }) => {
        const row = rows.get(where.templateId);
        return row ? withUser(row) : null;
      },
      create: async ({ data }: { data: Row }) => {
        const row = { ...data, createdAt: new Date(), updatedAt: new Date(), isSystem: data.isSystem ?? false };
        rows.set(data.templateId, row);
        return withUser(row);
      },
      update: async ({ where, data }: { where: { templateId: string }; data: Row }) => {
        const row = { ...rows.get(where.templateId)!, ...data, updatedAt: new Date() };
        rows.set(where.templateId, row);
        return withUser(row);
      },
      delete: async ({ where }: { where: { templateId: string } }) => {
        rows.delete(where.templateId);
        return { templateId: where.templateId };
      },
      upsert: async ({ where, create, update }: { where: { templateId: string }; create: Row; update: Row }) => {
        const existing = rows.get(where.templateId);
        const row = existing
          ? { ...existing, ...update, updatedAt: new Date() }
          : { ...create, createdAt: new Date(), updatedAt: new Date() };
        rows.set(where.templateId, row);
        return row;
      },
      deleteMany: async ({ where }: { where: { isSystem: boolean; templateId: { notIn: string[] } } }) => {
        let count = 0;
        for (const [id, row] of rows) {
          if (Boolean(row.isSystem) === where.isSystem && !where.templateId.notIn.includes(id)) {
            rows.delete(id);
            count += 1;
          }
        }
        return { count };
      },
    },
  };
  return { prisma: api as PrismaClient, rows };
}

test('系统导出模板: 幂等同步三套模板并清理下架系统模板', async () => {
  const { prisma, rows } = fakePrisma([
    { templateId: 'tpl-system-old', userId: 7, templateName: '旧系统', config: {}, isShared: true, isSystem: true },
    { templateId: 'tpl-user', userId: 9, templateName: '用户模板', config: {}, isShared: false, isSystem: false },
  ]);
  assert.deepEqual(await syncSystemTemplates(prisma), { synced: 3 });
  assert.equal(rows.has('tpl-system-old'), false);
  assert.equal(rows.has('tpl-user'), true);
  for (const template of SYSTEM_EXPORT_TEMPLATES) {
    const row = rows.get(template.template_id)!;
    assert.equal(row.userId, 7);
    assert.equal(row.isSystem, true);
    assert.equal(row.isShared, true);
    assert.deepEqual(row.config, template.config);
  }
  const again = await syncSystemTemplates(prisma);
  assert.deepEqual(again, { synced: 3 });
  assert.equal(rows.size, 4);
});

test('系统导出模板: 全员可见但只读，可复制为普通模板', async () => {
  const { prisma, rows } = fakePrisma();
  await syncSystemTemplates(prisma);
  const store = createTemplateStore(prisma);
  const normalUser = { id: 9, role: 'user' };
  const list = await store.listTemplates(normalUser);
  assert.equal(list.length, 3);
  assert.ok(list.every((item) => item.is_system && item.is_shared && item.can_edit === false));

  const systemId = DEFAULT_EXPORT_TEMPLATE_ID;
  await assert.rejects(store.updateTemplate(normalUser, systemId, {}), /系统预设模板不可编辑/);
  assert.deepEqual(await store.deleteTemplate(normalUser, systemId), { success: false, message: '系统预设模板不可删除' });
  await assert.rejects(store.setShared({ id: 7, role: 'admin' }, systemId, false), /系统预设模板不可调整共享状态/);

  const copy = await store.duplicateTemplate(normalUser, systemId);
  assert.equal(copy.template_name, '标准投标简版 副本');
  assert.equal(copy.is_system, false);
  assert.equal(copy.owner_id, 9);
  assert.equal(copy.is_shared, false);
  assert.equal(copy.can_edit, true);
  const copiedRow = rows.get(copy.template_id)!;
  assert.equal((copiedRow.config as Record<string, any>).template_name, '标准投标简版 副本');
  assert.equal((copiedRow.config as Record<string, any>).page.two_column, false);
});
