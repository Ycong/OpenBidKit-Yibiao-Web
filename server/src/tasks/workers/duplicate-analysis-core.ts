// 查重分析计算核心（在 worker_threads 内运行，无 Prisma / Fastify 依赖）。
// 由原 tasks/runners/duplicate-analysis.ts 的流水线逻辑迁出：正文提取、元数据、目录、正文、图片比对。
// 只通过 emit(section, partial) 上报各小节状态，由主线程负责写库与 SSE 广播。
import path from 'node:path';
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import {
  stableFileId,
  extractMetadata,
  buildRows,
  splitTenderSentences,
  buildOutlineItems,
  buildOutlineComparison,
  splitContentSentences,
  buildTenderSourceMatcher,
  buildDuplicateSentences,
  extractImageOccurrences,
  readImageTargetBuffer,
  buildDuplicateImages,
  type DuplicateFile,
  type MetadataFile,
  type OutlineFile,
} from '../utils/duplicateAnalysisHelpers';

export type DuplicateSectionKey = 'metadataAnalysis' | 'outlineAnalysis' | 'contentAnalysis' | 'imageAnalysis';
export type DuplicatePipelineEmit = (section: DuplicateSectionKey, partial: Record<string, unknown>) => void;

export interface DuplicatePipelineInput {
  /** 工作区绝对目录（file_path 相对它解析）。 */
  workspaceDir: string;
  /** 正文提取产物目录（绝对路径）。 */
  contentDir: string;
  tenderFiles: DuplicateFile[];
  bidFiles: DuplicateFile[];
}

async function readContentMarkdown(contentFiles: Record<string, unknown>[], file: DuplicateFile): Promise<string> {
  const fileId = stableFileId(file);
  const item = contentFiles.find((entry) => entry.file_id === fileId && entry.status === 'success' && entry.content_path);
  if (!item) throw new Error('正文内容尚未成功提取，无法进行分析');
  return fs.readFile(item.content_path as string, 'utf-8');
}

async function readCombinedTenderMarkdown(contentFiles: Record<string, unknown>[], tenderFiles: DuplicateFile[]): Promise<string> {
  const parts: string[] = [];
  for (const file of tenderFiles) {
    const markdown = await readContentMarkdown(contentFiles, file);
    if (String(markdown || '').trim()) parts.push(String(markdown).trim());
  }
  return parts.join('\n\n');
}

async function runContentExtraction(
  emit: DuplicatePipelineEmit,
  contentDir: string,
  workspaceDir: string,
  allFiles: DuplicateFile[],
  tenderFiles: DuplicateFile[],
): Promise<Record<string, unknown>[]> {
  await fs.mkdir(contentDir, { recursive: true });
  const results: Record<string, unknown>[] = [];
  await emit('metadataAnalysis', { contentExtraction: { status: 'running', completed: 0, total: allFiles.length }, message: '正在提取正文内容' });

  const { convertPathToMarkdown } = await import('../../document/doc2markdown/convert.mjs');
  for (const file of allFiles) {
    const fileId = stableFileId(file);
    try {
      const absolutePath = path.resolve(workspaceDir, file.file_path);
      const markdown = (await convertPathToMarkdown(absolutePath, {
        includeImages: true,
        imageResolver: async (image: { buffer: Buffer; mime: string; sourceName: string }) => `data:${image.mime};base64,${image.buffer.toString('base64')}`,
      })).trim();
      const contentPath = path.join(contentDir, `${fileId}.md`);
      await fs.writeFile(contentPath, markdown, 'utf-8');
      results.push({ file_id: fileId, file_name: file.file_name, status: 'success', content_path: contentPath, content_length: markdown.length });
    } catch (error) {
      results.push({ file_id: fileId, file_name: file.file_name, status: 'error', error: error instanceof Error ? error.message : '正文提取失败' });
    }
    emit('metadataAnalysis', {
      contentExtraction: { status: 'running', completed: results.length, total: allFiles.length },
      contentFiles: results,
      message: `正文内容提取 ${results.length}/${allFiles.length}`,
    });
  }

  const status = results.some((item) => item.status === 'error') ? 'error' : 'success';
  emit('metadataAnalysis', {
    contentExtraction: { status, completed: results.length, total: allFiles.length },
    contentFiles: results,
  });
  return results;
}

