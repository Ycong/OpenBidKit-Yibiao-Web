// 下载类接口的公共处理：解析 Content-Disposition 文件名，并在后端返回
// {success:false,message}（responseType=blob 时被包成 Blob）时还原可读错误信息。
export async function downloadXlsx(
  responsePromise: Promise<{ data: Blob; headers: Record<string, unknown> }>,
  fallbackName: string,
): Promise<{ blob: Blob; fileName: string }> {
  let response: { data: Blob; headers: Record<string, unknown> };
  try {
    response = await responsePromise;
  } catch (error) {
    const data = (error as { response?: { data?: unknown } })?.response?.data;
    if (data && typeof (data as Blob).text === 'function') {
      try {
        const payload = JSON.parse(await (data as Blob).text()) as { message?: unknown };
        if (typeof payload?.message === 'string' && payload.message) {
          throw new Error(payload.message);
        }
      } catch (parseError) {
        if (parseError instanceof Error && parseError.name !== 'SyntaxError') throw parseError;
      }
    }
    throw error;
  }
  const disposition = String(response.headers['content-disposition'] || '');
  const match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  let fileName = fallbackName;
  if (match) {
    try {
      fileName = decodeURIComponent(match[1]);
    } catch {
      /* 使用默认文件名 */
    }
  }
  return { blob: response.data, fileName };
}
