import { http } from './http';

export interface SystemFontsResult {
  families: string[];
  fonts: Array<{ family: string; style?: string; file?: string }>;
}

/** 读取容器真实可用字体（fc-list），供导出模板字体下拉选择。 */
export async function fetchSystemFonts(): Promise<string[]> {
  const { data } = await http.get<SystemFontsResult>('/system/fonts', { timeout: 15000 });
  return Array.isArray(data.families) ? data.families : [];
}
