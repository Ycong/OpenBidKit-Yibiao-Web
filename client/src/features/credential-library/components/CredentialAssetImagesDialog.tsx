// 证书 / 业绩 / 其他资料（AssetItem）的分类图片管理弹窗：上传、重命名、删除。
import * as Dialog from '@radix-ui/react-dialog';
import { useState } from 'react';
import { useToast } from '../../../shared/ui';
import {
  addAssetRecordImages,
  deleteAssetRecordImage,
  updateAssetRecordImage,
} from '../api/credentialLibrary';
import type { CredentialImage, CredentialImageFieldDef, CredentialSnapshot } from '../types';
import CredentialImageField from './CredentialImageField';

export interface CredentialAssetImageTarget {
  library: 'company' | 'project' | 'other';
  itemId: string;
  title: string;
  fields: CredentialImageFieldDef[];
}

interface CredentialAssetImagesDialogProps {
  target: CredentialAssetImageTarget | null;
  images: CredentialImage[];
  onClose: () => void;
  onSnapshot: (snapshot: CredentialSnapshot) => void;
}

function CredentialAssetImagesDialog({ target, images, onClose, onSnapshot }: CredentialAssetImagesDialogProps) {
  const { showToast } = useToast();
  const [busyKey, setBusyKey] = useState('');

  const run = async (key: string, action: () => Promise<CredentialSnapshot>, fallback: string) => {
    if (busyKey) return;
    setBusyKey(key);
    try {
      const snapshot = await action();
      onSnapshot(snapshot);
    } catch (error) {
      showToast(error instanceof Error ? error.message : fallback, 'error');
      throw error;
    } finally {
      setBusyKey('');
    }
  };

  return (
    <Dialog.Root open={Boolean(target)} onOpenChange={(next) => { if (!next && !busyKey) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-[1px]" />
        <Dialog.Content className="credential-dialog is-wide" aria-describedby={undefined}>
          <header className="credential-dialog-head">
            <div>
              <Dialog.Title>管理图片{target ? ` · ${target.title}` : ''}</Dialog.Title>
              <Dialog.Description>图片会按栏目保存；工作区始终保留原图。</Dialog.Description>
            </div>
            <Dialog.Close className="detail-help-close" type="button" aria-label="关闭" disabled={Boolean(busyKey)}>×</Dialog.Close>
          </header>
          <div className="credential-dialog-body credential-panel-stack">
            {target?.fields.map((field) => {
              const fieldImages = images
                .filter((image) => image.ownerId === target.itemId && image.fieldKey === field.fieldKey)
                .sort((a, b) => a.sortOrder - b.sortOrder);
              return (
                <CredentialImageField
                  key={field.fieldKey}
                  title={field.title}
                  fieldKey={field.fieldKey}
                  images={fieldImages}
                  disabled={Boolean(busyKey)}
                  onUpload={async (fieldKey, files) => {
                    if (!target) return;
                    await run(`upload:${fieldKey}`, () => addAssetRecordImages(target.library, target.itemId, fieldKey, files), '上传图片失败');
                  }}
                  onDelete={async (image) => {
                    if (!target) return;
                    try {
                      await run(`delete:${image.imageId}`, () => deleteAssetRecordImage(target.library, target.itemId, image.fileId), '删除图片失败');
                      showToast('已删除图片', 'success');
                    } catch {
                      // run 已提示
                    }
                  }}
                  onRename={async (image, customName) => {
                    if (!target) return;
                    try {
                      await run(
                        `rename:${image.imageId}`,
                        () => updateAssetRecordImage(target.library, target.itemId, image.fileId, { customName }),
                        '重命名失败',
                      );
                    } catch {
                      // run 已提示
                    }
                  }}
                />
              );
            })}
          </div>
          <footer className="credential-dialog-actions">
            <button type="button" className="secondary-action" onClick={onClose} disabled={Boolean(busyKey)}>关闭</button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export default CredentialAssetImagesDialog;
