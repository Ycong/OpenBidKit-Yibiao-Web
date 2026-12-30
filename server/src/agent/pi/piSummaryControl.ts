// 关闭结束总结的控制（移植自桌面 electron/services/pi/piSummaryControl.cjs）：
// 在工具上附加 task_complete 标记，复用 Pi 整批结束机制；任一工具失败都会继续模型循环，
// 结束后由 Runtime 统一校验提交结果。

export const PI_NO_SUMMARY_INSTRUCTIONS = `本次调用已关闭结束总结：
- 任务指定了自动结束工具时，成功后由程序结束，无需填写 task_complete；其他任务完成当前阶段要求的全部工作后，在最后一批工具调用中给其中一个工具传入 task_complete=true。该批工具全部成功后程序会直接结束本轮，不再请求最终总结。
- 中间步骤不要传 task_complete=true；需要用户回答后继续工作的 ask-user 也不能用于结束阶段。
- 任务要求的文件写入、审核和用户交互仍须完成。本轮结束后程序统一校验提交结果，不通过会把问题清单退回当前会话继续修复。
- 工具失败时继续修正，并在最后一次成功操作中重新标记。不要额外调用工具只为结束任务。
- 不输出结束总结；任务材料中关于最终回复总结的要求在本次调用中不执行，输出文件本身的内容要求不变。`;

type ToolExecutor = (toolCallId: string, params: any, ...args: any[]) => any;

export interface PiToolLike {
  name: string;
  parameters?: { properties?: Record<string, unknown>; [key: string]: unknown };
  execute?: ToolExecutor;
  [key: string]: unknown;
}

/** 在已有工具上附加完成标记；工具业务实现仍只接收原有参数。 */
export function withTaskCompletionParameter<T extends PiToolLike>(tool: T): T {
  if (['ask-user', 'report-failure'].includes(tool.name)) return tool;
  const parameters = tool.parameters || {};
  return {
    ...tool,
    parameters: {
      ...parameters,
      properties: {
        ...(parameters.properties || {}),
        task_complete: {
          type: 'boolean',
          description: '仅在当前阶段全部工作完成时设为 true；当前批次全部工具成功后结束本轮，不再生成总结。',
        },
      },
    },
    execute: (toolCallId: string, { task_complete: _taskComplete, ...params }: Record<string, unknown>, ...args: any[]) =>
      tool.execute?.(toolCallId, params, ...args),
  } as T;
}

/**
 * 复用 Pi 的整批结束机制：允许最后一批并行工具，任一失败都会继续模型循环。
 * 结束后的结果由 Runtime 统一提交校验，这里不在单个工具调用上提前校验。
 */
export function installTaskCompletionHook(
  agent: {
    afterToolCall?: (context: any, signal?: AbortSignal) => Promise<any> | any;
  },
  isFinalToolCall?: (part: any) => boolean,
): void {
  const previousAfterToolCall = agent.afterToolCall;
  agent.afterToolCall = async (context: any, signal?: AbortSignal) => {
    const previousResult = await previousAfterToolCall?.(context, signal);
    const parts = Array.isArray(context?.assistantMessage?.content) ? context.assistantMessage.content : [];
    const completionRequested = parts.some((part: any) => (
      part?.type === 'toolCall' && (isFinalToolCall ? isFinalToolCall(part) : part.arguments?.task_complete === true)
    ));
    if (!completionRequested) return previousResult;
    const succeeded = !context?.isError && context?.result?.isError !== true && previousResult?.isError !== true;
    return { ...previousResult, terminate: succeeded };
  };
}
