import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { closeImageRenderer, isImageRendererAvailable } from './render';
import {
  resolveIllustrationPromptAppendices,
  runIllustrationStage,
  type ContentIllustrationPlanState,
  type IllustrationStageAi,
} from './stage';

const SVG_SOURCE = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1240 827" width="1240" height="827"><rect x="40" y="40" width="1160" height="747" fill="#eff6ff" stroke="#1d4ed8"/><text x="620" y="120" text-anchor="middle" font-size="32" fill="#0f172a">实施流程</text></svg>';

function fakeAi(plan: { figures: unknown[] }) {
  return {
    collectJsonResponse: async () => plan,
    chat: async () => SVG_SOURCE,
  };
}

test('runIllustrationStage 规划 → 生成 → 按定位插入 Markdown 正文', async (t) => {
  if (!isImageRendererAvailable()) {
    t.skip('未找到可用的 Chromium/Chrome');
    return;
  }
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yibiao-stage-'));
  try {
    const phases: string[] = [];
    const updated: Array<{ sectionId: string; content: string; figure: { assetUrl: string; caption: string } }> = [];
    const result = await runIllustrationStage({
      workspaceDir,
      ai: fakeAi({
        figures: [
          { svg_mode: 'diagram', frame_size: 'wide', caption: '实施流程', prompt: '画一个三步实施流程', insert_after: '第二段流程说明' },
        ],
      }),
      sections: [
        { id: 's1', title: '实施流程', content: '第一段总述。\n\n第二段流程说明，先准备再实施。\n\n第三段收尾。' },
      ],
      maxFigures: 3,
      onPhase: async (phase) => { phases.push(phase); },
      onSectionUpdated: async (info) => { updated.push(info); },
    });

    assert.equal(result.ran, true);
    assert.equal(result.planned, 1);
    assert.equal(result.selected, 1);
    assert.equal(result.generated, 1);
    assert.equal(result.failed, 0);
    assert.deepEqual(phases, ['illustration-planning', 'illustration-generating']);
    assert.equal(updated.length, 1);
    assert.equal(updated[0].sectionId, 's1');

    const paragraphs = updated[0].content.split(/\n{2,}/);
    assert.equal(paragraphs[0], '第一段总述。');
    assert.equal(paragraphs[1], '第二段流程说明，先准备再实施。');
    assert.match(paragraphs[2], /^!\[实施流程\]\(yibiao-asset:\/\/generated-images\/[^)]+\.(png|jpg)\)$/);
    assert.equal(paragraphs[3], '图：实施流程');
    assert.equal(paragraphs[4], '第三段收尾。');

    const generatedDir = path.join(workspaceDir, 'generated-images');
    assert.equal(fs.readdirSync(generatedDir).filter((file) => /\.(png|jpg)$/.test(file)).length, 1);
  } finally {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
    await closeImageRenderer();
  }
});

test('runIllustrationStage 按总配额轮流挑选，跳过已有配图的小节', async (t) => {
  if (!isImageRendererAvailable()) {
    t.skip('未找到可用的 Chromium/Chrome');
    return;
  }
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yibiao-stage-'));
  try {
    const updatedSections: string[] = [];
    const result = await runIllustrationStage({
      workspaceDir,
      ai: fakeAi({
        figures: [{ svg_mode: 'diagram', frame_size: 'wide', caption: '流程图', prompt: '画流程' }],
      }),
      sections: [
        { id: 's1', title: '第一节', content: '第一节正文，描述实施步骤。' },
        { id: 's2', title: '第二节', content: '第二节正文，描述保障措施。' },
        { id: 's3', title: '第三节', content: '已有配图的正文。\n\n![旧图](yibiao-asset://generated-images/old.png)' },
      ],
      maxFigures: 1,
      onSectionUpdated: async (info) => { updatedSections.push(info.sectionId); },
    });

    assert.equal(result.selected, 1);
    assert.equal(result.generated, 1);
    assert.deepEqual(updatedSections, ['s1'], '配额 1 时只给第一个小节配图，已有配图的小节跳过');
  } finally {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
    await closeImageRenderer();
  }
});

test('runIllustrationStage 未达到配额时不调用模型', async () => {
  let called = 0;
  const result = await runIllustrationStage({
    workspaceDir: os.tmpdir(),
    ai: {
      collectJsonResponse: async () => { called += 1; return { figures: [] }; },
      chat: async () => { called += 1; return ''; },
    },
    sections: [{ id: 's1', title: '小节', content: '正文内容。' }],
    maxFigures: 0,
  });
  assert.equal(result.ran, false);
  assert.equal(called, 0);
});

