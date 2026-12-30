import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { Button } from './primitives';

export const LIBREOFFICE_DOWNLOAD_URL = 'https://zh-tw.libreoffice.org/download/';
export const LIBREOFFICE_REQUIRED_MESSAGE = `.doc和.wps识别，需要安装 LibreOffice、WPS Office 或 Microsoft Word 任意一种本地转换组件（LibreOffice 下载：${LIBREOFFICE_DOWNLOAD_URL}），或者手动将文件转换为.docx格式再上传`;

interface DocumentParseNoticeContextValue {
  showDocumentParseNotice: (message?: string) => void;
}

const DocumentParseNoticeContext = createContext<DocumentParseNoticeContextValue | null>(null);

export function isLibreOfficeRequiredMessage(value: unknown) {
  const message = String(value || '');
  return message.includes('需要安装')
    && (message.includes('本地转换组件') || message.includes('LibreOffice') || message.includes('WPS Office') || message.includes('Microsoft Word'))
    && message.includes('.wps');
}

export function DocumentParseNoticeProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);

  const showDocumentParseNotice = useCallback(() => {
    setOpen(true);
  }, []);

  const openDownload = useCallback(() => {
    void window.yibiao?.openExternal(LIBREOFFICE_DOWNLOAD_URL);
  }, []);

  const value = useMemo(() => ({ showDocumentParseNotice }), [showDocumentParseNotice]);

  return (
    <DocumentParseNoticeContext.Provider value={value}>
      {children}
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[140] bg-slate-950/30 backdrop-blur-[4px]" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[141] flex max-h-[min(680px,calc(100vh_-_40px))] w-[min(520px,calc(100vw_-_40px))] -translate-x-1/2 -translate-y-1/2 flex-col gap-[18px] overflow-hidden rounded-lg border border-line bg-surface p-6 shadow-lg focus:outline-none">
            <div className="flex shrink-0 items-start justify-between gap-4">
              <div className="grid gap-1.5">
                <span className="text-xs font-extrabold tracking-[0.08em] text-brand">本地转换组件缺失</span>
                <Dialog.Title className="m-0 text-xl font-extrabold leading-[1.35] text-ink">需要安装本地 Office 转换组件</Dialog.Title>
              </div>
              <Dialog.Close asChild>
                <Button variant="ghost" size="icon" aria-label="关闭提示" className="shrink-0">
                  <X className="h-4 w-4" aria-hidden="true" />
                </Button>
              </Dialog.Close>
            </div>
            <Dialog.Description className="m-0 min-h-0 flex-1 overflow-auto text-sm leading-[1.75] text-ink">
              .doc 和 .wps 识别需要安装 LibreOffice、WPS Office 或 Microsoft Word 任意一种，或者手动将文件转换为 .docx 格式再上传。
            </Dialog.Description>
            <div className="flex shrink-0 flex-wrap justify-end gap-2.5">
              <Button variant="primary" size="lg" onClick={openDownload}>下载 LibreOffice</Button>
              <Dialog.Close asChild>
                <Button variant="secondary" size="lg">我知道了</Button>
              </Dialog.Close>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </DocumentParseNoticeContext.Provider>
  );
}

export function useDocumentParseNotice() {
  const context = useContext(DocumentParseNoticeContext);

  if (!context) {
    throw new Error('useDocumentParseNotice 必须在 DocumentParseNoticeProvider 内使用');
  }

  return context;
}
