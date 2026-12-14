import { unpackTar } from 'modern-tar';
import { rcompare, satisfies, valid } from 'semver';
import { LOCAL_STORAGE_KEYS } from './storage-contract';

export const PLUGIN_CHANGED = 'flyreq-plugin-changed';
export const MARKET_URL = process.env.NEXT_PUBLIC_FLYREQ_PLUGIN_INDEX || 'https://raw.githubusercontent.com/basketikun/infinite-canvas/plugins-dist-v1/index.json';
export const PLUGIN_HOST_VERSION = '1.0.0';
const limit = 30 * 1024 * 1024;
const cacheName = 'flyreq-plugin-files-v1';
const idPattern = /^[a-z0-9][a-z0-9-]{0,79}$/;
const generationPattern = /^[a-f0-9-]{36}$/;
const types: Record<string, string> = {
  js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  svg: 'image/svg+xml', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', woff: 'font/woff', woff2: 'font/woff2',
  mp4: 'video/mp4', webm: 'video/webm', wav: 'audio/wav', mp3: 'audio/mpeg', wasm: 'application/wasm', json: 'application/json',
};
export type InstalledPlugin = { id: string; name: string; title: string; version: string; enabled: boolean; generation: string; entry: string; styles: string[] };
type MarketVersion = { tarball: string; integrity: string; host: string; pluginApi: number };
export type MarketEntry = { name: string; title: string; description?: string; versions: Record<string, MarketVersion> };

/** 验证归档内相对路径，输入名称，返回是否允许写入插件资源缓存。 */
export function safePluginPath(path: unknown): path is string {
  return typeof path === 'string' && path.length <= 300 && path.split('/').every(part => /^[a-zA-Z0-9_@.-]+$/.test(part) && part !== '..' && part !== '.');
}

/** 读取安装记录，无输入，返回通过路径验证的记录。 */
export function listInstalledPlugins(): InstalledPlugin[] {
  try {
    const saved = JSON.parse(localStorage.getItem(LOCAL_STORAGE_KEYS.installedPlugins) || '[]');
    return Array.isArray(saved) ? saved.filter(item => item && idPattern.test(item.id) && generationPattern.test(item.generation) && safePluginPath(item.entry) && Array.isArray(item.styles) && item.styles.every(safePluginPath)) : [];
  } catch { return []; }
}

/** 保存安装快照，输入完整记录，无返回值。 */
function save(records: InstalledPlugin[]) {
  localStorage.setItem(LOCAL_STORAGE_KEYS.installedPlugins, JSON.stringify(records));
  window.dispatchEvent(new Event(PLUGIN_CHANGED));
}

/** 返回安装资源前缀，输入记录，输出可由 Service Worker 服务的地址。 */
export function pluginUrl(record: InstalledPlugin): string {
  return `/_flyreq_plugin/${record.id}/${record.generation}/`;
}

/** 限制下载及解压后的体积，输入数据流和上限，返回连续字节。 */
async function readLimited(stream: ReadableStream<Uint8Array>, max: number): Promise<ArrayBuffer> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      total += next.value.byteLength;
      if (total > max) throw new Error('PLUGIN_SIZE');
      chunks.push(next.value);
    }
  } catch (error) { await reader.cancel().catch(() => undefined); throw error; }
  finally { reader.releaseLock(); }
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.byteLength; }
  return result.buffer;
}

/** 从 HTTPS 资源下载有限字节，输入地址与大小限制，返回归档或市场数据。 */
async function download(address: string, max: number): Promise<ArrayBuffer> {
  const url = new URL(address);
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('PLUGIN_DOWNLOAD');
  const response = await fetch(url, { signal: AbortSignal.timeout(30000), credentials: 'omit', redirect: 'error' });
  if (!response.ok || !response.body) throw new Error('PLUGIN_DOWNLOAD');
  return readLimited(response.body, max);
}

/** 获取市场目录，无输入，返回含 API 版本信息的条目。 */
export async function fetchPluginMarket(): Promise<MarketEntry[]> {
  const data = JSON.parse(new TextDecoder().decode(await download(MARKET_URL, 1024 * 1024)));
  if (data.version !== 1 || !Array.isArray(data.plugins)) throw new Error('PLUGIN_INVALID');
  return data.plugins.filter((item: MarketEntry) => item && typeof item.name === 'string' && typeof item.title === 'string' && item.versions && typeof item.versions === 'object');
}

/** 判断 Infinite Canvas 1.x 插件目录条目，输入目标版本，返回可下载状态。 */
export function compatibleMarketVersion(version: MarketVersion | undefined): version is MarketVersion {
  return Boolean(version && version.pluginApi === 3 && typeof version.host === 'string' && satisfies(PLUGIN_HOST_VERSION, version.host) && typeof version.tarball === 'string' && /^sha512-[\w+/]+=*$/.test(version.integrity));
}

/** 获取市场上最新的兼容版本，输入市场条目，返回版本号或空值。 */
export function latestPluginVersion(item: MarketEntry): string | undefined {
  return Object.keys(item.versions).filter(version => valid(version) && compatibleMarketVersion(item.versions[version])).sort(rcompare)[0];
}

