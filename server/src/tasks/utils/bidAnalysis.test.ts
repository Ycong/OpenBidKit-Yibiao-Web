import assert from 'node:assert/strict';
import test from 'node:test';
import { bidAnalysisTasks, runBidAnalysisPromptTask } from './bidAnalysis';

const projectInfo = bidAnalysisTasks.find((task) => task.id === 'projectInfo')!;
const validProjectInfo = {
  project_name: '项目',
  project_number: '没有提及',
  project_type: '没有提及',
  project_budget: '没有提及',
  project_address: '没有提及',
};

function fakeJsonAi(result: unknown = validProjectInfo) {
  const jsonRequests: any[] = [];
  const chatRequests: any[] = [];
  return {
    jsonRequests,
    chatRequests,
    aiService: {
      collectJsonResponse: async (request: any) => {
        jsonRequests.push(request);
        if (typeof request.validator === 'function') request.validator(result);
        return result;
      },
      chat: async (request: any) => {
        chatRequests.push(request);
        return 'markdown';
      },
      requestJson: async () => {
        throw new Error('unused requestJson');
      },
      parseJsonResponseContent: async () => {
        throw new Error('unused parseJsonResponseContent');
      },
      getConfig: () => ({ context_length_limit: 400000 }),
      listModels: async () => [],
    } as any,
  };
}

test('JSON 招标解析项通过 collectJsonResponse 携带 schemaHint 和 validator', async () => {
  const { aiService, jsonRequests, chatRequests } = fakeJsonAi();
  const content = await runBidAnalysisPromptTask({
    aiService,
    fileContent: '招标内容',
    fileSegments: ['招标内容'],
    task: projectInfo,
  });

  assert.equal(jsonRequests.length, 1);
  assert.equal(chatRequests.length, 0);
  const request = jsonRequests[0];
  assert.equal(request.schemaHint, projectInfo.outputJson);
  assert.equal(request.response_format?.type, 'json_object');
  assert.equal(request.logTitle, '招标解析-项目信息');
  assert.equal(content, JSON.stringify(validProjectInfo, null, 2));
  assert.deepEqual(JSON.parse(content), validProjectInfo);
  assert.throws(() => request.validator({ project_name: '项目' }), /“项目信息”缺少必填字段：/);
  assert.throws(() => request.validator({ ...validProjectInfo, extra: 'x' }), /“项目信息”包含未声明的多余字段：extra/);
  assert.throws(() => request.validator({ ...validProjectInfo, project_name: '  ' }), /“项目信息”以下字段值必须为非空字符串（原文无信息时填“没有提及”）：project_name/);
  assert.throws(() => request.validator([]), /“项目信息”返回结果必须是 JSON 对象/);
});

test('DB 覆盖任务缺少 schema 元数据时按任务 id 回退内置结构', async () => {
  const dbTask = { ...projectInfo, outputJson: undefined, expectedKeys: undefined };
  const { aiService, jsonRequests } = fakeJsonAi();

  await runBidAnalysisPromptTask({
    aiService,
    fileContent: '招标内容',
    fileSegments: ['招标内容'],
    task: dbTask,
  });

  assert.equal(jsonRequests.length, 1);
  assert.equal(jsonRequests[0].schemaHint, projectInfo.outputJson);
  assert.equal(typeof jsonRequests[0].validator, 'function');
});

test('自定义 JSON 任务无内置 schema 时仍走修复但不强制校验器', async () => {
  const customTask = {
    id: 'customJson',
    label: '自定义统计',
    required: false,
    output: 'json' as const,
    description: '自定义统计',
    prompt: () => '返回任意 JSON',
  };
  const arbitrary = { count: 3, items: ['a'] };
  const { aiService, jsonRequests, chatRequests } = fakeJsonAi(arbitrary);

  const content = await runBidAnalysisPromptTask({
    aiService,
    fileContent: '招标内容',
    fileSegments: ['招标内容'],
    task: customTask,
  });

  assert.equal(jsonRequests.length, 1);
  assert.equal(chatRequests.length, 0);
  assert.equal(jsonRequests[0].validator, undefined);
  assert.equal(jsonRequests[0].schemaHint, '');
  assert.deepEqual(JSON.parse(content), arbitrary);
});

test('分段合并请求携带目标结构、键名保持要求与严格校验器', async () => {
  const { aiService, jsonRequests, chatRequests } = fakeJsonAi();
  const content = await runBidAnalysisPromptTask({
    aiService,
    fileContent: '段一段二',
    fileSegments: ['段一', '段二'],
    task: projectInfo,
  });

  assert.equal(jsonRequests.length, 3);
  assert.equal(chatRequests.length, 0);
  const mergeRequest = jsonRequests.find((request) => JSON.stringify(request.messages).includes('合并要求'))!;
  assert.ok(mergeRequest);
  assert.equal(mergeRequest.schemaHint, projectInfo.outputJson);
  assert.equal(typeof mergeRequest.validator, 'function');
  const text = mergeRequest.messages.map((message: any) => String(message.content || '')).join('\n');
  assert.match(text, /目标 JSON 格式：/);
  assert.match(text, /严格保持目标 JSON 格式中的全部键名与结构不变/);
  assert.ok(text.includes(projectInfo.outputJson!));
  assert.throws(() => mergeRequest.validator({ project_name: '项目' }), /缺少必填字段/);
  assert.throws(() => mergeRequest.validator({ ...validProjectInfo, extra: 'x' }), /包含未声明的多余字段/);
  assert.throws(() => mergeRequest.validator({ ...validProjectInfo, project_budget: '' }), /必须为非空字符串/);
  assert.deepEqual(JSON.parse(content), validProjectInfo);
});
