'use client';

import React, { Component, useEffect, useState, type ReactNode } from 'react';
import * as reactDom from 'react-dom';
import * as jsxRuntime from 'react/jsx-runtime';
import * as jsxDevRuntime from 'react/jsx-dev-runtime';
import * as radix from 'radix-ui';
import localforage from 'localforage';
import { listInstalledPlugins, PLUGIN_CHANGED, pluginUrl, type InstalledPlugin } from './plugin-packages';
import { getImageBlob, uploadImage } from '@/components/canvas/lib/image-storage';
import { LOCAL_FORAGE } from './storage-contract';
import { requireDefaultConfiguredTextModel } from './model-endpoints';

type Point = { id: string };
type Contribution = { id: string; point: string | Point; value: unknown };
type Cleanup = () => void | Promise<void>;
export type PluginContext = ReturnType<typeof createContext>;
export type PluginNodeContext = { node: { id: string; type: string; metadata?: Record<string, unknown> }; plugin: PluginContext } & Record<string, unknown>;
export type PluginNode = {
  type: string; title: string; defaultSize: { width: number; height: number }; defaultMetadata?: Record<string, unknown>;
  Content?: React.ComponentType<{ ctx: PluginNodeContext }>;
  Panel?: React.ComponentType<{ ctx: PluginNodeContext; onClose: () => void }>;
  showInCreateMenu?: boolean;
};
export type PluginSettings = { id: string; title: string; Content: React.ComponentType<{ ctx: PluginContext }> };
type PluginModule = { contributions?: Contribution[]; setup?: (ctx: PluginContext) => Cleanup | Promise<Cleanup | void> | void };
export type ActivePlugin = { record: InstalledPlugin; ctx: PluginContext; contributions: Contribution[]; unsupported: string[]; error?: string };
const supported = new Set(['builtin:nodes', 'builtin:settings', 'builtin:call-scripts', 'builtin:node-tools']);
const db = localforage.createInstance(LOCAL_FORAGE.pluginData);
const runtimes = new Map<string, { controller: AbortController; promise: Promise<ActivePlugin>; cleanup: () => void }>();

/** 将扩展点描述转换为 ID，输入 SDK 描述或字符串，返回 ID。 */
export function pluginPoint(point: Point | string): string {
  return typeof point === 'string' ? point : point?.id;
}

/** 读取已经存储的媒体，输入存储键、备用地址与信号，返回文件数据。 */
async function readMedia(key?: string, url?: string, signal?: AbortSignal): Promise<Blob> {
  signal?.throwIfAborted();
  const blob = key ? await getImageBlob(key) : null;
  if (blob) return blob;
  if (!url) throw new Error('Media unavailable');
  const response = await fetch(url, { signal, credentials: 'omit' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.blob();
}

/** 用现有配置生成文本，输入插件请求和宿主信号，返回兼容 SDK 的文本结果。 */
async function generatePluginText(input: { prompt: string; system?: string; signal?: AbortSignal }, owner: AbortSignal) {
  const model = requireDefaultConfiguredTextModel('agent');
  const signal = input.signal ? AbortSignal.any([owner, input.signal]) : owner;
  const { fetchTextModel } = await import('./call-scripts/text-request');
  const requestBody = model.protocol === 'google'
    ? { contents: [{ role: 'user', parts: [{ text: input.prompt }] }], ...(input.system ? { systemInstruction: { parts: [{ text: input.system }] } } : {}) }
    : { input: [{ role: 'user', content: [{ type: 'input_text', text: input.prompt }] }], instructions: input.system, stream: false };
  const response = await fetchTextModel('/api/flyreq/proxy/text', {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ protocol: model.protocol, baseUrl: model.baseUrl, apiKey: model.apiKey, model: model.modelId, requestBody, stream: false }),
  });
  const raw = await response.json();
  if (!response.ok || raw.error) throw new Error(raw.error?.message || raw.error || `HTTP ${response.status}`);
  const text = raw.output_text
    || raw.output?.flatMap((item: { content?: { type: string; text?: string }[] }) => item.content || []).filter((part: { type: string }) => part.type === 'output_text').map((part: { text?: string }) => part.text || '').join('')
    || raw.candidates?.[0]?.content?.parts?.map((part: { text?: string }) => part.text || '').join('');
  if (typeof text !== 'string' || !text) throw new Error('MODEL_RESULT_MISSING');
  return { text };
}