/** 下载市场版本并比较 SHA-512，输入目录条目与版本，返回已安装记录。 */
export async function installMarketPlugin(item: MarketEntry, version: string): Promise<InstalledPlugin> {
  const candidate = item.versions[version];
  if (!compatibleMarketVersion(candidate)) throw new Error('PLUGIN_API');
  const bytes = await download(new URL(candidate.tarball, MARKET_URL).href, limit);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-512', bytes));
  if (candidate.integrity !== `sha512-${btoa(String.fromCharCode(...digest))}`) throw new Error('PLUGIN_INTEGRITY');
  return installPluginArchive(new Blob([bytes]), { name: item.name, version });
}

/** 删除一代插件的文件缓存，输入安装记录，无返回值。 */
async function removeFiles(record: InstalledPlugin) {
  const cache = await caches.open(cacheName);
  const prefix = new URL(pluginUrl(record), location.origin).href;
  await Promise.all((await cache.keys()).filter(request => request.url.startsWith(prefix)).map(request => cache.delete(request)));
}

/** 解包预构建的 npm 插件并写入浏览器，输入 tgz 和可选市场身份，返回安装记录。 */
export async function installPluginArchive(file: Blob, expected?: { name: string; version: string }): Promise<InstalledPlugin> {
  if (file.size > limit) throw new Error('PLUGIN_SIZE');
  if (!('caches' in globalThis) || !crypto.randomUUID) throw new Error('PLUGIN_WORKER');
  let files: Map<string, Uint8Array>;
  try {
    const archive = await readLimited(file.stream().pipeThrough(new DecompressionStream('gzip')), 100 * 1024 * 1024);
    files = new Map();
    for (const item of await unpackTar(archive)) {
      if (item.header.type !== 'file') continue;
      const name = item.header.name.slice(8);
      if (!item.header.name.startsWith('package/') || !safePluginPath(name) || files.has(name) || !item.data) throw new Error('PLUGIN_INVALID');
      files.set(name, item.data);
    }
  } catch (error) { throw new Error(error instanceof Error && error.message === 'PLUGIN_SIZE' ? 'PLUGIN_SIZE' : 'PLUGIN_INVALID'); }
  /** 解码包内 JSON，输入文件名，返回解析对象。 */
  const json = (name: string) => JSON.parse(new TextDecoder().decode(files.get(name)));
  const pkg = json('package.json');
  const meta = files.has('plugin.json') ? json('plugin.json') : {};
  const entry = files.has('dist/client.js') ? 'dist/client.js' : 'client.js';
  const prefix = entry.slice(0, entry.lastIndexOf('/') + 1);
  const id = typeof pkg.name === 'string' ? pkg.name.replace(/^@[^/]+\//, '').replace(/^canvas-plugin-/, '') : '';
  const version = meta.version || pkg.version;
  if (!idPattern.test(id) || !files.has(entry) || typeof version !== 'string' || (expected && (expected.name !== pkg.name || expected.version !== version))) throw new Error('PLUGIN_INVALID');
  const index = files.has(entry + '.files.json') ? json(entry + '.files.json') : { files: [entry], styles: [] };
  if (!Array.isArray(index.files) || !Array.isArray(index.styles) || !index.files.includes(entry)
    || !index.files.every((name: unknown) => safePluginPath(name) && name.startsWith(prefix) && files.has(name) && types[name.split('.').pop()?.toLowerCase() || ''])
    || !index.styles.every((name: unknown) => safePluginPath(name) && name.endsWith('.css') && index.files.includes(name))) throw new Error('PLUGIN_INVALID');
  const records = listInstalledPlugins();
  const prior = records.find(item => item.id === id);
  if (prior && prior.name !== pkg.name) throw new Error('PLUGIN_INVALID');
  const record: InstalledPlugin = { id, name: pkg.name, title: typeof meta.name === 'string' ? meta.name : id, version, enabled: false, generation: crypto.randomUUID(), entry, styles: index.styles };
  const cache = await caches.open(cacheName);
  try {
    for (const name of new Set<string>(index.files)) {
      const mimeType = types[name.split('.').pop()?.toLowerCase() || ''];
      const bytes = new Uint8Array(files.get(name)!);
      await cache.put(pluginUrl(record) + name, new Response(bytes, { headers: { 'Content-Type': mimeType, 'X-Content-Type-Options': 'nosniff' } }));
    }
    const latest = listInstalledPlugins();
    if (latest.find(item => item.id === id)?.generation !== prior?.generation) throw new Error('PLUGIN_CONCURRENT');
    save([...latest.filter(item => item.id !== id), record]);
  } catch (error) { await removeFiles(record).catch(() => undefined); throw error; }
  if (prior) await removeFiles(prior).catch(() => undefined);
  return record;
}

/** 改变已安装插件的启用状态，输入插件标识和状态，无返回值。 */
export function setPluginEnabled(id: string, enabled: boolean) {
  if (enabled && !navigator.serviceWorker?.controller) throw new Error('PLUGIN_WORKER');
  save(listInstalledPlugins().map(record => record.id === id ? { ...record, enabled } : record));
}

/** 移除安装记录和包文件，输入插件标识，返回删除完成状态。 */
export async function uninstallPlugin(id: string) {
  const records = listInstalledPlugins();
  const record = records.find(item => item.id === id);
  if (!record) return;
  save(records.filter(item => item.id !== id));
  await removeFiles(record);
}
