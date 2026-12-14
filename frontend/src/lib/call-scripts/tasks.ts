import localforage from 'localforage';
import { LOCAL_FORAGE } from '../storage-contract';
import { getResolvedImageModelId, getResolvedVideoModelId, loadRegistry } from '../flyreq-models';
import { configuredCallScript } from './library';
import { executeCallScript, scriptToDataUrl, scriptToBlob } from './runner';
import { normalizePluginImages } from './script';
import { videoPluginResult } from './media';
import { composeEffectiveVideoPrompt } from '../video-prompt-variants';
import type { CreateFlyreqTaskInput, FlyreqTaskResponse } from '../flyreq-task-client';
import type { CreateVideoTaskInput, VideoTaskResponse } from '../video-task-client';
import type { ModelExecutionConfig } from './types';

type ScriptTask = {
  id: string; capability: 'image' | 'video'; modelId: string; script: string;
  config: Omit<ModelExecutionConfig, 'apiKey'>;
  status: 'processing' | 'completed' | 'failed' | 'cancelled';
  createdAt: string; completedAt?: string; remoteId?: string; error?: string;
  images?: string[]; video?: Blob | string;
};
const tasks = localforage.createInstance(LOCAL_FORAGE.scriptTasks);
const active = new Map<string, AbortController>();
const querying = new Map<string, Promise<ScriptTask>>();
const queryControllers = new Map<string, AbortController>();
const writing = new Map<string, Promise<ScriptTask | null>>();
const videoUrls = new Map<string, string>();

/** 按任务串行保存状态，输入任务 ID、变更及可选取消信号，返回已保存状态。终态不会被迟到的请求覆盖。 */
function updateProcessing(id: string, patch: Partial<ScriptTask>, signal?: AbortSignal): Promise<ScriptTask | null> {
  const previous = writing.get(id) || Promise.resolve(null);
  const next = previous.catch(() => null).then(async () => {
    signal?.throwIfAborted();
    const current = await tasks.getItem<ScriptTask>(id);
    signal?.throwIfAborted();
    if (!current || current.status !== 'processing') return current;
    return tasks.setItem(id, { ...current, ...patch });
  });
  writing.set(id, next);
  /** 写入结束后释放当前任务队列，无输入，无返回值。 */
  const cleanup = () => { if (writing.get(id) === next) writing.delete(id); };
  void next.then(cleanup, cleanup);
  return next;
}

/** 匹配本次图片请求的渠道，输入已解析的请求参数，返回模型与所绑定脚本。 */
export function findImageScript(input: CreateFlyreqTaskInput) {
  const model = loadRegistry().imageModels.find(model => getResolvedImageModelId(model) === input.model && model.apiKey === input.apiKey && model.baseUrl.replace(/\/(v1)\/?$/, '').replace(/\/+$/, '') === input.baseUrl.replace(/\/(v1)\/?$/, '').replace(/\/+$/, ''));
  const script = model && configuredCallScript('image', model.id);
  return model && script ? { model, script } : undefined;
}

/** 创建浏览器脚本图片任务，输入请求参数，返回可由原有历史恢复的任务 ID。 */
export async function createScriptImageTasks(input: CreateFlyreqTaskInput, count: number): Promise<string[] | null> {
  const match = findImageScript(input);
  if (!match) return null;
  const createdAt = new Date().toISOString();
  const records: ScriptTask[] = Array.from({ length: count }, () => ({
    id: `script:${crypto.randomUUID()}`, capability: 'image', modelId: match.model.id, script: match.script.source,
    config: { model: input.model, baseUrl: input.baseUrl, systemPrompt: '', reasoningEffort: 'auto' }, status: 'processing', createdAt,
  }));
  // 先持久化全部任务，再向上游发送请求，存储失败时不会启动收费请求。
  await Promise.all(records.map(record => tasks.setItem(record.id, record)));
  for (const [index, record] of records.entries()) {
    const controller = new AbortController();
    active.set(record.id, controller);
    void (async () => {
      try {
        const result = await executeCallScript({
          capability: 'image', script: record.script, config: { ...record.config, apiKey: input.apiKey },
          prompt: input.effectivePrompts?.[index] || input.prompt,
          images: input.images.map(image => `data:${image.mimeType};base64,${image.data}`),
          options: { size: input.customSize, ratio: input.aspectRatio, resolution: input.outputSize, quality: input.gptImageQuality, background: input.gptImageBackground, count: 1 },
          signal: controller.signal,
        });
        const images = await Promise.all(normalizePluginImages(result).map(url => scriptToDataUrl(url, controller.signal)));
        if (!images.length) throw new Error('MODEL_RESULT_MISSING');
        await updateProcessing(record.id, { status: 'completed', images, completedAt: new Date().toISOString() }, controller.signal);
      } catch (error) {
        if (!controller.signal.aborted) await updateProcessing(record.id, { status: 'failed', error: error instanceof Error ? error.message : String(error), completedAt: new Date().toISOString() });
      } finally { active.delete(record.id); }
    })().catch(error => console.error('保存脚本任务失败', error));
  }
  return records.map(record => record.id);
}

