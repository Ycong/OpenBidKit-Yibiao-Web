import { useEffect, useMemo, useState } from 'react';
import type { AgentRunPayload, AgentRunResult, AgentRuntimeStatus } from '../../../shared/types';
import { AlertBanner, Button, Card, CardBody, CardHeader, PageHeader, Textarea } from '../../../shared/ui/primitives';
import { pageShell, panelCard } from '../../../shared/ui/patterns';

type TestStepStatus = 'idle' | 'running' | 'success' | 'error';

interface TestStep {
  id: string;
  label: string;
  status: TestStepStatus;
  detail?: string;
}

interface YibiaoBridgeForAgentTest {
  config?: {
    load: () => Promise<{
      api_key?: string;
      base_url?: string;
      model_name?: string;
      text_model_provider?: string;
    }>;
  };
  agent?: {
    run: (payload: AgentRunPayload) => Promise<AgentRunResult>;
    getStatus?: () => Promise<AgentRuntimeStatus>;
    restart?: (reason?: string) => Promise<AgentRuntimeStatus>;
    onStatus?: (callback: (status: AgentRuntimeStatus) => void) => () => void;
  };
}

const DEFAULT_TASK = `请基于 tender.md 和 current-checklist.md 做一次自主审计。
重点不是重复 checklist，而是发现 checklist 没覆盖但可能导致废标、响应失败或后续人工返工的异常。

请把完整结果写入 agent-result.md，格式包含：
1. 测试是否成功
2. 自主发现的问题
3. 建议补充到固定工作流的检查项
4. 可直接展示给用户的结论`;

const SAMPLE_TENDER = `# 招标文件摘要

项目名称：智慧园区运维服务采购项目。

关键要求：

1. 投标人需要提供 7x24 小时运维响应方案。
2. 项目经理需要具有类似项目经验。
3. 需要提交服务团队人员清单。
4. 投标文件应包含数据安全、备份恢复、应急响应方案。
5. 未按要求提供承诺函或响应表，可能被视为未实质性响应。
`;

const SAMPLE_CHECKLIST = `# 当前固定检查清单

- 是否提供项目经理信息
- 是否提供服务周期
- 是否提供报价表
- 是否提供售后服务承诺
`;

function getYibiaoBridge(): YibiaoBridgeForAgentTest | undefined {
  return (window as unknown as { yibiao?: YibiaoBridgeForAgentTest }).yibiao;
}

function createInitialSteps(): TestStep[] {
  return [
    { id: 'config', label: '读取当前文本模型配置', status: 'idle' },
    { id: 'agent', label: '调用正式 agent:run IPC', status: 'idle' },
    { id: 'output', label: '校验 agent-result.md 输出', status: 'idle' },
  ];
}

function updateStep(steps: TestStep[], id: string, patch: Partial<TestStep>): TestStep[] {
  return steps.map((step) => (step.id === id ? { ...step, ...patch } : step));
}

