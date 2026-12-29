import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import {
  importFile,
  listCredentialWords,
  loadState,
  prepareInput,
  saveUiState,
  setCredentialWordsResolver,
} from './store';

let dataDir = '';
let oldDataDir: string | undefined;

before(async () => {
  oldDataDir = process.env.YIBIAO_DATA_DIR;
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yibiao-credential-words-test-'));
  process.env.YIBIAO_DATA_DIR = dataDir;
});

after(async () => {
  setCredentialWordsResolver(null);
  if (oldDataDir === undefined) delete process.env.YIBIAO_DATA_DIR;
  else process.env.YIBIAO_DATA_DIR = oldDataDir;
  await fs.rm(dataDir, { recursive: true, force: true });
});

test('credential-words: 资信库词随开关进入检查敏感词并改变输入签名', async () => {
  setCredentialWordsResolver(async (projectId) => {
    assert.equal(projectId, 1);
    return [
      { label: '企业名称', value: '示例建设有限公司' },
      { label: '企业简称', value: '示例建设' },
    ];
  });
  assert.deepEqual(await listCredentialWords(1), [
    { label: '企业名称', value: '示例建设有限公司' },
    { label: '企业简称', value: '示例建设' },
  ]);
  await importFile(1, 'credential.docx', Buffer.from('PK\u0003\u0004fake-docx-content'));
  const initial = await loadState(1);
  assert.equal(initial.useCredentialWords, false);
  const signatureBefore = initial.currentSignature;
  const beforeInput = await prepareInput(1);
  assert.equal(beforeInput.sensitiveWords.some((item) => item.source === 'credential'), false);

  const enabled = await saveUiState(1, { useCredentialWords: true });
  assert.equal(enabled.useCredentialWords, true);
  assert.notEqual(enabled.currentSignature, signatureBefore);
  const afterInput = await prepareInput(1);
  const credentialWords = afterInput.sensitiveWords.filter((item) => item.source === 'credential').map((item) => item.text);
  assert.deepEqual(credentialWords, ['示例建设有限公司', '示例建设']);

  const disabled = await saveUiState(1, { useCredentialWords: false });
  assert.equal(disabled.useCredentialWords, false);
  assert.equal(disabled.currentSignature, signatureBefore);
  assert.equal((await prepareInput(1)).sensitiveWords.some((item) => item.source === 'credential'), false);
});

test('credential-words: 未注入读取器时返回空列表', async () => {
  setCredentialWordsResolver(null);
  assert.deepEqual(await listCredentialWords(1), []);
});