test('resolveIllustrationPromptAppendices 明标为空、暗标返回图标与 AI 两条附录', () => {
  assert.deepEqual(resolveIllustrationPromptAppendices(false), { image: '', ai: '' });
  assert.deepEqual(resolveIllustrationPromptAppendices(true), {
    image: '暗标纯黑白灰阶工程示意图，严禁出现任何彩色色值或企业名称徽标。',
    ai: '纯黑白单色线条工程图，白底黑灰线条，严禁彩色与文字水印。',
  });
});

test('runIllustrationStage 暗标时向 AI 生图提示词追加附录', async () => {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yibiao-stage-dark-ai-'));
  try {
    const prompts: string[] = [];
    const result = await runIllustrationStage({
      workspaceDir,
      ai: {
        collectJsonResponse: async () => ({
          figures: [
            {
              kind: 'ai',
              style: 'realistic_photo',
              frame_size: 'square',
              caption: '机房效果',
              prompt: '机房内景，冷白照明',
              insert_after: '正文内容',
            },
          ],
        }),
        chat: async () => '',
        generateImage: async (request) => {
          prompts.push(String(request.prompt));
          return { success: true, buffer: TINY_PNG, mime_type: 'image/png' };
        },
        isImageModelAvailable: () => true,
      },
      sections: [{ id: 's1', title: '机房', content: '正文内容，说明机房建设标准。' }],
      maxFigures: 1,
      kindBudgets: { ai: 1, mermaid: 0, html: 0 },
      monochrome: true,
    });
    assert.equal(result.generated, 1);
    assert.equal(prompts.length, 1);
    assert.equal(prompts[0], '机房内景，冷白照明\n\n纯黑白单色线条工程图，白底黑灰线条，严禁彩色与文字水印。');
  } finally {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  }
});

test('runIllustrationStage 传入 imageLayout 时按布局份额限制每节规划张数', async () => {
  const prompts: string[] = [];
  const result = await runIllustrationStage({
    workspaceDir: os.tmpdir(),
    ai: {
      collectJsonResponse: async (request: Record<string, unknown>) => {
        const messages = (request.messages || []) as Array<{ content?: string }>;
        prompts.push(String(messages[0]?.content || ''));
        return { figures: [] };
      },
      chat: async () => '',
    },
    sections: [
      { id: 's1', title: '第一节', content: '第一节正文。' },
      { id: 's2', title: '第二节', content: '第二节正文。' },
    ],
    maxFigures: 2,
    imageLayout: { imageQuantity: 60, useSingleImageLayout: true, useImageTextLayout: false, useThreeImagesLayout: false, useFourImagesLayout: false },
  });
  assert.equal(result.ran, true);
  assert.deepEqual(result.imageLayoutQuota, {
    total_groups: 2,
    single: 2,
    imageText: 0,
    threeImages: 0,
    fourImages: 0,
    assignments: [
      { sectionId: 's1', layout: 'single', maxFigures: 1 },
      { sectionId: 's2', layout: 'single', maxFigures: 1 },
    ],
  });
  assert.equal(prompts.length, 2);
  assert.match(prompts[0], /每个小节最多 1 张图/);
  assert.match(prompts[1], /每个小节最多 1 张图/);
});

const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const HTML_SOURCE = '<div style="display:flex;flex-direction:column;height:100%;font-family:sans-serif;"><h2 style="font-size:32px;margin:0 0 16px;">实施进度甘特图</h2><div style="flex:1;background:#eff6ff;border:1px solid #1d4ed8;border-radius:8px;padding:16px;font-size:26px;">设计 采购 施工 调试 验收</div></div>';

function multiEngineAi(): IllustrationStageAi {
  return {
    collectJsonResponse: async () => ({
      figures: [
        { kind: 'svg', svg_mode: 'diagram', frame_size: 'wide', caption: '实施流程', prompt: '画三步实施流程', insert_after: '第一段总述' },
        { kind: 'html', image_type: '甘特图', frame_size: 'wide', caption: '实施进度甘特图', prompt: '画实施进度甘特图', insert_after: '第二段计划' },
        { kind: 'ai', style: 'realistic_photo', image_type: '效果图', frame_size: 'square', caption: '机房建成效果', prompt: '机房内景，冷白照明', insert_after: '第三段机房' },
      ],
    }),
    chat: async (request: Record<string, unknown>) => {
      const messages = (request.messages || []) as Array<{ role: string; content: string }>;
      const system = messages[0]?.content || '';
      if (system.includes('HTML 文档')) return `\`\`\`html\n${HTML_SOURCE}\n\`\`\``;
      return `\`\`\`svg\n${SVG_SOURCE}\n\`\`\``;
    },
    generateImage: async () => ({ success: true, buffer: TINY_PNG, mime_type: 'image/png', provider: 'custom', title: '机房建成效果' }),
    isImageModelAvailable: () => true,
  };
}

