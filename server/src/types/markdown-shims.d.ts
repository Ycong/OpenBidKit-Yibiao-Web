// markdown-it / markdown-it-task-lists 最小类型声明（两包未自带类型，仓库亦未装 @types）。
declare module 'markdown-it' {
  export interface MarkdownItOptions {
    html?: boolean;
    linkify?: boolean;
    typographer?: boolean;
    breaks?: boolean;
  }
  export default class MarkdownIt {
    constructor(preset?: 'default' | 'commonmark' | 'zero' | Record<string, unknown>, options?: MarkdownItOptions);
    use(plugin: unknown, ...params: unknown[]): this;
    render(src: string, env?: unknown): string;
  }
}

declare module 'markdown-it-task-lists' {
  const plugin: unknown;
  export default plugin;
}