/** 创建脚本视频任务，输入原工作台参数，返回本地任务快照，未绑定时返回空值。 */
export async function createScriptVideoTasks(input: CreateVideoTaskInput, count: number): Promise<VideoTaskResponse[] | null> {
  const script = configuredCallScript('video', input.model.id);
  if (!script) return null;
  const records: ScriptTask[] = Array.from({ length: count }, () => ({
    id: `script:${crypto.randomUUID()}`, capability: 'video', modelId: input.model.id, script: script.source,
    config: { model: getResolvedVideoModelId(input.model), baseUrl: input.model.baseUrl, systemPrompt: '', reasoningEffort: 'auto' },
    status: 'processing', createdAt: new Date().toISOString(),
  }));
  await Promise.all(records.map(record => tasks.setItem(record.id, record)));
  for (const [index, record] of records.entries()) {
    const controller = new AbortController();
    active.set(record.id, controller);
    void (async () => {
      const urls = [...input.referenceImages, ...input.referenceVideos, ...input.referenceAudios].map(file => URL.createObjectURL(file));
      try {
        const imageEnd = input.referenceImages.length;
        const videoEnd = imageEnd + input.referenceVideos.length;
        const result = await executeCallScript({ capability: 'video', script: record.script, config: { ...record.config, apiKey: input.model.apiKey }, prompt: composeEffectiveVideoPrompt(input.prompt, input.promptVariants?.[index]), images: urls.slice(0, imageEnd), videos: urls.slice(imageEnd, videoEnd), audios: urls.slice(videoEnd), options: { size: input.size === 'auto' ? null : input.size, ratio: input.aspectRatio, resolution: `${input.resolution}p`, seconds: String(input.seconds), mode: 'reference', generateAudio: true, watermark: false }, signal: controller.signal });
        controller.signal.throwIfAborted();
        if (result && typeof result === 'object' && 'id' in result && typeof result.id === 'string' && result.id) {
          await updateProcessing(record.id, { remoteId: result.id }, controller.signal);
        } else await completeVideo(record, result, controller.signal);
      } catch (error) {
        if (!controller.signal.aborted) await updateProcessing(record.id, { status: 'failed', error: String(error), completedAt: new Date().toISOString() });
      }
      finally { active.delete(record.id); for (const url of urls) URL.revokeObjectURL(url); }
    })().catch(error => console.error('保存视频脚本任务失败', error));
  }
  return records.map(record => ({ id: record.id, status: 'processing', createdAt: record.createdAt }));
}

/** 缓存视频脚本最终结果，输入任务和脚本输出，返回已完成快照。 */
async function completeVideo(record: ScriptTask, result: unknown, signal?: AbortSignal): Promise<ScriptTask> {
  const media = videoPluginResult(result);
  const video = media.blob || await scriptToBlob(media.url!, signal);
  signal?.throwIfAborted();
  const next: ScriptTask = { ...record, status: 'completed', video, completedAt: new Date().toISOString() };
  return await updateProcessing(record.id, next, signal) ?? record;
}

/** 恢复并查询已有任务，输入本地 ID，返回快照，刷新后的未知提交只标记失败以避免重复收费。 */
async function readTask(id: string, signal: AbortSignal): Promise<ScriptTask> {
  const record = await tasks.getItem<ScriptTask>(id);
  if (!record) throw new Error('Script task unavailable');
  if (record.status !== 'processing' || active.has(id)) return record;
  if (!record.remoteId) {
    const interrupted: ScriptTask = { ...record, status: 'failed', error: 'SCRIPT_REQUEST_INTERRUPTED', completedAt: new Date().toISOString() };
    return await updateProcessing(id, interrupted, signal) ?? record;
  }
  const model = loadRegistry().videoModels.find(model => model.id === record.modelId);
  if (!model?.apiKey) throw new Error('SCRIPT_CREDENTIALS_REQUIRED');
  const state = await executeCallScript({ capability: 'video', script: record.script, taskId: record.remoteId, config: { ...record.config, apiKey: model.apiKey }, signal }) as { status: string; result?: unknown; message?: string };
  signal.throwIfAborted();
  if (state.status === 'completed') return completeVideo(record, state.result, signal);
  if (state.status === 'failed') {
    const failed: ScriptTask = { ...record, status: 'failed', error: state.message || 'Video task failed', completedAt: new Date().toISOString() };
    return await updateProcessing(id, failed, signal) ?? record;
  }
  if (state.status !== 'pending') throw new Error('Invalid video script task status');
  return record;
}

/** 合并同一任务的并行查询，输入任务 ID，返回共享中的查询结果。 */
function readOnce(id: string): Promise<ScriptTask> {
  const pending = querying.get(id);
  if (pending) return pending;
  const controller = new AbortController();
  queryControllers.set(id, controller);
  const request = readTask(id, controller.signal).finally(() => {
    querying.delete(id);
    queryControllers.delete(id);
  });
  querying.set(id, request);
  return request;
}

/** 读取原图片界面可消费的任务，输入脚本 ID，返回图片任务协议。 */
export async function getScriptImageTask(id: string): Promise<FlyreqTaskResponse> {
  const record = await readOnce(id);
  return { id, status: record.status === 'cancelled' ? 'failed' : record.status, createdAt: record.createdAt, completedAt: record.completedAt, error: record.error, result: record.images ? { images: record.images } : undefined };
}

/** 读取原视频界面可消费的任务，输入脚本 ID，返回持久化视频的临时播放地址。 */
export async function getScriptVideoTask(id: string): Promise<VideoTaskResponse> {
  const record = await readOnce(id);
  let videoUrl: string | undefined;
  if (record.video instanceof Blob) {
    if (!videoUrls.has(id)) videoUrls.set(id, URL.createObjectURL(record.video));
    videoUrl = videoUrls.get(id);
  } else videoUrl = record.video;
  return { id, status: record.status, createdAt: record.createdAt, completedAt: record.completedAt, error: record.error, result: videoUrl ? { videoUrl } : undefined };
}

/** 停止本地脚本等待，输入任务 ID，返回取消后的状态，不重复提交上游任务。 */
export async function cancelScriptTask(id: string): Promise<void> {
  active.get(id)?.abort();
  queryControllers.get(id)?.abort();
  await updateProcessing(id, { status: 'cancelled', completedAt: new Date().toISOString() });
}