async function runMetadataExtraction(
  emit: DuplicatePipelineEmit,
  workspaceDir: string,
  bidFiles: DuplicateFile[],
): Promise<MetadataFile[]> {
  const results: MetadataFile[] = [];
  emit('metadataAnalysis', { metadataExtraction: { status: 'running', completed: 0, total: bidFiles.length }, message: '正在提取投标文件元数据' });

  for (const file of bidFiles) {
    const fileId = stableFileId(file);
    try {
      const absFile: DuplicateFile = { ...file, file_path: path.resolve(workspaceDir, file.file_path) };
      results.push({ file_id: fileId, file_name: file.file_name, status: 'success', metadata: await extractMetadata(absFile) });
    } catch (error) {
      results.push({ file_id: fileId, file_name: file.file_name, status: 'error', error: error instanceof Error ? error.message : '元数据提取失败', metadata: [] });
    }
    const rows = buildRows(results);
    emit('metadataAnalysis', {
      metadataExtraction: { status: 'running', completed: results.length, total: bidFiles.length },
      files: results,
      rows,
      message: `元数据提取 ${results.length}/${bidFiles.length}`,
    });
  }
  const status = results.some((item) => item.status === 'error') ? 'error' : 'success';
  emit('metadataAnalysis', {
    metadataExtraction: { status, completed: results.length, total: bidFiles.length },
    files: results,
    rows: buildRows(results),
  });
  return results;
}

async function runOutlineAnalysis(
  emit: DuplicatePipelineEmit,
  tenderFiles: DuplicateFile[],
  bidFiles: DuplicateFile[],
  contentFiles: Record<string, unknown>[],
): Promise<OutlineFile[]> {
  emit('outlineAnalysis', { status: 'running', progress: 5, extraction: { status: 'running', completed: 0, total: bidFiles.length }, message: '正在准备目录分析' });
  const results: OutlineFile[] = [];
  let tenderSentences: { text: string; normalized: string }[] = [];
  if (Array.isArray(tenderFiles) && tenderFiles.length) {
    try {
      const tenderMarkdown = await readCombinedTenderMarkdown(contentFiles, tenderFiles);
      tenderSentences = splitTenderSentences(tenderMarkdown);
    } catch (error) {
      emit('outlineAnalysis', { message: `招标文件句子白名单生成失败，继续对比投标文件目录：${error instanceof Error ? error.message : String(error)}` });
    }
  }

  emit('outlineAnalysis', { tenderSentenceCount: tenderSentences.length, message: '正在提取投标文件目录' });
  for (const file of bidFiles) {
    const fileId = stableFileId(file);
    try {
      const markdown = await readContentMarkdown(contentFiles, file);
      const extracted = buildOutlineItems(markdown, tenderSentences);
      const tenderMatchedCount = extracted.items.filter((item) => item.from_tender).length;
      results.push({ file_id: fileId, file_name: file.file_name, status: 'success', source: extracted.source, confidence: extracted.confidence, item_count: extracted.items.length, tender_matched_count: tenderMatchedCount, items: extracted.items });
    } catch (error) {
      results.push({ file_id: fileId, file_name: file.file_name, status: 'error', item_count: 0, tender_matched_count: 0, items: [], error: error instanceof Error ? error.message : '目录提取失败' });
    }
    emit('outlineAnalysis', {
      status: 'running',
      progress: bidFiles.length ? Math.round((results.length / bidFiles.length) * 80) : 80,
      extraction: { status: 'running', completed: results.length, total: bidFiles.length },
      files: results,
      tenderSentenceCount: tenderSentences.length,
      tenderMatchedItemCount: results.reduce((sum, item) => sum + (item.tender_matched_count || 0), 0),
      message: `目录提取 ${results.length}/${bidFiles.length}`,
    });
  }

  const comparison = buildOutlineComparison(results);
  const failed = results.some((item) => item.status === 'error');
  emit('outlineAnalysis', {
    status: failed ? 'error' : 'success',
    progress: 100,
    message: failed ? '部分文件目录分析失败' : '目录分析完成',
    extraction: { status: failed ? 'error' : 'success', completed: results.length, total: bidFiles.length },
    files: results,
    tenderSentenceCount: tenderSentences.length,
    tenderMatchedItemCount: results.reduce((sum, item) => sum + (item.tender_matched_count || 0), 0),
    duplicateGroups: comparison.duplicateGroups,
    pairwiseSimilarities: comparison.pairwiseSimilarities,
  });
  return results;
}