test('runIllustrationStage 支持 SVG / HTML / AI 三类引擎并维护配图计划状态', async (t) => {
  if (!isImageRendererAvailable()) {
    t.skip('未找到可用的 Chromium/Chrome');
    return;
  }
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yibiao-stage-multi-'));
  try {
    const plans: ContentIllustrationPlanState[] = [];
    const updated: Array<{ sectionId: string; content: string }> = [];
    const result = await runIllustrationStage({
      workspaceDir,
      ai: multiEngineAi(),
      sections: [
        { id: 's1', title: '实施安排', content: '第一段总述。\n\n第二段计划，明确各阶段起止时间。\n\n第三段机房，说明建设标准。' },
      ],
      maxFigures: 3,
      maxPerSection: 3,
      kindBudgets: { ai: 1, mermaid: 1, html: 1 },
      onPlanUpdated: (plan) => { plans.push(plan); },
      onSectionUpdated: async (info) => { updated.push(info); },
    });

    assert.equal(result.ran, true);
    assert.equal(result.planned, 3);
    assert.equal(result.selected, 3);
    assert.equal(result.generated, 3);
    assert.equal(result.failed, 0);
    assert.deepEqual(result.selectedByKind, { ai: 1, mermaid: 1, html: 1 });
    assert.deepEqual(result.generatedByKind, { ai: 1, mermaid: 1, html: 1 });
    assert.ok(result.plan, '应返回配图计划状态');
    assert.equal(result.plan?.items.length, 3);
    assert.deepEqual(result.plan?.items.map((item) => item.kind).sort(), ['ai', 'html', 'mermaid']);
    assert.ok(result.plan?.items.every((item) => item.generation?.status === 'success' && /^yibiao-asset:\/\//.test(item.generation?.asset_url || '')));
    assert.ok(plans.length >= 2, '应在计划创建与每张图状态变化时回调');
    assert.equal(plans[0].items.every((item) => item.generation?.status === 'pending'), true);

    assert.equal(updated.length, 1);
    const content = updated[0].content;
    assert.equal((content.match(/yibiao-asset:\/\/generated-images\//g) || []).length, 3, '三类配图都应插入正文');
    assert.match(content, /!\[实施流程\]\(yibiao-asset:\/\/generated-images\/[^)]+\.(png|jpg)\)/);
    assert.match(content, /!\[实施进度甘特图\]\(yibiao-asset:\/\/generated-images\/[^)]+\.(png|jpg)\)/);
    assert.match(content, /!\[机房建成效果\]\(yibiao-asset:\/\/generated-images\/[^)]+\.(png|jpg)\)/);
    const htmlSource = fs.readdirSync(path.join(workspaceDir, 'generated-sources')).filter((file) => file.endsWith('.html'));
    assert.equal(htmlSource.length, 1, 'HTML 源码应落盘为 .html');
  } finally {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
    await closeImageRenderer();
  }
});

test('runIllustrationStage 遵守分方式上限并跳过不可用的 AI 引擎', async (t) => {
  if (!isImageRendererAvailable()) {
    t.skip('未找到可用的 Chromium/Chrome');
    return;
  }
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yibiao-stage-budget-'));
  try {
    const result = await runIllustrationStage({
      workspaceDir,
      ai: {
        ...multiEngineAi(),
        isImageModelAvailable: () => false,
      },
      sections: [
        { id: 's1', title: '第一节', content: '第一段内容。' },
        { id: 's2', title: '第二节', content: '第二段内容。' },
      ],
      maxFigures: 3,
      kindBudgets: { ai: 2, mermaid: 1, html: 1 },
    });
    assert.equal(result.selectedByKind.ai, 0, 'AI 模型不可用时不应选择 AI 配图');
    assert.equal(result.selectedByKind.mermaid, 1, 'SVG 上限 1 张');
    assert.equal(result.selectedByKind.html, 1, 'HTML 上限 1 张');
    assert.equal(result.generated, 2);
  } finally {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
    await closeImageRenderer();
  }
});

test('runIllustrationStage replaceExisting 先移除旧配图再重新生成', async (t) => {
  if (!isImageRendererAvailable()) {
    t.skip('未找到可用的 Chromium/Chrome');
    return;
  }
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yibiao-stage-rerun-'));
  try {
    const updated: string[] = [];
    const oldContent = '第一段总述。\n\n![旧图](yibiao-asset://generated-images/old.jpg)\n\n图：旧图\n\n第二段收尾。';
    const result = await runIllustrationStage({
      workspaceDir,
      ai: fakeAi({ figures: [{ kind: 'svg', svg_mode: 'diagram', frame_size: 'wide', caption: '新流程图', prompt: '画新流程', insert_after: '第一段总述' }] }),
      sections: [{ id: 's1', title: '实施流程', content: oldContent }],
      maxFigures: 1,
      replaceExisting: true,
      onSectionUpdated: async (info) => { updated.push(info.content); },
    });
    assert.equal(result.ran, true);
    assert.equal(result.generated, 1);
    assert.equal(updated.length, 1);
    assert.doesNotMatch(updated[0], /old\.jpg/, '旧配图应被移除');
    assert.doesNotMatch(updated[0], /图：旧图/);
    assert.match(updated[0], /!\[新流程图\]\(yibiao-asset:\/\/generated-images\//);
    assert.match(updated[0], /图：新流程图/);
  } finally {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
    await closeImageRenderer();
  }
});

test('runIllustrationStage 暂停时先保存已生成配图再抛出暂停错误', async (t) => {
  if (!isImageRendererAvailable()) {
    t.skip('未找到可用的 Chromium/Chrome');
    return;
  }
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yibiao-stage-pause-'));
  try {
    let paused = false;
    const updated: string[] = [];
    await assert.rejects(
      () => runIllustrationStage({
        workspaceDir,
        ai: {
          collectJsonResponse: async () => ({
            figures: [
              { kind: 'svg', svg_mode: 'diagram', frame_size: 'wide', caption: '实施流程', prompt: '画流程', insert_after: '第一段' },
              { kind: 'svg', svg_mode: 'diagram', frame_size: 'wide', caption: '保障措施', prompt: '画保障', insert_after: '第二段' },
            ],
          }),
          chat: async () => {
            paused = true;
            return SVG_SOURCE;
          },
        },
        sections: [{ id: 's1', title: '实施', content: '第一段内容。\n\n第二段内容。' }],
        maxFigures: 2,
        isPauseRequested: () => paused,
        createPauseError: () => new Error('正文配图已暂停'),
        onSectionUpdated: async (info) => { updated.push(info.content); },
      }),
      /正文配图已暂停/,
    );
    assert.equal(updated.length, 1, '已生成的第一张图应回写正文');
    assert.match(updated[0], /!\[实施流程\]\(yibiao-asset:\/\/generated-images\//);
    assert.doesNotMatch(updated[0], /保障措施/);
  } finally {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
    await closeImageRenderer();
  }
});

test('runIllustrationStage 按传入的并发度并行处理多个小节', async (t) => {
  if (!isImageRendererAvailable()) {
    t.skip('未找到可用的 Chromium/Chrome');
    return;
  }
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yibiao-stage-concurrency-'));
  try {
    let inFlight = 0;
    let peak = 0;
    const result = await runIllustrationStage({
      workspaceDir,
      ai: {
        collectJsonResponse: async () => ({
          figures: [{ kind: 'svg', svg_mode: 'diagram', frame_size: 'wide', caption: '实施流程', prompt: '画流程' }],
        }),
        chat: async () => {
          inFlight += 1;
          peak = Math.max(peak, inFlight);
          await new Promise((resolve) => setTimeout(resolve, 120));
          inFlight -= 1;
          return SVG_SOURCE;
        },
      },
      sections: [
        { id: 's1', title: '第一节', content: '第一节正文，描述实施步骤。' },
        { id: 's2', title: '第二节', content: '第二节正文，描述保障措施。' },
      ],
      maxFigures: 2,
      concurrency: 2,
    });
    assert.equal(result.generated, 2);
    assert.equal(peak, 2, '并发度为 2 时两个小节应同时生成');
  } finally {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
    await closeImageRenderer();
  }
});
