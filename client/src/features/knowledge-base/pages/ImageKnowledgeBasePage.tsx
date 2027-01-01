import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { ArrowLeft, Folder, Plus, Search, Upload } from 'lucide-react';
import { useToast } from '../../../shared/ui';
import { useConfirm } from '../../../shared/ui/useConfirm';
import { Button, Input, PageHeader, TextInputDialog } from '../../../shared/ui/primitives';
import { pageShell, panelCard, textAction, textActionDanger, toolbarBar } from '../../../shared/ui/patterns';
import type { KnowledgeFolder, KnowledgeImage } from '../types';

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const IMAGE_ACCEPT = 'image/png,image/jpeg,image/gif,image/webp,image/bmp,image/svg+xml';

function formatSize(bytes: number): string {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

interface ImageKnowledgeBasePageProps {
  onBack?: () => void;
}

function ImageKnowledgeBasePage({ onBack }: ImageKnowledgeBasePageProps) {
  const { showToast } = useToast();
  const { confirm, dialog: confirmDialog } = useConfirm();
  const [folders, setFolders] = useState<KnowledgeFolder[]>([]);
  const [activeFolderId, setActiveFolderId] = useState('');
  const [images, setImages] = useState<KnowledgeImage[]>([]);
  const [thumbnails, setThumbnails] = useState<Record<string, string>>({});
  const [listLoading, setListLoading] = useState(true);
  const [imagesLoading, setImagesLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [showCreateFolder, setShowCreateFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [renameFolderTarget, setRenameFolderTarget] = useState<{ id: string; name: string } | null>(null);
  const [renameImageTarget, setRenameImageTarget] = useState<KnowledgeImage | null>(null);
  const [searchKeyword, setSearchKeyword] = useState('');
  const [searchResults, setSearchResults] = useState<KnowledgeImage[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchVersion, setSearchVersion] = useState(0);
  const [previewImage, setPreviewImage] = useState<KnowledgeImage | null>(null);
  const [previewUrl, setPreviewUrl] = useState('');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [editImage, setEditImage] = useState<KnowledgeImage | null>(null);
  const [editName, setEditName] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editTags, setEditTags] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const activeFolder = useMemo(
    () => folders.find((folder) => folder.id === activeFolderId) || null,
    [folders, activeFolderId],
  );
  const folderNameById = useMemo(() => new Map(folders.map((folder) => [folder.id, folder.name])), [folders]);
  const normalizedKeyword = searchKeyword.trim();
  const displayImages = useMemo(
    () => (normalizedKeyword ? searchResults || [] : images),
    [normalizedKeyword, searchResults, images],
  );

  const loadFolders = useCallback(async () => {
    try {
      setListLoading(true);
      const data = await window.yibiao?.knowledgeImage.listFolders();
      const nextFolders = data || [];
      setFolders(nextFolders);
      setActiveFolderId((currentId) => (
        nextFolders.some((folder) => folder.id === currentId) ? currentId : nextFolders[0]?.id || ''
      ));
    } catch (error) {
      showToast(error instanceof Error ? error.message : '读取图片文件夹失败', 'error');
    } finally {
      setListLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadFolders();
  }, [loadFolders]);

  const loadImages = useCallback(async (folderId: string) => {
    if (!folderId) {
      setImages([]);
      return;
    }
    try {
      setImagesLoading(true);
      const data = await window.yibiao?.knowledgeImage.list(folderId);
      setImages(data || []);
    } catch (error) {
      showToast(error instanceof Error ? error.message : '读取图片列表失败', 'error');
      setImages([]);
    } finally {
      setImagesLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    setThumbnails({});
    void loadImages(activeFolderId);
  }, [activeFolderId, loadImages]);

  // 跨图片文件夹检索：服务端按名称/描述/文件名/标签匹配，250ms 防抖。
  useEffect(() => {
    if (!normalizedKeyword) {
      setSearchResults(null);
      setSearching(false);
      return undefined;
    }
    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const matched = await window.yibiao?.knowledgeImage.search(normalizedKeyword);
          if (cancelled) return;
          setSearchResults(matched || []);
        } catch (error) {
          if (!cancelled) {
            setSearchResults([]);
            showToast(error instanceof Error ? error.message : '检索图片失败', 'error');
          }
        } finally {
          if (!cancelled) setSearching(false);
        }
      })();
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [normalizedKeyword, searchVersion, showToast]);

  // 网格缩略图按需加载：优先服务端 400px JPEG 缩略图，缺失时服务端回退原图。
  useEffect(() => {
    const missing = displayImages.filter((image) => !thumbnails[image.id]);
    if (!missing.length) return undefined;
    let cancelled = false;
    void (async () => {
      for (const image of missing) {
        try {
          const dataUrl = await window.yibiao?.knowledgeImage.getThumbnailUrl(image.id);
          if (cancelled) return;
          if (dataUrl) setThumbnails((prev) => ({ ...prev, [image.id]: dataUrl }));
        } catch {
          // 单张缩略图加载失败不阻断整页，占位样式兜底
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [displayImages, thumbnails]);

  // 预览大图：复用已加载的缩略图作为占位，再拉取原图。
  useEffect(() => {
    if (!previewImage) return undefined;
    let cancelled = false;
    setPreviewLoading(true);
    setPreviewUrl(thumbnails[previewImage.id] || '');
    void (async () => {
      try {
        const dataUrl = await window.yibiao?.knowledgeImage.getDataUrl(previewImage.id);
        if (cancelled || !dataUrl) return;
        setPreviewUrl(dataUrl);
        setThumbnails((prev) => ({ ...prev, [previewImage.id]: dataUrl }));
      } catch (error) {
        if (!cancelled) showToast(error instanceof Error ? error.message : '图片加载失败', 'error');
      } finally {
        if (!cancelled) setPreviewLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewImage?.id, showToast]);

  const createFolder = async () => {
    const name = newFolderName.trim();
    if (!name) {
      showToast('请输入文件夹名称', 'error');
      return;
    }
    try {
      setCreatingFolder(true);
      const folder = await window.yibiao?.knowledgeImage.createFolder(name);
      if (!folder) return;
      setFolders((prev) => [...prev, folder]);
      setActiveFolderId(folder.id);
      setNewFolderName('');
      setShowCreateFolder(false);
      showToast('文件夹已创建', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '创建文件夹失败', 'error');
    } finally {
      setCreatingFolder(false);
    }
  };

  const openRenameFolderDialog = (folderId: string, folderName: string) => {
    setRenameFolderTarget({ id: folderId, name: folderName });
  };

  const confirmRenameFolder = async (name: string) => {
    const target = renameFolderTarget;
    if (!target) return;
    const folder = await window.yibiao?.knowledgeImage.renameFolder(target.id, name);
    if (!folder) throw new Error('重命名文件夹失败');
    setFolders((prev) => prev.map((item) => (item.id === folder.id ? folder : item)));
    showToast('文件夹已重命名', 'success');
  };

  const deleteFolder = async () => {
    if (!activeFolder) return;
    const folder = activeFolder;
    if (!(await confirm({
      title: '删除图片文件夹',
      description: `确定删除文件夹“${folder.name}”吗？其中 ${images.length} 张图片也会一起删除，删除后不可恢复。`,
      confirmText: '删除',
      danger: true,
    }))) return;
    try {
      const result = await window.yibiao?.knowledgeImage.deleteFolder(folder.id);
      const nextFolders = folders.filter((item) => item.id !== folder.id);
      setFolders(nextFolders);
      if (activeFolderId === folder.id) setActiveFolderId(nextFolders[0]?.id || '');
      setImages([]);
      setSearchVersion((version) => version + 1);
      showToast(result?.message || '文件夹已删除', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : '删除图片文件夹失败', 'error');
    }
  };

  const replaceImage = (updated: KnowledgeImage) => {
    setImages((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
    setSearchResults((prev) => (prev ? prev.map((item) => (item.id === updated.id ? updated : item)) : prev));
    setPreviewImage((prev) => (prev?.id === updated.id ? updated : prev));
    setEditImage((prev) => (prev?.id === updated.id ? updated : prev));
  };

  const openRenameImageDialog = (image: KnowledgeImage) => {
    setRenameImageTarget(image);
  };

  const confirmRenameImage = async (name: string) => {
    const image = renameImageTarget;
    if (!image) return;
    const updated = await window.yibiao?.knowledgeImage.update(image.id, { name });
    if (!updated) throw new Error('重命名图片失败');
    replaceImage(updated);
    showToast('图片已重命名', 'success');
    if (normalizedKeyword) setSearchVersion((version) => version + 1);
  };

  const openEdit = (image: KnowledgeImage) => {
    setEditName(image.name);
    setEditDescription(image.description || '');
    setEditTags((image.tags || []).join('，'));
    setEditImage(image);
  };

  const closeEdit = () => {
    if (savingEdit) return;
    setEditImage(null);
  };

  const saveEdit = async () => {
    if (!editImage || savingEdit) return;
    const name = editName.trim();
    if (!name) {
      showToast('请输入图片名称', 'error');
      return;
    }
    try {
      setSavingEdit(true);
      const tags = editTags.split(/[,，\n]/).map((tag) => tag.trim()).filter(Boolean);
      const updated = await window.yibiao?.knowledgeImage.update(editImage.id, {
        name,
        description: editDescription,
        tags,
      });
      if (!updated) return;
      replaceImage(updated);
      setEditImage(null);
      showToast('图片信息已保存', 'success');
      if (normalizedKeyword) setSearchVersion((version) => version + 1);
    } catch (error) {
      showToast(error instanceof Error ? error.message : '保存图片信息失败', 'error');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleFileSelect = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    if (!files.length || !activeFolder) return;
    const oversized = files.find((file) => file.size > MAX_IMAGE_BYTES);
    if (oversized) {
      showToast(`“${oversized.name}”超过 20MB 限制`, 'error');
      return;
    }
    try {
      setUploading(true);
      let successCount = 0;
      let lastError = '';
      for (const file of files) {
        try {
          await window.yibiao?.knowledgeImage.create(activeFolder.id, file);
          successCount += 1;
        } catch (error) {
          lastError = error instanceof Error ? error.message : `上传“${file.name}”失败`;
        }
      }
      await loadImages(activeFolder.id);
      if (normalizedKeyword) setSearchVersion((version) => version + 1);
      if (successCount) showToast(`已上传 ${successCount} 张图片`, 'success');
      if (lastError) showToast(lastError, 'error');
    } finally {
      setUploading(false);
    }
  };

  const deleteImage = async (image: KnowledgeImage) => {
    if (!(await confirm({
      title: '删除图片',
      description: `确定删除图片“${image.name}”吗？删除后不可恢复。`,
      confirmText: '删除',
      danger: true,
    }))) return;
    try {
      const result = await window.yibiao?.knowledgeImage.remove(image.id);
      setImages((prev) => prev.filter((item) => item.id !== image.id));
      setSearchResults((prev) => (prev ? prev.filter((item) => item.id !== image.id) : prev));
      setPreviewImage((prev) => (prev?.id === image.id ? null : prev));
      setThumbnails((prev) => {
        const next = { ...prev };
        delete next[image.id];
        return next;
      });
      showToast(result?.message || '图片已删除', 'success');
      if (normalizedKeyword) setSearchVersion((version) => version + 1);
    } catch (error) {
      showToast(error instanceof Error ? error.message : '删除图片失败', 'error');
    }
  };

  const openPreview = (image: KnowledgeImage) => {
    setPreviewUrl(thumbnails[image.id] || '');
    setPreviewImage(image);
  };

  const closePreview = () => {
    setPreviewImage(null);
    setPreviewUrl('');
    setPreviewLoading(false);
  };

  const renderImageGrid = (items: KnowledgeImage[], showFolderBadge: boolean) => (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {items.map((image) => (
        <article key={image.id} className={`${panelCard} flex flex-col overflow-hidden`}>
          <button
            type="button"
            className="flex h-36 w-full items-center justify-center overflow-hidden border-b border-line bg-surface-subtle transition-colors hover:bg-brand-subtle"
            onClick={() => openPreview(image)}
            title="点击预览大图"
          >
            {thumbnails[image.id]
              ? <img className="h-full w-full object-contain" src={thumbnails[image.id]} alt={image.name} loading="lazy" />
              : <span className="text-xs text-ink-muted" aria-hidden="true">加载中</span>}
          </button>
          <div className="flex flex-1 flex-col gap-1 p-3.5">
            <strong className="truncate text-sm font-semibold text-ink" title={image.name}>{image.name}</strong>
            <small className="text-xs tabular-nums text-ink-muted">{image.mime_type} · {formatSize(image.size)}</small>
            {image.tags?.length ? <small className="truncate text-xs text-ink-secondary" title={image.tags.join('、')}>{image.tags.join(' · ')}</small> : null}
            {showFolderBadge && <small className="text-xs text-brand">{folderNameById.get(image.folder_id) || '未知文件夹'}</small>}
          </div>
          <div className="flex items-center gap-3 border-t border-line px-3.5 py-2">
            <button type="button" className={textAction} onClick={() => openPreview(image)}>预览</button>
            <button type="button" className={textAction} onClick={() => openRenameImageDialog(image)}>重命名</button>
            <button type="button" className={textAction} onClick={() => openEdit(image)}>编辑</button>
            <button type="button" className={textActionDanger} onClick={() => void deleteImage(image)}>删除</button>
          </div>
        </article>
      ))}
    </div>
  );

  return (
    <div className={pageShell}>
      <PageHeader
        title="图片知识库"
        subtitle={`${folders.length} 个文件夹 / ${images.length} 张图片 · 当前：${activeFolder?.name || '未选择文件夹'}`}
        actions={(
          <>
            {onBack && <Button variant="ghost" onClick={onBack}><ArrowLeft className="h-4 w-4" />返回知识库</Button>}
            <Button variant="outline" onClick={() => setShowCreateFolder((value) => !value)} disabled={listLoading}>
              <Plus className="h-4 w-4" />
              新建文件夹
            </Button>
            <Button variant="outline" onClick={() => void deleteFolder()} disabled={listLoading || !activeFolder}>删除文件夹</Button>
            <Button loading={uploading} disabled={!activeFolder} onClick={() => fileInputRef.current?.click()}>
              <Upload className="h-4 w-4" />
              上传图片
            </Button>
            <input ref={fileInputRef} type="file" accept={IMAGE_ACCEPT} multiple hidden onChange={(event) => { void handleFileSelect(event); }} />
          </>
        )}
      />

      {showCreateFolder && (
        <form className={`${toolbarBar} gap-2`} onSubmit={(event) => { event.preventDefault(); void createFolder(); }}>
          <Input autoFocus className="max-w-xs" value={newFolderName} onChange={(event) => setNewFolderName(event.target.value)} placeholder="输入文件夹名称" />
          <Button type="submit" loading={creatingFolder}>创建</Button>
          <Button variant="outline" onClick={() => { setNewFolderName(''); setShowCreateFolder(false); }}>取消</Button>
        </form>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[260px_minmax(0,1fr)]">
        <aside className={`${panelCard} flex flex-col`}>
          <div className="flex items-center justify-between border-b border-line px-4 py-3">
            <strong className="text-sm font-semibold text-ink">文件夹</strong>
            <span className="text-xs tabular-nums text-ink-muted">{folders.length} 个</span>
          </div>
          {listLoading ? (
            <div className="px-4 py-8 text-center text-[13px] text-ink-muted">正在读取图片库...</div>
          ) : folders.length ? (
            <div className="flex flex-col gap-1 p-2">
              {folders.map((folder) => {
                const active = folder.id === activeFolder?.id;
                return (
                  <article key={folder.id} className={`rounded-md border px-2 py-2 ${active ? 'border-brand/30 bg-brand-subtle' : 'border-transparent hover:bg-surface-subtle'}`}>
                    <button type="button" className="flex w-full items-center gap-2 text-left" onClick={() => setActiveFolderId(folder.id)}>
                      <Folder className="h-4 w-4 shrink-0 text-brand" aria-hidden="true" />
                      <span className="min-w-0 flex-1">
                        <strong className={`block truncate text-[13px] ${active ? 'text-brand' : 'text-ink'}`}>{folder.name}</strong>
                        <small className="block text-xs text-ink-muted">图片文件夹</small>
                      </span>
                    </button>
                    <div className="mt-1 pl-6">
                      <button type="button" className={textAction} onClick={() => openRenameFolderDialog(folder.id, folder.name)}>重命名</button>
                    </div>
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="px-4 py-8 text-center text-[13px] text-ink-secondary">
              <strong className="block text-sm text-ink">还没有文件夹</strong>
              <span className="mt-1 block">点击「新建文件夹」，再上传图片素材。</span>
            </div>
          )}
        </aside>

        <main className={panelCard}>
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
            <strong className="text-sm font-semibold text-ink">{normalizedKeyword ? '搜索结果' : activeFolder?.name || '未选择文件夹'}</strong>
            <Input
              type="search"
              className="max-w-xs"
              value={searchKeyword}
              onChange={(event) => setSearchKeyword(event.target.value)}
              placeholder="搜索图片名称 / 描述 / 标签"
              aria-label="搜索图片"
            />
            <span className="text-xs tabular-nums text-ink-muted">{normalizedKeyword ? `${displayImages.length} 个匹配` : `${images.length} 张图片`}</span>
          </div>
          <div className="p-4">
            {normalizedKeyword ? (
              searching && !searchResults ? (
                <div className="py-12 text-center text-[13px] text-ink-muted">正在检索图片...</div>
              ) : displayImages.length ? (
                renderImageGrid(displayImages, true)
              ) : (
                <div className="py-12 text-center text-[13px] text-ink-secondary">
                  <strong className="block text-sm text-ink">未找到匹配的图片</strong>
                  <span className="mt-1 block">换个关键词试试，支持按名称、描述、文件名和标签检索全部文件夹。</span>
                </div>
              )
            ) : imagesLoading ? (
              <div className="py-12 text-center text-[13px] text-ink-muted">正在读取图片...</div>
            ) : images.length ? (
              renderImageGrid(images, false)
            ) : (
              <div className="py-12 text-center text-[13px] text-ink-secondary">
                <strong className="block text-sm text-ink">{activeFolder ? '还没有图片' : '未选择文件夹'}</strong>
                <span className="mt-1 block">
                  {activeFolder ? '点击「上传图片」，支持 PNG/JPEG/GIF/WebP/BMP/SVG，单张最大 20MB。' : '请在左侧选择或新建一个文件夹。'}
                </span>
                {activeFolder && (
                  <Button className="mt-3" loading={uploading} onClick={() => fileInputRef.current?.click()}>上传图片</Button>
                )}
              </div>
            )}
          </div>
        </main>
      </div>

      <Dialog.Root open={Boolean(previewImage)} onOpenChange={(open) => !open && closePreview()}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[1px]" />
          {previewImage && (
            <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex max-h-[90vh] w-[calc(100vw-32px)] max-w-3xl -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border border-line bg-surface-elevated shadow-lg focus:outline-none">
              <div className="flex items-start justify-between gap-4 border-b border-line px-5 py-4">
                <div className="min-w-0">
                  <Dialog.Title className="text-sm font-semibold text-ink">{previewImage.name}</Dialog.Title>
                  <Dialog.Description className="mt-1 text-xs tabular-nums text-ink-secondary">
                    {previewImage.mime_type} · {formatSize(previewImage.size)} · {folderNameById.get(previewImage.folder_id) || '未知文件夹'}
                  </Dialog.Description>
                </div>
                <Button variant="outline" size="sm" onClick={closePreview}>关闭</Button>
              </div>
              <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-4">
                {previewUrl ? (
                  <img className="max-h-[70vh] max-w-full object-contain" src={previewUrl} alt={previewImage.name} />
                ) : (
                  <span className="text-[13px] text-ink-muted">{previewLoading ? '正在加载图片...' : '图片加载失败'}</span>
                )}
              </div>
            </Dialog.Content>
          )}
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root open={Boolean(editImage)} onOpenChange={(open) => !open && closeEdit()}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[1px]" />
          {editImage && (
            <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex max-h-[90vh] w-[calc(100vw-32px)] max-w-lg -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl border border-line bg-surface-elevated shadow-lg focus:outline-none">
              <div className="flex items-start justify-between gap-4 border-b border-line px-5 py-4">
                <div className="min-w-0">
                  <Dialog.Title className="text-sm font-semibold text-ink">编辑图片信息</Dialog.Title>
                  <Dialog.Description className="mt-1 text-xs text-ink-secondary">修改名称、描述与标签，便于跨文件夹检索。</Dialog.Description>
                </div>
                <Button variant="outline" size="sm" onClick={closeEdit} disabled={savingEdit}>关闭</Button>
              </div>
              <div className="flex flex-col gap-4 overflow-y-auto px-5 py-4">
                <label className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium text-ink-secondary">名称</span>
                  <Input value={editName} onChange={(event) => setEditName(event.target.value)} placeholder="图片名称" />
                </label>
                <label className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium text-ink-secondary">描述</span>
                  <textarea className="min-h-[84px] rounded-md border border-line-strong bg-control px-3 py-2 text-[13px] text-ink focus-visible:outline-none focus-visible:border-brand focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]" value={editDescription} onChange={(event) => setEditDescription(event.target.value)} placeholder="图片来源、用途或画面说明" />
                </label>
                <label className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium text-ink-secondary">标签（逗号分隔）</span>
                  <Input value={editTags} onChange={(event) => setEditTags(event.target.value)} placeholder="例如：现场照片，建筑，夜景" />
                </label>
              </div>
              <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">
                <Button variant="outline" onClick={closeEdit} disabled={savingEdit}>取消</Button>
                <Button loading={savingEdit} onClick={() => void saveEdit()}>保存</Button>
              </div>
            </Dialog.Content>
          )}
        </Dialog.Portal>
      </Dialog.Root>
      {confirmDialog}
      <TextInputDialog
        open={Boolean(renameFolderTarget)}
        onOpenChange={(open) => { if (!open) setRenameFolderTarget(null); }}
        title="重命名文件夹"
        description="输入新的文件夹名称，保存后立即生效。"
        label="文件夹名称"
        initialValue={renameFolderTarget?.name || ''}
        confirmText="保存"
        onConfirm={confirmRenameFolder}
      />
      <TextInputDialog
        open={Boolean(renameImageTarget)}
        onOpenChange={(open) => { if (!open) setRenameImageTarget(null); }}
        title="重命名图片"
        description="输入新的图片名称，保存后立即生效。"
        label="图片名称"
        initialValue={renameImageTarget?.name || ''}
        confirmText="保存"
        onConfirm={confirmRenameImage}
      />
    </div>
  );
}

export default ImageKnowledgeBasePage;
