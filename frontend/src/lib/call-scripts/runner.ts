import { runScript, type ScriptArgs } from './script';
import { uploadPublicMedia } from '../remote-storage';
import type { ModelExecutionConfig } from './types';

/** 为脚本生成同源模型代理地址，输入上游地址，返回保留原始查询参数的中转地址。 */
export function scriptProxyUrl(url: string): string {
  const parsed = new URL(url, window.location.origin);
  if (parsed.origin === window.location.origin && parsed.pathname === '/api/flyreq/script-request') return parsed.href;
  if (!['https:', 'http:'].includes(parsed.protocol)) return url;
  return `${window.location.origin}/api/flyreq/script-request?url=${encodeURIComponent(parsed.href)}`;
}

/** 读取脚本引用的媒体，输入 Blob 或链接，返回媒体字节，远端文件使用同源代理。 */
export async function scriptToBlob(source: string | Blob, signal?: AbortSignal): Promise<Blob> {
  if (source instanceof Blob) return source;
  const response = await fetch(/^https?:/i.test(source) ? scriptProxyUrl(source) : source, { signal });
  if (!response.ok) throw new Error(`Media HTTP ${response.status}`);
  return response.blob();
}

/** 将脚本引用转成 data URL，输入媒体对象，返回完整编码地址。 */
export async function scriptToDataUrl(source: string | Blob, signal?: AbortSignal): Promise<string> {
  const blob = await scriptToBlob(source, signal);
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** 执行用户选择的脚本，输入源码、参数及工具代理，返回原始脚本结果。 */
export async function executeCallScript(args: ScriptArgs, runTextAgent?: (protocol: string) => Promise<unknown>): Promise<unknown> {
  return runScript(args, {
    mapUrl: scriptProxyUrl,
    proxied: () => true,
    toBlob: source => scriptToBlob(source, args.signal),
    toDataUrl: source => scriptToDataUrl(source, args.signal),
    toPublicUrl: async source => typeof source === 'string' && /^https?:\/\//i.test(source) ? source : uploadPublicMedia(await scriptToBlob(source, args.signal), args.signal),
    runTextAgent: runTextAgent || (protocol => runTextProtocol(protocol, args.config, args.messages || [], args.tools, args.signal)),
  });
}

/** 执行脚本中的文本协议适配器，输入协议、连接、历史及工具，返回文本和完整协议响应供宿主继续工具循环。 */
async function runTextProtocol(protocol: string, config: ModelExecutionConfig, messages: unknown[], tools: unknown, signal?: AbortSignal): Promise<unknown> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` };
  const base = config.baseUrl.replace(/\/(v1|v1beta)\/?$/, '').replace(/\/+$/, '');
  let path = '/v1/responses';
  let body: Record<string, unknown> = { model: config.model, input: messages, ...(tools ? { tools } : {}) };
  if (protocol === 'chat-completions') { path = '/v1/chat/completions'; body = { model: config.model, messages, ...(tools ? { tools } : {}) }; }
  if (protocol === 'anthropic') {
    path = '/v1/messages';
    headers['x-api-key'] = config.apiKey;
    headers['anthropic-version'] = '2023-06-01';
    delete headers.Authorization;
    body = { model: config.model, messages, max_tokens: 8192, ...(tools ? { tools } : {}) };
  }
  if (protocol === 'gemini') {
    path = `/v1beta/models/${encodeURIComponent(config.model)}:generateContent`;
    headers['x-goog-api-key'] = config.apiKey;
    delete headers.Authorization;
    body = { contents: messages.map(message => {
      const item = message as { role: string; content: unknown };
      return { role: item.role === 'assistant' ? 'model' : 'user', parts: typeof item.content === 'string' ? [{ text: item.content }] : item.content };
    }), ...(tools ? { tools } : {}) };
  }
  const response = await fetch(scriptProxyUrl(base + path), { method: 'POST', headers, body: JSON.stringify(body), signal });
  const raw = await response.json();
  if (!response.ok || raw.error) throw new Error(raw.error?.message || raw.error || `HTTP ${response.status}`);
  const text = raw.output_text || raw.output?.flatMap((item: { content?: Array<{ text?: string }> }) => item.content || []).map((part: { text?: string }) => part.text || '').join('') || raw.choices?.[0]?.message?.content || raw.candidates?.[0]?.content?.parts?.map((part: { text?: string }) => part.text || '').join('') || raw.content?.map((part: { text?: string }) => part.text || '').join('') || '';
  return { text, messages, raw, protocol };
}