/** 创建插件命名空间及目前支持的宿主能力，输入安装记录和销毁状态，返回插件上下文。 */
function createContext(record: InstalledPlugin, signal: AbortSignal, contributions: Contribution[], cleanup: Set<Cleanup>, changed: () => void) {
  const key = (kind: string, id: string) => {
    signal.throwIfAborted();
    if (typeof id !== 'string' || !id || id.length > 512) throw new Error('Invalid plugin storage key');
    return `${record.id}:${kind}:${id}`;
  };
  const onDispose = (fn: Cleanup) => {
    cleanup.add(fn);
    return async () => { if (cleanup.delete(fn)) await fn(); };
  };
  const listeners = new Map<string, Set<(payload: unknown) => unknown>>();
  const registryListeners = new Set<() => void>();
  /** 通知当前注册列表变化，无输入，无返回值。 */
  function publish() {
    for (const listener of registryListeners) listener();
    changed();
  }
  /** 订阅插件私有事件，输入名称与处理器，返回取消订阅函数。 */
  function listen(event: string, handler: (payload: unknown) => unknown) {
    let entries = listeners.get(event);
    if (!entries) { entries = new Set(); listeners.set(event, entries); }
    entries.add(handler);
    return onDispose(() => { entries.delete(handler); });
  }
  return {
    id: record.id,
    signal,
    scope: { kind: 'application', signal },
    onDispose,
    extensions: {
      define: (point: Point) => point,
      contribute: (point: Point | string, contribution: Omit<Contribution, 'point'>) => {
        signal.throwIfAborted();
        const entry = { ...contribution, point };
        contributions.push(entry);
        publish();
        return onDispose(() => {
          const index = contributions.indexOf(entry);
          if (index >= 0) { contributions.splice(index, 1); publish(); }
        });
      },
      query: (point: Point | string) => contributions.filter(entry => pluginPoint(entry.point) === pluginPoint(point)),
      subscribe: (_point: Point, _binding: unknown, listener: () => void) => {
        registryListeners.add(listener);
        return onDispose(() => { registryListeners.delete(listener); });
      },
    },
    storage: {
      get: <T,>(id: string) => db.getItem<T>(key('data', id)),
      set: (id: string, value: unknown) => db.setItem(key('data', id), value),
      remove: (id: string) => db.removeItem(key('data', id)),
    },
    files: {
      read: (id: string) => db.getItem<Blob>(key('file', id)),
      write: (id: string, file: Blob) => db.setItem(key('file', id), file),
      remove: (id: string) => db.removeItem(key('file', id)),
    },
    images: {
      store: async (file: Blob, request?: AbortSignal) => { signal.throwIfAborted(); request?.throwIfAborted(); return uploadImage(file); },
      read: readMedia,
      preview: async (key: string, request?: AbortSignal) => { signal.throwIfAborted(); request?.throwIfAborted(); return getImageBlob(key); },
    },
    media: { read: readMedia },
    models: { generateText: (input: Parameters<typeof generatePluginText>[0]) => generatePluginText(input, signal) },
    on: listen,
    onMessage: listen,
    emit: (name: string, payload: unknown) => {
      for (const handler of listeners.get(name) || []) void Promise.resolve().then(() => handler(payload)).catch(error => console.error('插件消息处理失败', error));
    },
  };
}

