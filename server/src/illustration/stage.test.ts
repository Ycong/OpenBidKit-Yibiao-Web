import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { closeImageRenderer, isImageRendererAvailable } from './render';
import { runIllustrationStage } from './stage';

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
    assert.match(paragraphs[2], /^!\[实施流程\]\(yibiao-asset:\/\/generated-images\/[^)]+\.png\)$/);
    assert.equal(paragraphs[3], '图：实施流程');
    assert.equal(paragraphs[4], '第三段收尾。');

    const generatedDir = path.join(workspaceDir, 'generated-images');
    assert.equal(fs.readdirSync(generatedDir).filter((file) => file.endsWith('.png')).length, 1);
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
