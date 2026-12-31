import crypto from 'node:crypto';

export interface DuplicateSourceFileIdentity {
  fileId: string;
  contentHash: string;
}

/**
 * 查重选文件时，源文件按内容哈希共享落盘路径；但记录主键必须按“每次选择”唯一。
 * 否则同一项目选择两份内容相同的标书、或不同项目选择相同标书，都会触发 fileId 唯一约束。
 */
export function createDuplicateSourceFileIdentity(
  buffer: Buffer,
  fileName: string,
  nonce: string = crypto.randomUUID(),
): DuplicateSourceFileIdentity {
  const contentHash = crypto.createHash('sha1').update(buffer).digest('hex');
  const fileId = crypto.createHash('sha1').update(`${contentHash}\0${fileName}\0${nonce}`).digest('hex');
  return { fileId, contentHash };
}
