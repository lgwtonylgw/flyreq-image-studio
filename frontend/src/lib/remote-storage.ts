import { LOCAL_STORAGE_KEYS } from './storage-contract';

export type RemoteStorageConfig = {
  webdav: { url: string; username: string; password: string };
  s3: { endpoint: string; region: string; bucket: string; accessKeyId: string; secretAccessKey: string; publicBaseUrl: string; forcePathStyle: boolean };
};

/** 读取用户已经保存的远端存储配置，无输入，返回完整配置并兼容首次使用。 */
export function loadRemoteStorage(): RemoteStorageConfig {
  const empty: RemoteStorageConfig = {
    webdav: { url: '', username: '', password: '' },
    s3: { endpoint: '', region: 'us-east-1', bucket: '', accessKeyId: '', secretAccessKey: '', publicBaseUrl: '', forcePathStyle: true },
  };
  if (typeof window === 'undefined') return empty;
  try {
    const parsed = JSON.parse(localStorage.getItem(LOCAL_STORAGE_KEYS.remoteStorage) || '{}');
    return { webdav: { ...empty.webdav, ...parsed.webdav }, s3: { ...empty.s3, ...parsed.s3 } };
  } catch { return empty; }
}

/** 保存远端配置，输入用户确认的配置，返回本地持久化结果，失败时抛出错误。 */
export function saveRemoteStorage(config: RemoteStorageConfig): void {
  localStorage.setItem(LOCAL_STORAGE_KEYS.remoteStorage, JSON.stringify(config));
}

/** 把 Unicode 配置编码到请求头，输入配置对象，返回不含换行的 Base64URL 文本。 */
function encodeOptions(options: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(options));
  return btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

/** 中转单次存储请求，输入远端配置与文件，返回原始响应，由调用方处理冲突状态。 */
export async function requestStorage(options: Record<string, unknown>, body?: Blob, signal?: AbortSignal): Promise<Response> {
  return fetch('/api/flyreq/storage', {
    method: 'POST',
    headers: { 'x-flyreq-storage': encodeOptions(options), 'Content-Type': body?.type || 'application/octet-stream' },
    body, signal,
  });
}

/** 构建 WebDAV 文件地址，输入配置目录和文件名，返回标准 URL。 */
export function webdavFileUrl(config: RemoteStorageConfig['webdav'], filename: string): string {
  const url = new URL(config.url);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('Invalid WebDAV directory URL');
  url.pathname = url.pathname.replace(/\/$/, '') + '/' + encodeURIComponent(filename);
  return url.href;
}

/** 上传媒体至用户保存的对象存储，输入 Blob 与可选取消信号，返回模型可访问的公开链接。 */
export async function uploadPublicMedia(blob: Blob, signal?: AbortSignal): Promise<string> {
  const config = loadRemoteStorage().s3;
  if (!config.endpoint || !config.bucket || !config.accessKeyId || !config.secretAccessKey || !config.publicBaseUrl) throw new Error('Configure and save S3 storage first');
  const extensions: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'video/mp4': 'mp4', 'audio/mpeg': 'mp3', 'audio/wav': 'wav' };
  const key = `references/${crypto.randomUUID()}.${extensions[blob.type] || 'bin'}`;
  const endpoint = new URL(config.endpoint);
  if (endpoint.search || endpoint.hash) throw new Error('Invalid S3 endpoint');
  if (config.forcePathStyle) endpoint.pathname = endpoint.pathname.replace(/\/$/, '') + '/' + encodeURIComponent(config.bucket) + '/' + key;
  else {
    endpoint.hostname = config.bucket + '.' + endpoint.hostname;
    endpoint.pathname = endpoint.pathname.replace(/\/$/, '') + '/' + key;
  }
  const publicUrl = new URL(config.publicBaseUrl);
  if (!['http:', 'https:'].includes(publicUrl.protocol) || publicUrl.username || publicUrl.password || publicUrl.search || publicUrl.hash) throw new Error('Invalid public media URL');
  publicUrl.pathname = publicUrl.pathname.replace(/\/$/, '') + '/' + key;
  const response = await requestStorage({ kind: 's3', method: 'PUT', ...config, url: endpoint.href }, blob, signal);
  if (!response.ok) throw new Error(`S3 HTTP ${response.status}: ${(await response.text()).slice(0, 1000)}`);
  return publicUrl.href;
}