/** 启动一个明确启用的插件，输入安装记录与更新回调，返回同代共享实例。 */
function loadPlugin(record: InstalledPlugin, changed: () => void) {
  const key = record.generation;
  const existing = runtimes.get(key);
  if (existing && !existing.controller.signal.aborted) return existing.promise;
  const controller = new AbortController();
  const cleanup = new Set<Cleanup>();
  const styles: HTMLLinkElement[] = [];
  const contributions: Contribution[] = [];
  const unsupported: string[] = [];
  const ctx = createContext(record, controller.signal, contributions, cleanup, changed);
  /** 卸载扩展的动态资源，无输入，无返回值。 */
  const stop = () => {
    if (controller.signal.aborted) return;
    controller.abort();
    for (const link of styles) link.remove();
    for (const action of [...cleanup].reverse()) void Promise.resolve().then(action).catch(error => console.error('释放插件资源失败', error));
    cleanup.clear();
  };
  const promise = (async (): Promise<ActivePlugin> => {
    try {
      if (!navigator.serviceWorker?.controller) throw new Error('PLUGIN_WORKER');
      Object.assign(globalThis, { InfiniteCanvasRuntime: { React, reactDom, jsxRuntime, jsxDevRuntime: { ...jsxDevRuntime, jsxDEV: jsxDevRuntime.jsxDEV || jsxRuntime.jsx }, radix } });
      const path = pluginUrl(record);
      const url = new URL(path + record.entry, window.location.origin).href;
      const { default: plugin } = await import(/* webpackIgnore: true */ url) as { default?: PluginModule };
      controller.signal.throwIfAborted();
      if (!plugin || typeof plugin !== 'object') throw new Error('PLUGIN_INVALID');
      for (const contribution of plugin.contributions || []) {
        if (!contribution || typeof contribution.id !== 'string' || !contribution.id.startsWith(record.id + ':') || typeof pluginPoint(contribution.point) !== 'string') throw new Error('PLUGIN_INVALID');
        contributions.push(contribution);
      }
      const disposer = await plugin.setup?.(ctx);
      if (controller.signal.aborted) {
        if (typeof disposer === 'function') await disposer();
        controller.signal.throwIfAborted();
      }
      if (typeof disposer === 'function') cleanup.add(disposer);
      unsupported.push(...new Set(contributions.map(entry => pluginPoint(entry.point)).filter(point => !supported.has(point))));
      for (const file of record.styles) {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = path + file;
        document.head.append(link);
        styles.push(link);
      }
      return { record, ctx, contributions, unsupported };
    } catch (error) {
      stop();
      return { record, ctx, contributions: [], unsupported, error: error instanceof Error ? error.message : String(error) };
    }
  })();
  runtimes.set(key, { controller, promise, cleanup: stop });
  return promise;
}

let activePlugins: ActivePlugin[] = [];
const changes = new EventTarget();
let revision = 0;

/** 刷新插件安装生命周期，无输入，异步更新宿主可用贡献。 */
export async function refreshPluginRuntime() {
  const current = ++revision;
  const enabled = listInstalledPlugins().filter(item => item.enabled);
  const live = new Set(enabled.map(item => item.generation));
  for (const [key, instance] of runtimes) {
    if (!live.has(key)) { instance.cleanup(); runtimes.delete(key); }
  }
  activePlugins = activePlugins.filter(item => live.has(item.record.generation));
  changes.dispatchEvent(new Event('changed'));
  const plugins = await Promise.all(enabled.map(item => loadPlugin(item, () => changes.dispatchEvent(new Event('changed')))));
  if (revision !== current) return;
  activePlugins = plugins;
  changes.dispatchEvent(new Event('changed'));
}

/** 读取当前插件贡献，无输入，返回已加载实例。 */
export function getActivePlugins(): ActivePlugin[] {
  return activePlugins;
}

/** 订阅已启用插件，无输入，返回当前实例和加载状态。 */
export function useActivePlugins(): ActivePlugin[] {
  const [plugins, setPlugins] = useState<ActivePlugin[]>([]);
  useEffect(() => {
    /** 复制快照，输入运行时事件，无返回值。 */
    const read = () => setPlugins([...getActivePlugins()]);
    const frame = requestAnimationFrame(read);
    changes.addEventListener('changed', read);
    return () => { cancelAnimationFrame(frame); changes.removeEventListener('changed', read); };
  }, []);
  return plugins;
}

/** 启动应用级插件生命周期，无输入，无返回值。 */
export function usePluginRuntime() {
  useEffect(() => {
    /** 插件配置变化后同步实例，无输入，无返回值。 */
    const refresh = () => { void refreshPluginRuntime(); };
    refresh();
    window.addEventListener(PLUGIN_CHANGED, refresh);
    window.addEventListener('storage', refresh);
    navigator.serviceWorker?.addEventListener('controllerchange', refresh);
    return () => {
      window.removeEventListener(PLUGIN_CHANGED, refresh);
      window.removeEventListener('storage', refresh);
      navigator.serviceWorker?.removeEventListener('controllerchange', refresh);
    };
  }, []);
}

/** 捕获插件组件异常，输入插件子树和本地化说明，返回正常内容或故障状态。 */
export class PluginBoundary extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  /** 将渲染异常转成失败状态，输入隐式异常，返回边界状态。 */
  static getDerivedStateFromError() { return { failed: true }; }
  /** 渲染隔离后的插件界面，无输入，返回插件内容。 */
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}