async function runContentDuplicateAnalysis(
  emit: DuplicatePipelineEmit,
  tenderFiles: DuplicateFile[],
  bidFiles: DuplicateFile[],
  contentFiles: Record<string, unknown>[],
): Promise<{ status: string; duplicateSentences: Record<string, unknown>[] }> {
  emit('contentAnalysis', { status: 'running', progress: 5, extraction: { status: 'running', completed: 0, total: bidFiles.length }, message: '正在准备正文比对' });
  let tenderMatcher = buildTenderSourceMatcher([]);
  if (Array.isArray(tenderFiles) && tenderFiles.length) {
    try {
      const tenderMarkdown = await readCombinedTenderMarkdown(contentFiles, tenderFiles);
      tenderMatcher = buildTenderSourceMatcher(splitContentSentences(tenderMarkdown));
    } catch (error) {
      emit('contentAnalysis', { message: `招标文件句子白名单生成失败，继续比对投标正文：${error instanceof Error ? error.message : String(error)}` });
    }
  }

  const globalSentences = new Map<string, { sentence: string; normalized: string; file_ids: string[]; occurrences: Record<string, number>; first_order: number }>();
  let totalSentenceCount = 0;
  let tenderMatchedSentenceCount = 0;
  let firstOrder = 0;

  for (let i = 0; i < bidFiles.length; i += 1) {
    const file = bidFiles[i];
    const fileId = stableFileId(file);
    try {
      const markdown = await readContentMarkdown(contentFiles, file);
      const sentences = splitContentSentences(markdown);
      totalSentenceCount += sentences.length;
      const local = new Map<string, { sentence: string; count: number; order: number }>();
      for (const sentence of sentences) {
        const tenderMatch = tenderMatcher.match(sentence);
        if (tenderMatch) {
          tenderMatchedSentenceCount += 1;
          continue;
        }
        const current = local.get(sentence.normalized) || { sentence: sentence.sentence, count: 0, order: firstOrder++ };
        current.count += 1;
        local.set(sentence.normalized, current);
      }

      for (const [normalized, item] of local.entries()) {
        const global = globalSentences.get(normalized) || { sentence: item.sentence, normalized, file_ids: [] as string[], occurrences: {} as Record<string, number>, first_order: item.order };
        if (!global.file_ids.includes(fileId)) global.file_ids.push(fileId);
        global.occurrences[fileId] = item.count;
        globalSentences.set(normalized, global);
      }
    } catch (error) {
      emit('contentAnalysis', { message: `${file.file_name} 正文比对失败：${error instanceof Error ? error.message : String(error)}` });
    }

    emit('contentAnalysis', {
      status: 'running',
      progress: bidFiles.length ? Math.round((globalSentences.size ? 10 : 5) + ((i + 1) / bidFiles.length) * 80) : 85,
      tenderSentenceCount: tenderMatcher.tenderSentenceCount,
      tenderMatchedSentenceCount,
      totalSentenceCount,
      extraction: { status: 'running', completed: i + 1, total: bidFiles.length },
      message: `正文比对 ${i + 1}/${bidFiles.length}`,
    });
  }

  const duplicateSentences = buildDuplicateSentences(globalSentences);
  emit('contentAnalysis', {
    status: 'success',
    progress: 100,
    message: '正文比对完成',
    tenderSentenceCount: tenderMatcher.tenderSentenceCount,
    tenderMatchedSentenceCount,
    totalSentenceCount,
    extraction: { status: 'success', completed: bidFiles.length, total: bidFiles.length },
    duplicateSentences,
  });
  return { status: 'success', duplicateSentences: duplicateSentences as unknown as Record<string, unknown>[] };
}

