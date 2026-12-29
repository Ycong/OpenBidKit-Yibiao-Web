// 暗标 AI 复核/修复的 inspect-image 工具：从 Word 中读取图片，交给当前文本模型查看画面。
// 对应桌面 blindCheckAgent.cjs 的 createImageTool + createBlindCheckImageInspector。
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { PiTypeBuilder } from '../agent/pi/piJsonValidationTool';
import type { BlindCheckDumpImage } from './types';

interface ZipEntry {
  entryName: string;
  isDirectory: boolean;
  getData(): Buffer;
}
interface AdmZipInstance {
  getEntry(name: string): ZipEntry | null;
}
type AdmZipConstructor = new (input?: Buffer | string) => AdmZipInstance;
const require = createRequire(import.meta.url);
const AdmZip = require('adm-zip') as AdmZipConstructor;

const VIEWABLE_IMAGES = new Set(['.png', '.jpg', '.jpeg']);
const IMAGE_DIR = '图片';

export interface BlindCheckImageChatRequest {
  messages: unknown[];
  logTitle?: string;
  signal?: AbortSignal;
}

export interface InspectBlindCheckImageInput {
  workspaceDir: string;
  docxPath: string;
  image: BlindCheckDumpImage;
  question?: string;
  chat: (request: BlindCheckImageChatRequest) => Promise<string>;
  signal?: AbortSignal;
}

/** 读取图片画面并返回模型对文字/彩色/徽标/印章/身份信息的描述。 */
export async function inspectBlindCheckImage(input: InspectBlindCheckImageInput): Promise<string> {
  const image = input.image;
  if (!image?.id) throw new Error('缺少图片编号');
  if (!image.part) throw new Error(`${image.id} 是文本框或图形，不是图片文件，其中的文字已在标书正文里`);
  const ext = path.extname(image.part).toLowerCase();
  if (!VIEWABLE_IMAGES.has(ext)) {
    throw new Error(`${image.id} 是 ${ext.slice(1).toUpperCase() || '未知'} 格式，无法查看画面，请判为需要人工查看`);
  }
  const data = new AdmZip(await fs.readFile(input.docxPath)).getEntry(image.part)?.getData();
  if (!data) throw new Error(`${image.id} 的图片文件读取失败`);
  const filePath = path.join(input.workspaceDir, IMAGE_DIR, `${String(image.id).replace(/[^a-zA-Z0-9_-]/g, '_')}${ext}`);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, data);
  const question = String(input.question || '').trim();
  const answer = await input.chat({
    messages: [
      { role: 'system', content: '你是投标文件暗标审查助手，只如实描述图片里能看到的内容，不推测。' },
      {
        role: 'user',
        content: [
          { type: 'text', text: `请完整抄录图片中的全部文字（标题、图例、表头、单元格等），并说明图片是否有彩色、是否有徽标、印章、人名、单位名称、工程名称、网址、电话等可识别身份的信息。${question ? `另外请重点确认：${question}` : ''}` },
          { type: 'local_image', path: filePath },
        ],
      },
    ],
    logTitle: '暗标图片复核',
    signal: input.signal,
  });
  return `${image.id}（${image.part}）：\n${String(answer || '').trim()}`;
}

/** 生成 Pi 动态工具定义；getImages/getDocxPath 允许修复阶段随 apply-edits 更新后再次读取。 */
export function createInspectImageTool(params: {
  Type: PiTypeBuilder;
  workspaceDir: string;
  docxPath: string | (() => string);
  images: BlindCheckDumpImage[] | (() => BlindCheckDumpImage[]);
  chat: (request: BlindCheckImageChatRequest) => Promise<string>;
}): { name: string; [key: string]: unknown } {
  const { Type, workspaceDir, chat } = params;
  const getDocxPath = typeof params.docxPath === 'function' ? params.docxPath : () => params.docxPath as string;
  const getImages = typeof params.images === 'function' ? params.images : () => params.images as BlindCheckDumpImage[];
  return {
    name: 'inspect-image',
    label: '查看图片',
    description: '查看标书里一张图片的画面：抄录图中文字，说明是否彩色、有无徽标、印章、人名、单位名称、工程名称、网址电话等。参数 image 为图片编号（img3），question 可选，写需要重点确认的内容。',
    executionMode: 'sequential',
    parameters: Type.Object({
      image: Type.String({ minLength: 1, description: '图片编号，如 img3' }),
      question: Type.Optional(Type.String({ description: '需要重点确认的内容' })),
    }, { additionalProperties: false }),
    async execute(_toolCallId: string, rawParams: unknown, toolSignal?: AbortSignal) {
      const input = (rawParams && typeof rawParams === 'object' ? rawParams : {}) as { image?: unknown; question?: unknown };
      const imageId = String(input.image || '');
      const image = getImages().find((item) => item.id === imageId);
      if (!image) throw new Error(`找不到图片 ${imageId}，请按图片清单里的编号查看`);
      const answer = await inspectBlindCheckImage({
        workspaceDir,
        docxPath: getDocxPath(),
        image,
        question: typeof input.question === 'string' ? input.question : undefined,
        chat,
        signal: toolSignal,
      });
      return {
        content: [{ type: 'text', text: answer }],
        details: { image: image.id, part: image.part, answer },
      };
    },
  };
}
