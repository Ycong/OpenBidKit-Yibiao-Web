import { useState } from 'react';
import { aiClient } from '../../../shared/ai/aiClient';
import {
  releaseImageAttachments,
  uploadImageAttachmentDrafts,
  type ImageAttachmentDraft,
} from '../../../shared/ai/imageAttachments';
import type { ChatContentPart } from '../../../shared/types';
import { ImageAttachmentPicker, useToast } from '../../../shared/ui';
import { Button, Field, PageHeader, Textarea } from '../../../shared/ui/primitives';
import { pageShell, panelCard, subtleText } from '../../../shared/ui/patterns';

const DEFAULT_PROMPT = '请描述这张图片的内容。';
const PANEL_CLASS = `${panelCard} flex min-w-0 flex-col gap-3 p-4`;

// 开发者多模态测试页：选择图片并输入提示词，走真实 AI 文本接口验证多模态理解。
function DeveloperMultimodalTestPage() {
  const [attachments, setAttachments] = useState<ImageAttachmentDraft[]>([]);
  const [prompt, setPrompt] = useState(DEFAULT_PROMPT);
  const [running, setRunning] = useState(false);
  const [events, setEvents] = useState<string[]>([]);
  const [result, setResult] = useState('');
  const { showToast } = useToast();

  const appendEvent = (message: string) => {
    const time = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    setEvents((current) => [...current, `[${time}] ${message}`]);
  };

  const handleAttachmentsChange = (next: ImageAttachmentDraft[]) => {
    setAttachments(next);
    setEvents([]);
    setResult('');
  };

  const runTest = async () => {
    if (!attachments.length) {
      showToast('请先选择一张测试图片', 'info');
      return;
    }
    const normalizedPrompt = prompt.trim();
    if (!normalizedPrompt) {
      showToast('请输入测试提示词', 'info');
      return;
    }

    setRunning(true);
    setEvents([]);
    setResult('');
    appendEvent(`开始测试图片：${attachments.map((item) => item.name).join('、')}`);

    let uploadedIds: string[] = [];
    try {
      uploadedIds = await uploadImageAttachmentDrafts(attachments);
      const content: ChatContentPart[] = [
        { type: 'text', text: normalizedPrompt },
        ...uploadedIds.map((id): ChatContentPart => ({ type: 'attachment', id, detail: 'auto' })),
      ];
      const response = await aiClient.chat({
        messages: [
          {
            role: 'user',
            content,
          },
        ],
        logTitle: '开发者测试-多模态',
      });
      if (!response.trim()) {
        throw new Error('模型未返回有效内容');
      }
      setResult(response);
      appendEvent('多模态请求完成。');
      showToast('多模态测试完成', 'success');
    } catch (error) {
      const message = error instanceof Error ? error.message : '多模态测试失败';
      appendEvent(`多模态请求错误：${message}`);
      showToast(message, 'error');
    } finally {
      await releaseImageAttachments(uploadedIds);
      setRunning(false);
    }
  };

  return (
    <div className={`${pageShell} developer-multimodal-test-page`}>
      <PageHeader
        title="多模态测试"
        subtitle="选择本地图片并填写提示词，通过当前文本模型配置验证图片理解能力。"
        actions={(
          <Button onClick={() => void runTest()} loading={running} disabled={running}>
            {running ? '测试中...' : '测试多模态'}
          </Button>
        )}
      />

      <div className="grid gap-4 lg:grid-cols-[minmax(320px,0.9fr)_minmax(0,1.1fr)]">
        <section className={PANEL_CLASS} aria-label="测试输入">
          <div>
            <h2 className="text-sm font-semibold text-ink">测试输入</h2>
            <p className={`mt-1 ${subtleText}`}>图片仅作为本次请求的临时参考，不写入项目状态。</p>
          </div>
          <ImageAttachmentPicker
            drafts={attachments}
            onChange={handleAttachmentsChange}
            disabled={running}
            disabledHint="测试进行中，暂时不能更换图片。"
          />
          <Field label="自定义提示词" htmlFor="developer-multimodal-prompt">
            <Textarea
              id="developer-multimodal-prompt"
              value={prompt}
              rows={6}
              placeholder="请输入希望模型结合图片回答的问题"
              disabled={running}
              onChange={(event) => setPrompt(event.target.value)}
            />
          </Field>
        </section>

        <div className="flex min-w-0 flex-col gap-4">
          <section className={PANEL_CLASS} aria-label="事件日志">
            <h2 className="text-sm font-semibold text-ink">事件日志</h2>
            <pre className="max-h-[260px] overflow-auto whitespace-pre-wrap break-words rounded-md border border-line bg-surface-subtle p-3 text-xs leading-6 text-ink-secondary">
              {events.length ? events.join('\n') : '尚未开始请求。'}
            </pre>
          </section>
          <section className={PANEL_CLASS} aria-label="模型返回">
            <h2 className="text-sm font-semibold text-ink">模型返回</h2>
            <pre className="max-h-[360px] min-h-[140px] overflow-auto whitespace-pre-wrap break-words rounded-md border border-line bg-surface-subtle p-3 text-xs leading-6 text-ink-secondary">
              {result || (running ? '正在等待模型返回...' : '暂无内容。')}
            </pre>
          </section>
        </div>
      </div>
    </div>
  );
}

export default DeveloperMultimodalTestPage;
