export type ChatRole = 'system' | 'user' | 'assistant';
export type ChatImageDetail = 'auto' | 'low' | 'high';

export interface ChatTextContentPart {
  type: 'text';
  text: string;
}

export interface ChatImageUrlContentPart {
  type: 'image_url';
  image_url: {
    url: string;
    detail?: ChatImageDetail;
  };
}

export interface ChatLocalImageContentPart {
  type: 'local_image';
  path: string;
  detail?: ChatImageDetail;
}

/** Web 上传后的临时图片附件引用；服务端解析为项目临时目录里的 local_image。 */
export interface ChatAttachmentContentPart {
  type: 'attachment';
  id: string;
  detail?: ChatImageDetail;
}

export type ChatContentPart =
  | ChatTextContentPart
  | ChatImageUrlContentPart
  | ChatLocalImageContentPart
  | ChatAttachmentContentPart;

export interface ChatMessage {
  role: ChatRole;
  content: string | ChatContentPart[];
}

export interface ChatRequestOptions {
  temperature?: number;
  response_format?: { type: 'json_object' };
  timeout_ms?: number;
  timeout_message?: string;
  logTitle?: string;
  log_title?: string;
}

export interface ChatCompletionRequest extends ChatRequestOptions {
  messages: ChatMessage[];
}

export interface JsonCompletionRequest<TInput = unknown> extends ChatRequestOptions {
  messages: ChatMessage[];
  schemaName?: string;
  input?: TInput;
  max_retries?: number;
  progressLabel?: string;
  failureMessage?: string;
}

export interface AiHttpErrorPayload {
  status: number;
  statusText?: string;
  contentType?: string;
  body: string;
  source?: string;
  createdAt?: string;
}
