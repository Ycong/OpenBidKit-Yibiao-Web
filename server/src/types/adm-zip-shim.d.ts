// adm-zip 最小类型声明（包未自带类型，仓库亦未装 @types/adm-zip）。
declare module 'adm-zip' {
  export interface AdmZipEntry {
    entryName: string;
    getData(): Buffer;
  }
  export default class AdmZip {
    constructor(fileName?: string | Buffer, options?: Record<string, unknown>);
    getEntry(entryName: string): AdmZipEntry | null;
    getEntries(): AdmZipEntry[];
    addFile(entryName: string, content: Buffer): void;
    toBuffer(): Buffer;
  }
}
