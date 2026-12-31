// 暗标 AI 预设提取的服务编排：读取技术方案招标文件或上传的本地招标文件，
// 本地定位格式条款片段后调用一次 AI，校验并核对原文，生成一份新的“我的预设”。
import {
  buildExtractedProfile,
  buildExtractionMessages,
  findOmissions,
  locateFormatExcerpts,
  normalizeExtraction,
  validatePresetExtractionPayload,
} from './presetExtraction';
import {
  createExtractedPreset,
  loadState,
  readTechnicalPlanTender,
  type BlindCheckWebState,
} from './store';
import { runBlindCheckTask } from './taskProgress';
import type { BlindCheckPreset, BlindCheckPresetSource, BlindCheckTaskState } from './types';

export interface PresetExtractionOptions {
  source: 'technical-plan' | 'file';
  fileName?: string;
  content?: string;
  requestJson: (request: Record<string, unknown>) => Promise<unknown>;
  /** 任务对象创建后同步回调（路由据此立即返回初始任务态）。 */
  onTaskStart?: (task: BlindCheckTaskState) => void;
}

export interface PresetExtractionResult {
  preset: BlindCheckPreset;
  state: BlindCheckWebState;
  fieldCount: number;
  unverified: number;
  omissions: number;
  fewFields: boolean;
}

export async function runBlindCheckPresetExtraction(
  projectId: number,
  options: PresetExtractionOptions,
): Promise<PresetExtractionResult> {
  return runBlindCheckTask(projectId, 'extractionTask', '开始从招标文件提取格式要求。', async (task) => {
    let tenderName: string;
    let tenderContent: string;
    await task.update(10, '正在读取招标文件。');
    if (options.source === 'file') {
      tenderName = String(options.fileName || '招标文件');
      tenderContent = String(options.content || '');
      if (!tenderContent.trim()) throw new Error('招标文件中没有可读取的文字');
    } else {
      const tender = await readTechnicalPlanTender(projectId);
      if (!tender.available) throw new Error('技术方案中暂无招标文件，请先在技术方案中上传招标文件，或选择本地招标文件');
      tenderName = tender.fileName;
      tenderContent = tender.content;
    }
    if (typeof options.requestJson !== 'function') throw new Error('AI 服务未初始化，无法提取格式要求');

    const located = locateFormatExcerpts(tenderContent);
    if (!located.text) {
      throw new Error('未在招标文件中找到技术标排版要求（字体、字号、行距、页边距等）。如果是扫描版 PDF，请先使用文字版/OCR 后的文件重试');
    }
    await task.update(30, '已定位格式条款，正在调用 AI 提取。');
    if (task.signal.aborted) throw new Error('任务已取消');
    const parsed = await options.requestJson({
      messages: buildExtractionMessages(located.text),
      response_format: { type: 'json_object' },
      logTitle: '暗标格式要求提取',
      progressLabel: '暗标格式要求提取',
      failureMessage: '从招标文件提取格式要求失败',
      validator: validatePresetExtractionPayload,
      max_retries: 2,
    });
    if (task.signal.aborted) throw new Error('任务已取消');
    await task.update(75, 'AI 已返回结果，正在核对招标原文。');
    const extraction = normalizeExtraction(parsed, tenderContent);
    const fieldCount = Object.keys(extraction.fields).length;
    if (!fieldCount) {
      throw new Error('AI 未从招标文件片段中提取到可检查的格式要求，请核对招标文件是否包含技术标排版要求');
    }
    const { profile, unspecified } = buildExtractedProfile(extraction);
    const unverified = Object.values(extraction.fields).filter((item) => !item.verified).length;
    // 只在发给 AI 的格式条款片段里找漏提，招标文件其他章节（商务标等）的同类字眼不算。
    const omissions = findOmissions(located.text, extraction);
    const source: BlindCheckPresetSource = {
      version: 1,
      tenderName,
      extractedAt: new Date().toISOString(),
      fields: extraction.fields,
      unspecified,
      manual: extraction.manual,
      manualFields: extraction.manualFields,
      omissions,
      dropped: extraction.dropped,
      notes: extraction.notes,
    };
    await task.update(90, '正在保存生成的格式预设。');
    const created = await createExtractedPreset(projectId, {
      tenderName,
      tenderContent,
      profile,
      source,
    });
    await task.success('格式要求提取完成。', {
      presetId: created.preset.id,
      presetName: created.preset.name,
      fieldCount,
      unverified,
      omissions: omissions.length,
      fewFields: fieldCount < 3,
    });
    return {
      preset: created.preset,
      state: await loadState(projectId),
      fieldCount,
      unverified,
      omissions: omissions.length,
      fewFields: fieldCount < 3,
    };
  }, { onStart: options.onTaskStart });
}
