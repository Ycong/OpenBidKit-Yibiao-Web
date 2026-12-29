// 知识库命名空间的 Web 实现：window.yibiao.knowledgeBase.* 的底层。
// 公司共享（无 userId 过滤，服务端按 JWT 鉴权但不隔离）。DTO 全 snake_case，
// 与桌面 knowledge-base/types.ts 一致（不像 technical_plan 的混合大小写）。
// upload/retry/startMatching/migrateLegacy 暂不实现（P4 文件上传 + P6 任务引擎）；
// onEvent 推送待 P6 SSE。getOutlineReferences 供 technical_plan 跨域参考文档选择。
import { http } from './http';

export interface KnowledgeFolderDto {
  id: string;
  name: string;
  type?: 'document' | 'image';
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface KnowledgeDocumentDto {
  id: string;
  folder_id: string;
  file_name: string;
  status: string;
  progress: number;
  message: string;
  item_count: number;
  block_count: number;
  filtered_block_count: number;
  candidate_item_count: number;
  discarded_block_count: number;
  system_discarded_after_retry_count: number;
  last_batch_size?: number;
  sort_order: number;
  created_at: string;
  updated_at: string;
  error?: string;
}

export interface KnowledgeBaseIndex {
  folders: KnowledgeFolderDto[];
  documents: KnowledgeDocumentDto[];
}

export interface KnowledgeBaseMutationResult {
  success: boolean;
  message: string;
}

export interface KnowledgeBaseUploadResult {
  success: boolean;
  message: string;
  documents?: KnowledgeDocumentDto[];
}

export interface KnowledgeBaseRetryDocumentResult {
  success: boolean;
  message: string;
  document?: KnowledgeDocumentDto;
}

export interface KnowledgeBaseIndexMutationResult extends KnowledgeBaseMutationResult {
  index: KnowledgeBaseIndex;
  document?: KnowledgeDocumentDto;
}

export interface KnowledgeBaseSearchResult {
  document_id: string;
  folder_id: string;
  folder_name: string;
  file_name: string;
  item_id: string;
  title: string;
  resume: string;
  snippet: string;
  match_field: 'file_name' | 'title' | 'resume' | 'content';
}

export interface KnowledgeBaseSearchPage {
  items: KnowledgeBaseSearchResult[];
  total: number;
  page: number;
  pageSize: number;
}

export interface KnowledgeImageDto {
  id: string;
  folder_id: string;
  name: string;
  description: string;
  tags: string[];
  file_name: string;
  mime_type: string;
  size: number;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface KnowledgeImageMutationResult {
  success: boolean;
  message: string;
  imageId?: string;
}

function toApiError(error: unknown, fallback: string): Error {
  const responseMessage = (error as { response?: { data?: { message?: unknown } } })?.response?.data?.message;
  if (typeof responseMessage === 'string' && responseMessage.trim()) return new Error(responseMessage);
  if (error instanceof Error && error.message) return new Error(error.message);
  return new Error(fallback);
}

export const knowledgeBaseApi = {
  list(): Promise<KnowledgeBaseIndex> {
    return http.get<KnowledgeBaseIndex>('/knowledge-base').then((r) => r.data);
  },
  getMigrationStatus(): Promise<Record<string, unknown>> {
    return http.get<Record<string, unknown>>('/knowledge-base/migration-status').then((r) => r.data);
  },
  search(request: { keyword: string; page: number }): Promise<KnowledgeBaseSearchPage> {
    return http.post<KnowledgeBaseSearchPage>('/knowledge-base/search', request).then((r) => r.data);
  },
  createFolder(name: string): Promise<KnowledgeFolderDto> {
    return http.post<KnowledgeFolderDto>('/knowledge-base/folders', { name }).then((r) => r.data);
  },
  renameFolder(folderId: string, name: string): Promise<KnowledgeFolderDto> {
    return http.patch<KnowledgeFolderDto>(`/knowledge-base/folders/${encodeURIComponent(folderId)}`, { name }).then((r) => r.data);
  },
  reorderFolder(draggedFolderId: string, targetFolderId: string, position: 'before' | 'after'): Promise<KnowledgeBaseIndexMutationResult> {
    return http
      .post<KnowledgeBaseIndexMutationResult>('/knowledge-base/folders/reorder', { draggedFolderId, targetFolderId, position })
      .then((r) => r.data);
  },
  deleteFolder(folderId: string): Promise<KnowledgeBaseMutationResult> {
    return http.delete<KnowledgeBaseMutationResult>(`/knowledge-base/folders/${encodeURIComponent(folderId)}`).then((r) => r.data);
  },
  deleteDocument(documentId: string): Promise<KnowledgeBaseMutationResult> {
    return http.delete<KnowledgeBaseMutationResult>(`/knowledge-base/documents/${encodeURIComponent(documentId)}`).then((r) => r.data);
  },
  moveDocument(
    documentId: string,
    targetFolderId: string,
    targetDocumentId?: string | null,
    position?: 'before' | 'after',
  ): Promise<KnowledgeBaseIndexMutationResult> {
    return http
      .post<KnowledgeBaseIndexMutationResult>('/knowledge-base/documents/move', {
        documentId,
        targetFolderId,
        targetDocumentId: targetDocumentId ?? null,
        position,
      })
      .then((r) => r.data);
  },
  readMarkdown(documentId: string): Promise<string> {
    return http.get<string>(`/knowledge-base/documents/${encodeURIComponent(documentId)}/markdown`).then((r) => r.data ?? '');
  },
  readItems(documentId: string): Promise<unknown[]> {
    return http.get<unknown[]>(`/knowledge-base/documents/${encodeURIComponent(documentId)}/items`).then((r) => r.data);
  },
  readAnalysis(documentId: string): Promise<Record<string, unknown>> {
    return http.get<Record<string, unknown>>(`/knowledge-base/documents/${encodeURIComponent(documentId)}/analysis`).then((r) => r.data);
  },
  getOutlineReferences(documentIds: string[]): Promise<{ items: Array<{ id: string; title: string; resume: string }> }> {
    return http.post<{ items: Array<{ id: string; title: string; resume: string }> }>('/knowledge-base/outline-references', { documentIds }).then((r) => r.data);
  },
  uploadDocuments(folderId: string, files: File[]): Promise<KnowledgeBaseUploadResult> {
    const form = new FormData();
    for (const file of files) form.append('files', file, file.name);
    // 文档解析（prepareDocument）已改后台 fire-and-forget，请求只剩 body 上传 + 落盘。
    // 但大 docx（数百页）的 body 上传——尤其从 SMB 网络共享读取时——可能数倍于全局 30s 超时。
    // 上传是用户主动等待的交互操作，此处放宽到 10 分钟仅作用于本请求。
    return http
      .post<KnowledgeBaseUploadResult>(`/knowledge-base/folders/${encodeURIComponent(folderId)}/documents/upload`, form, {
        timeout: 600000,
      })
      .then((r) => r.data);
  },
  retryDocument(documentId: string): Promise<KnowledgeBaseRetryDocumentResult> {
    return http
      .post<KnowledgeBaseRetryDocumentResult>(`/knowledge-base/documents/${encodeURIComponent(documentId)}/retry`)
      .then((r) => r.data);
  },
  startMatching(documentId: string, batchSize: number): Promise<KnowledgeBaseRetryDocumentResult> {
    return http
      .post<KnowledgeBaseRetryDocumentResult>(`/knowledge-base/documents/${encodeURIComponent(documentId)}/match`, { batchSize })
      .then((r) => r.data);
  },
};

export const knowledgeImageApi = {
  listFolders(): Promise<KnowledgeFolderDto[]> {
    return http
      .get<{ folders: KnowledgeFolderDto[] }>('/knowledge-images/folders')
      .then((r) => r.data.folders)
      .catch((error) => {
        throw toApiError(error, '读取图片文件夹失败');
      });
  },
  createFolder(name: string): Promise<KnowledgeFolderDto> {
    return http
      .post<KnowledgeFolderDto>('/knowledge-images/folders', { name })
      .then((r) => r.data)
      .catch((error) => {
        throw toApiError(error, '创建图片文件夹失败');
      });
  },
  renameFolder(folderId: string, name: string): Promise<KnowledgeFolderDto> {
    return http
      .patch<KnowledgeFolderDto>(`/knowledge-images/folders/${encodeURIComponent(folderId)}`, { name })
      .then((r) => r.data)
      .catch((error) => {
        throw toApiError(error, '重命名图片文件夹失败');
      });
  },
  deleteFolder(folderId: string): Promise<KnowledgeBaseMutationResult> {
    return http
      .delete<KnowledgeBaseMutationResult>(`/knowledge-images/folders/${encodeURIComponent(folderId)}`)
      .then((r) => r.data)
      .catch((error) => {
        throw toApiError(error, '删除图片文件夹失败');
      });
  },
  list(folderId: string): Promise<KnowledgeImageDto[]> {
    return http
      .get<{ images: KnowledgeImageDto[] }>('/knowledge-images', { params: { folderId } })
      .then((r) => r.data.images)
      .catch((error) => {
        throw toApiError(error, '读取图片列表失败');
      });
  },
  search(keyword: string): Promise<KnowledgeImageDto[]> {
    return http
      .get<{ images: KnowledgeImageDto[]; total: number }>('/knowledge-images/search', { params: { q: keyword } })
      .then((r) => r.data.images)
      .catch((error) => {
        throw toApiError(error, '检索图片失败');
      });
  },
  create(
    folderId: string,
    file: File,
    meta: { name?: string; description?: string; tags?: string[] } = {},
  ): Promise<KnowledgeImageDto> {
    const form = new FormData();
    form.append('folderId', folderId);
    if (meta.name) form.append('name', meta.name);
    if (meta.description) form.append('description', meta.description);
    if (meta.tags?.length) form.append('tags', meta.tags.join(','));
    form.append('file', file, file.name);
    return http
      .post<{ image: KnowledgeImageDto }>('/knowledge-images', form, { timeout: 120000 })
      .then((r) => r.data.image)
      .catch((error) => {
        throw toApiError(error, `上传“${file.name}”失败`);
      });
  },
  update(
    imageId: string,
    patch: { name?: string; description?: string; tags?: string[]; sort_order?: number },
  ): Promise<KnowledgeImageDto> {
    return http
      .patch<{ image: KnowledgeImageDto }>(`/knowledge-images/${encodeURIComponent(imageId)}`, patch)
      .then((r) => r.data.image)
      .catch((error) => {
        throw toApiError(error, '更新图片信息失败');
      });
  },
  remove(imageId: string): Promise<KnowledgeImageMutationResult> {
    return http
      .delete<KnowledgeImageMutationResult>(`/knowledge-images/${encodeURIComponent(imageId)}`)
      .then((r) => r.data)
      .catch((error) => {
        throw toApiError(error, '删除图片失败');
      });
  },
  getDataUrl(imageId: string): Promise<string> {
    return http
      .get<{ dataUrl: string }>(`/knowledge-images/${encodeURIComponent(imageId)}/data`)
      .then((r) => r.data.dataUrl)
      .catch((error) => {
        throw toApiError(error, '读取图片失败');
      });
  },
  getThumbnailUrl(imageId: string): Promise<string> {
    return http
      .get<{ dataUrl: string }>(`/knowledge-images/${encodeURIComponent(imageId)}/thumbnail`)
      .then((r) => r.data.dataUrl)
      .catch((error) => {
        throw toApiError(error, '读取图片缩略图失败');
      });
  },
};