function formatJson(value: unknown) {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function isAgentBusyResult(result: AgentRunResult | null) {
  return result?.status === 'busy' || result?.skipped === true;
}

function OpenCodeAgentTestPage() {
  const [task, setTask] = useState(DEFAULT_TASK);
  const [running, setRunning] = useState(false);
  const [steps, setSteps] = useState<TestStep[]>(() => createInitialSteps());
  const [result, setResult] = useState<AgentRunResult | null>(null);
  const [runtimeStatus, setRuntimeStatus] = useState<AgentRuntimeStatus | null>(null);
  const [error, setError] = useState('');
  const [busyMessage, setBusyMessage] = useState('');

  const yibiao = useMemo(() => getYibiaoBridge(), []);

  useEffect(() => {
    let disposed = false;
    void yibiao?.agent?.getStatus?.().then((status) => {
      if (!disposed) setRuntimeStatus(status);
    }).catch(() => undefined);
    const unsubscribe = yibiao?.agent?.onStatus?.((status) => setRuntimeStatus(status));
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, [yibiao]);

  const runTest = async () => {
    if (running) return;

    setRunning(true);
    setError('');
    setBusyMessage('');
    setResult(null);
    setSteps(createInitialSteps());

    try {
      if (!yibiao?.config?.load || !yibiao?.agent?.run) {
        throw new Error('当前 preload 未暴露 yibiao.config.load 或 yibiao.agent.run，请先完成 Main/IPC/preload 改造。');
      }

      setSteps((prev) => updateStep(prev, 'config', { status: 'running', detail: '正在读取 configStore 配置' }));
      const config = await yibiao.config.load();
      if (!config?.api_key || !config?.base_url || !config?.model_name) {
        throw new Error('请先在设置页配置文本模型 API Key、Base URL 和模型名称。');
      }
      setSteps((prev) => updateStep(prev, 'config', {
        status: 'success',
        detail: `${config.text_model_provider || 'unknown'} / ${config.model_name}`,
      }));

      setSteps((prev) => updateStep(prev, 'agent', { status: 'running', detail: '正在使用常驻 OpenCode Server、OpenCode AI proxy 执行任务' }));
      const agentResult = await yibiao.agent.run({
        title: 'OpenCode Agent 开发者链路测试',
        task,
        output_file: 'agent-result.md',
        files: [
          {
            path: 'tender.md',
            content: SAMPLE_TENDER,
          },
          {
            path: 'current-checklist.md',
            content: SAMPLE_CHECKLIST,
          },
        ],
        timeout_ms: 10 * 60 * 1000,
      });
      setResult(agentResult);
      if (isAgentBusyResult(agentResult)) {
        setBusyMessage(agentResult.message || 'Agent 正在处理其他任务，请耐心等待');
        setSteps((prev) => updateStep(prev, 'agent', {
          status: 'success',
          detail: `${agentResult.message || 'Agent 正忙'}，当前任务：${agentResult.active_task?.title || '-'}`,
        }));
        setSteps((prev) => updateStep(prev, 'output', { status: 'success', detail: 'busy 跳过，不校验输出' }));
        return;
      }
      setSteps((prev) => updateStep(prev, 'agent', {
        status: 'success',
        detail: `task_id=${agentResult.task_id}，session_id=${agentResult.session_id || '-'}`,
      }));

      setSteps((prev) => updateStep(prev, 'output', { status: 'running', detail: '正在检查输出内容' }));
      const output = String(agentResult.output_content || agentResult.assistant_text || '').trim();
      if (!agentResult.success || !output) {
        throw new Error('agent 调用完成，但未返回 output_content 或 assistant_text。');
      }
      setSteps((prev) => updateStep(prev, 'output', {
        status: 'success',
        detail: `输出 ${output.length} 字，workspace=${agentResult.workspace_dir}`,
      }));
    } catch (err) {
      const message = err instanceof Error ? err.message : 'OpenCode Agent 测试失败';
      setError(message);
      setSteps((prev) => {
        const runningStep = prev.find((step) => step.status === 'running');
        return runningStep
          ? updateStep(prev, runningStep.id, { status: 'error', detail: message })
          : prev;
      });
    } finally {
      setRunning(false);
    }
  };

  const runBusyTest = async () => {
    if (running) return;
    setRunning(true);
    setError('');
    setBusyMessage('');
    setResult(null);
    try {
      if (!yibiao?.agent?.run) {
        throw new Error('当前 preload 未暴露 yibiao.agent.run。');
      }
      const payload: AgentRunPayload = {
        title: 'OpenCode Agent busy 测试',
        task: `${task}\n\n请尽量完整检查并写入 agent-result.md。`,
        output_file: 'agent-result.md',
        files: [
          { path: 'tender.md', content: SAMPLE_TENDER },
          { path: 'current-checklist.md', content: SAMPLE_CHECKLIST },
        ],
        timeout_ms: 10 * 60 * 1000,
      };
      const first = yibiao.agent.run(payload);
      const second = await yibiao.agent.run({ ...payload, title: 'OpenCode Agent busy 测试 - 第二请求' });
      setResult(second);
      if (isAgentBusyResult(second)) {
        setBusyMessage(second.message || 'Agent 正在处理其他任务，请耐心等待');
      }
      void first.catch(() => undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'OpenCode Agent busy 测试失败');
    } finally {
      setRunning(false);
    }
  };

  const restartRuntime = async () => {
    setError('');
    setBusyMessage('');
    try {
      const status = await yibiao?.agent?.restart?.('developer-page');
      if (status) setRuntimeStatus(status);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Agent 服务重启失败');
    }
  };

  return (
    <div className={pageShell}>
      <PageHeader
        title="OpenCode Agent 开发者测试"
        subtitle="这个页面只用于验证常驻 OpenCode Server + OpenCode AI proxy + agentService 的完整链路。它不会写入现有业务数据库，也不会接入技术方案、废标项检查或查重流程。"
      />

      <div className="flex flex-col gap-4">
        <Card>
          <CardHeader
            title="常驻 Agent 状态"
            actions={<Button variant="outline" size="sm" onClick={() => { void restartRuntime(); }} disabled={running}>手动重启 Agent 服务</Button>}
          />
          <CardBody className="flex flex-col gap-2 text-[13px] text-ink-secondary">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5 tabular-nums">
              <span>phase：<strong className="text-ink">{runtimeStatus?.phase || '-'}</strong></span>
              <span>healthy：<strong className="text-ink">{runtimeStatus ? String(runtimeStatus.healthy) : '-'}</strong></span>
              <span>pid：<strong className="text-ink">{runtimeStatus?.opencode?.pid || '-'}</strong></span>
              <span>proxy：<strong className="text-ink">{runtimeStatus?.proxy ? `${runtimeStatus.proxy.active}/${runtimeStatus.proxy.queued}/${runtimeStatus.proxy.limit}` : '-'}</strong></span>
              <span>restartPending：<strong className="text-ink">{String(Boolean(runtimeStatus?.restart_pending))}</strong></span>
            </div>
            <p>{runtimeStatus?.message || '尚未收到状态'}</p>
            {runtimeStatus?.active_task && (
              <p>
                当前任务：{runtimeStatus.active_task.title}，{runtimeStatus.active_task.progress_text}，已运行 {runtimeStatus.active_task.elapsed_seconds}s，空闲 {runtimeStatus.active_task.idle_seconds}s
              </p>
            )}
            {runtimeStatus?.last_health_error && <AlertBanner tone="warning">health：{runtimeStatus.last_health_error}</AlertBanner>}
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="测试任务" />
          <CardBody className="flex flex-col gap-3">
            <Textarea
              value={task}
              onChange={(event) => setTask(event.target.value)}
              disabled={running}
              className="min-h-[180px] font-mono"
              aria-label="测试任务内容"
            />
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => { void runTest(); }} disabled={running}>
                {running ? '测试中...' : '运行完整链路测试'}
              </Button>
              <Button variant="outline" onClick={() => { void runBusyTest(); }} disabled={running}>
                并发 busy 测试
              </Button>
            </div>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="测试步骤" />
          <CardBody className="flex flex-col gap-3">
            <div className="flex flex-col gap-2">
              {steps.map((step) => (
                <div key={step.id} className="rounded-md border border-line bg-surface-subtle px-3 py-2 text-[13px]">
                  <strong className="text-ink">{step.label}：{step.status}</strong>
                  {step.detail && <div className="mt-0.5 break-all text-xs text-ink-secondary">{step.detail}</div>}
                </div>
              ))}
            </div>
            {error && <AlertBanner tone="danger"><pre className="whitespace-pre-wrap">{error}</pre></AlertBanner>}
            {busyMessage && <AlertBanner tone="warning"><pre className="whitespace-pre-wrap">{busyMessage}</pre></AlertBanner>}
          </CardBody>
        </Card>

        {result && (
          <Card>
            <CardHeader title="测试结果" />
            <CardBody className="flex flex-col gap-3">
              <h3 className="text-sm font-semibold text-ink">agent-result.md</h3>
              <pre className="rounded-md bg-[var(--paper-bg)] p-3 text-[13px] text-[var(--paper-text)] whitespace-pre-wrap">
                {result.output_content || result.assistant_text || '(无输出)'}
              </pre>
              <h3 className="text-sm font-semibold text-ink">原始返回</h3>
              <pre className={`${panelCard} overflow-x-auto text-[13px] text-ink-secondary whitespace-pre-wrap`}>
                {formatJson(result)}
              </pre>
            </CardBody>
          </Card>
        )}
      </div>
    </div>
  );
}

export default OpenCodeAgentTestPage;
