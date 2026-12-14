import { LOCAL_STORAGE_KEYS } from '@/lib/storage-contract';
import { loadRemoteStorage, requestStorage, webdavFileUrl } from '@/lib/remote-storage';
import { createCanvasArchive, importCanvasProjectsFromZip } from './utils/canvas-export';
import { useCanvasStore, type CanvasProject } from './stores/use-canvas-store';

type SyncState = { url: string; etag: string; digest: string };

/** 计算可跨刷新比较的画布摘要，输入项目快照，返回 SHA-256，忽略页面临时媒体地址。 */
async function digestProjects(projects: CanvasProject[]): Promise<string> {
  const value = JSON.stringify(projects, (key, value) => typeof value === 'string' && value.startsWith('blob:') ? '' : value);
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** 同步完整画布快照，输入取消信号，返回上传、下载或无变化；双端修改时抛出冲突且保留两端数据。 */
export async function synchronizeCanvases(signal?: AbortSignal): Promise<'uploaded' | 'downloaded' | 'unchanged'> {
  const config = loadRemoteStorage().webdav;
  const url = webdavFileUrl(config, 'flyreq-canvases.zip');
  const options = { kind: 'webdav', ...config, url };
  if (!useCanvasStore.getState().hydrated || useCanvasStore.getState().hydrationFailed) throw new Error('SYNC_LOCAL_UNAVAILABLE');
  let state: SyncState | null = null;
  try { state = JSON.parse(localStorage.getItem(LOCAL_STORAGE_KEYS.canvasSyncState) || 'null'); } catch { /* 首次同步没有基线。 */ }
  if (state?.url !== url) state = null;
  const local = useCanvasStore.getState().projects;
  const digest = await digestProjects(local);
  const response = await requestStorage({ ...options, method: 'GET' }, undefined, signal);
  if (!response.ok && response.status !== 404) {
    await response.body?.cancel();
    throw new Error(`WebDAV HTTP ${response.status}`);
  }
  const remoteExists = response.status !== 404;
  const etag = response.headers.get('etag') || '';
  if (remoteExists && (!etag || etag.startsWith('W/'))) {
    await response.body?.cancel();
    throw new Error('SYNC_REVISION_REQUIRED');
  }
  const localChanged = !state || state.digest !== digest;
  const remoteChanged = remoteExists ? !state || state.etag !== etag : Boolean(state);
  if (remoteChanged && localChanged && local.length) {
    await response.body?.cancel();
    throw new Error('SYNC_CONFLICT');
  }
  if (remoteExists && remoteChanged) {
    const archive = await response.blob();
    const imported = await importCanvasProjectsFromZip(archive);
    signal?.throwIfAborted();
    // 下载期间用户仍可编辑画布，写入前再次比较，防止异步下载覆盖新改动。
    if (await digestProjects(useCanvasStore.getState().projects) !== digest) throw new Error('SYNC_CONFLICT');
    const projects = imported as CanvasProject[];
    useCanvasStore.getState().replaceProjects(projects);
    localStorage.setItem(LOCAL_STORAGE_KEYS.canvasSyncState, JSON.stringify({ url, etag, digest: await digestProjects(projects) }));
    return 'downloaded';
  }
  await response.body?.cancel();
  if (remoteExists && !localChanged) return 'unchanged';
  const archive = await createCanvasArchive(local);
  const uploaded = await requestStorage({ ...options, method: 'PUT', ...(remoteExists ? { ifMatch: etag } : { ifNoneMatch: '*' }) }, archive, signal);
  await uploaded.body?.cancel();
  if (uploaded.status === 412) throw new Error('SYNC_CONFLICT');
  if (!uploaded.ok) throw new Error(`WebDAV HTTP ${uploaded.status}`);
  let nextEtag = uploaded.headers.get('etag');
  // 部分 WebDAV 服务在 PUT 响应中不返回 ETag，补发 HEAD 请求读取最新版本标识。
  if (!nextEtag) {
    const head = await requestStorage({ ...options, method: 'HEAD' }, undefined, signal);
    await head.body?.cancel();
    if (head.ok) nextEtag = head.headers.get('etag');
  }
  if (!nextEtag || nextEtag.startsWith('W/')) throw new Error('SYNC_REVISION_REQUIRED');
  localStorage.setItem(LOCAL_STORAGE_KEYS.canvasSyncState, JSON.stringify({ url, etag: nextEtag, digest }));
  return 'uploaded';
}

/** 将远端画布作为副本导入以解除首次同步冲突，输入取消信号，返回导入数目并保留现有画布。 */
export async function importRemoteCanvasCopies(signal?: AbortSignal): Promise<number> {
  if (!useCanvasStore.getState().hydrated || useCanvasStore.getState().hydrationFailed) throw new Error('SYNC_LOCAL_UNAVAILABLE');
  const config = loadRemoteStorage().webdav;
  const url = webdavFileUrl(config, 'flyreq-canvases.zip');
  const response = await requestStorage({ kind: 'webdav', ...config, url, method: 'GET' }, undefined, signal);
  if (!response.ok) throw new Error(`WebDAV HTTP ${response.status}`);
  const etag = response.headers.get('etag');
  if (!etag || etag.startsWith('W/')) throw new Error('SYNC_REVISION_REQUIRED');
  const imported = await importCanvasProjectsFromZip(await response.blob());
  signal?.throwIfAborted();
  for (const project of imported) useCanvasStore.getState().importProject(project);
  // 合并保留双方项目后，以当前远端版本为条件上传，下一次同步仍会再次检查版本冲突。
  localStorage.setItem(LOCAL_STORAGE_KEYS.canvasSyncState, JSON.stringify({ url, etag, digest: '' }));
  return imported.length;
}