async function runImageDuplicateAnalysis(
  emit: DuplicatePipelineEmit,
  bidFiles: DuplicateFile[],
  contentFiles: Record<string, unknown>[],
): Promise<{ status: string; duplicateImages: Record<string, unknown>[] }> {
  emit('imageAnalysis', { status: 'running', progress: 5, extraction: { status: 'running', completed: 0, total: bidFiles.length }, message: '正在准备图片比对' });
  const results: Record<string, unknown>[] = [];
  const globalImages = new Map<string, { hash: string; preview_url: string; file_ids: string[]; occurrences: Record<string, number>; locations: Record<string, unknown> }>();
  let totalImageCount = 0;

  for (const file of bidFiles) {
    const fileId = stableFileId(file);
    try {
      const markdown = await readContentMarkdown(contentFiles, file);
      const imageOccurrences = extractImageOccurrences(markdown);
      totalImageCount += imageOccurrences.length;
      const local = new Map<string, { count: number; preview_url: string; locations: unknown[] }>();
      for (const occurrence of imageOccurrences) {
        try {
          const buffer = await readImageTargetBuffer(occurrence.target);
          if (!buffer?.length) continue;
          const hash = createHash('sha256').update(buffer).digest('hex');
          const current = local.get(hash) || { count: 0, preview_url: occurrence.target, locations: [] as unknown[] };
          current.count += 1;
          current.locations.push({ image_index: occurrence.index, directory: occurrence.directory, previous_sentence: occurrence.previous_sentence });
          local.set(hash, current);
        } catch {
          // 单张图片读不出时跳过，不影响同文件其他图片比对。
        }
      }

      for (const [hash, item] of local.entries()) {
        const global = globalImages.get(hash) || { hash, preview_url: item.preview_url, file_ids: [] as string[], occurrences: {} as Record<string, number>, locations: {} as Record<string, unknown> };
        if (!global.file_ids.includes(fileId)) global.file_ids.push(fileId);
        global.occurrences[fileId] = item.count;
        global.locations[fileId] = item.locations;
        globalImages.set(hash, global);
      }
      results.push({ file_id: fileId, file_name: file.file_name, status: 'success', image_count: imageOccurrences.length, unique_image_count: local.size });
    } catch (error) {
      results.push({ file_id: fileId, file_name: file.file_name, status: 'error', image_count: 0, unique_image_count: 0, error: error instanceof Error ? error.message : '图片比对失败' });
    }

    emit('imageAnalysis', {
      status: 'running',
      progress: bidFiles.length ? Math.round((results.length / bidFiles.length) * 85) : 85,
      extraction: { status: 'running', completed: results.length, total: bidFiles.length },
      files: results,
      totalImageCount,
      message: `图片比对 ${results.length}/${bidFiles.length}`,
    });
  }

  const duplicateImages = buildDuplicateImages(globalImages);
  const failed = results.some((item) => item.status === 'error');
  emit('imageAnalysis', {
    status: failed ? 'error' : 'success',
    progress: 100,
    message: failed ? '部分文件图片比对失败' : '图片比对完成',
    extraction: { status: failed ? 'error' : 'success', completed: results.length, total: bidFiles.length },
    files: results,
    totalImageCount,
    duplicateImages,
  });
  return { status: failed ? 'error' : 'success', duplicateImages };
}

/** 查重分析完整流水线（在 worker 内执行）；返回 success / error。 */
export async function runDuplicatePipelineCore(
  input: DuplicatePipelineInput,
  emit: DuplicatePipelineEmit,
): Promise<'success' | 'error'> {
  const { contentDir, workspaceDir } = input;
  const tenderFiles = input.tenderFiles || [];
  const bidFiles = input.bidFiles || [];
  const allFiles = [...tenderFiles, ...bidFiles].filter(Boolean);
  try {
    const contentPromise = runContentExtraction(emit, contentDir, workspaceDir, allFiles, tenderFiles);
    const metadataFiles = await runMetadataExtraction(emit, workspaceDir, bidFiles);
    emit('outlineAnalysis', { status: 'running', progress: 1, message: '元数据提取完成，等待正文内容用于目录分析', extraction: { status: 'running', completed: 0, total: bidFiles.length } });
    emit('contentAnalysis', { status: 'running', progress: 1, message: '元数据提取完成，等待正文内容用于正文比对', extraction: { status: 'running', completed: 0, total: bidFiles.length } });
    emit('imageAnalysis', { status: 'running', progress: 1, message: '元数据提取完成，等待正文内容用于图片比对', extraction: { status: 'running', completed: 0, total: bidFiles.length } });
    const contentFiles = await contentPromise;
    const [outlineFiles, contentResult, imageResult] = await Promise.all([
      runOutlineAnalysis(emit, tenderFiles, bidFiles, contentFiles),
      runContentDuplicateAnalysis(emit, tenderFiles, bidFiles, contentFiles),
      runImageDuplicateAnalysis(emit, bidFiles, contentFiles),
    ]);
    const failed = contentFiles.some((item) => item.status === 'error')
      || metadataFiles.some((item) => item.status === 'error')
      || outlineFiles.some((item) => item.status === 'error')
      || contentResult.status === 'error'
      || imageResult.status === 'error';
    emit('metadataAnalysis', { status: failed ? 'error' : 'success', progress: 100, message: failed ? '部分文件分析失败' : '元数据分析完成' });
    return failed ? 'error' : 'success';
  } catch (error) {
    emit('metadataAnalysis', { status: 'error', progress: 100, message: error instanceof Error ? error.message : '元数据分析失败' });
    return 'error';
  }
}
