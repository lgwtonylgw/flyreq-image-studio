import { loadRegistry } from '../flyreq-models';
import { configuredCallScript } from './library';
import { executeCallScript } from './runner';
import { trackTextCall } from '../model-call-stats';

type InputPart = { type?: string; text?: string; image_url?: string | { url: string }; inlineData?: { mimeType: string; data: string } };
type RawItem = { role?: string; content?: string | InputPart[]; parts?: InputPart[]; type?: string };
type ProxyInput = { protocol: 'openai' | 'google'; baseUrl: string; apiKey: string; model: string; stream?: boolean; requestBody: { input?: RawItem[]; contents?: RawItem[]; instructions?: string; tools?: unknown; systemInstruction?: RawItem } };

/** 归一化原文本调用的消息，输入代理请求体，返回脚本文档定义的消息数组。 */
function scriptMessages(input: ProxyInput): unknown[] {
  const items = input.requestBody.input || input.requestBody.contents || [];
  return items.map(item => ({
    ...item,
    role: item.role === 'model' ? 'assistant' : item.role,
    content: typeof item.content === 'string' ? item.content : (item.content || item.parts || []).map(part => {
      if (part.inlineData) return { type: 'image_url', image_url: { url: `data:${part.inlineData.mimeType};base64,${part.inlineData.data}` } };
      if (part.type === 'input_image') return { type: 'image_url', image_url: { url: typeof part.image_url === 'string' ? part.image_url : part.image_url?.url } };
      return { ...part, type: part.type === 'input_text' || !part.type ? 'text' : part.type };
    }),
  }));
}

/** 文本请求统一入口，输入与 fetch 相同的代理地址和参数，返回自定义脚本或原始协议响应。 */
export async function fetchTextModel(url: string, init: RequestInit): Promise<Response> {
  if (typeof init.body !== 'string') return fetch(url, init);
  const input = JSON.parse(init.body) as ProxyInput;
  return trackTextCall(input.model || input.protocol, () => dispatchTextRequest(url, init, input), init.signal);
}

/** 选择原协议或绑定脚本，输入代理地址、请求设置、已解码参数，返回供调用方消费的响应。 */
async function dispatchTextRequest(url: string, init: RequestInit, input: ProxyInput): Promise<Response> {
  const normalize = (url: string) => url.replace(/\/(v1|v1beta)\/?$/, '').replace(/\/+$/, '');
  const model = loadRegistry().textModels.find(model => model.modelId === input.model && model.apiKey === input.apiKey && normalize(model.baseUrl) === normalize(input.baseUrl));
  const script = model && configuredCallScript('text', model.id);
  if (!model || !script) return fetch(url, init);
  const controller = new AbortController();
  const signal = init.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal;
  const encoder = new TextEncoder();

  /** 执行脚本并输出协议事件，输入发送回调，返回聚合后的原始响应。 */
  async function execute(emit: (value: unknown) => void): Promise<unknown> {
    let lastText = '';
    const result = await executeCallScript({
      capability: 'text', script: script!.source,
      config: { model: input.model, baseUrl: input.baseUrl, apiKey: input.apiKey, systemPrompt: input.requestBody.instructions || input.requestBody.systemInstruction?.parts?.map(part => part.text || '').join('\n') || '', reasoningEffort: 'auto' },
      messages: scriptMessages(input), tools: input.requestBody.tools, signal,
      onDelta: text => {
        if (text.startsWith(lastText)) {
          const delta = text.slice(lastText.length);
          if (delta) emit(input.protocol === 'google' ? { candidates: [{ content: { role: 'model', parts: [{ text: delta }] } }] } : { type: 'response.output_text.delta', delta });
        }
        lastText = text;
      },
    }, async protocol => {
      // 与原渠道协议一致时沿用原始工具消息，不把工具结果退化成普通文本。
      if ((protocol === 'responses' && input.protocol === 'openai') || (protocol === 'gemini' && input.protocol === 'google')) {
        const response = await fetch(url, { ...init, signal, body: JSON.stringify({ ...input, stream: false, requestBody: { ...input.requestBody, stream: false } }) });
        const raw = await response.json();
        if (!response.ok || raw.error) throw new Error(raw.error?.message || raw.error || `HTTP ${response.status}`);
        return { raw, protocol };
      }
      throw new Error('Text agent tools require a call script matching the configured channel protocol');
    });
    if (result && typeof result === 'object' && 'raw' in result) return result.raw;
    const text = typeof result === 'string' ? result : result && typeof result === 'object' && 'text' in result ? String(result.text) : '';
    if (!text) throw new Error('MODEL_RESULT_MISSING');
    if (!lastText) emit(input.protocol === 'google' ? { candidates: [{ content: { role: 'model', parts: [{ text }] } }] } : { type: 'response.output_text.delta', delta: text });
    return input.protocol === 'google'
      ? { candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP' }] }
      : { output_text: text, output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }] };
  }

  if (!input.stream) {
    try { return Response.json(await execute(() => {})); }
    catch (error) { signal.throwIfAborted(); return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 502 }); }
  }
  return new Response(new ReadableStream({
    /** 将自定义脚本结果包装为既有流协议，输入流控制器，输出 SSE 字节。 */
    start(stream) {
      let sentText = false;
      /** 写入一个服务事件，输入 JSON，返回编码后的流分片。 */
      const emit = (value: unknown) => { sentText = true; stream.enqueue(encoder.encode(`data: ${JSON.stringify(value)}\n\n`)); };
      void execute(emit).then(rawValue => {
        const raw = rawValue as { output_text?: string; output?: Array<{ type: string; arguments?: string; id?: string; call_id?: string; content?: InputPart[] }>; candidates?: unknown };
        if (input.protocol === 'google') {
          if (!sentText) emit(raw);
        } else {
          const text = raw.output_text || raw.output?.flatMap(item => item.content || []).filter(part => part.type === 'output_text').map(part => part.text || '').join('');
          if (!sentText && text) emit({ type: 'response.output_text.delta', delta: text });
          for (const [index, item] of (raw.output || []).entries()) {
            emit({ type: 'response.output_item.added', item, output_index: index });
            if (item.type === 'function_call') emit({ type: 'response.function_call_arguments.delta', delta: item.arguments || '', item_id: item.id || item.call_id, output_index: index });
            emit({ type: 'response.output_item.done', item, output_index: index });
          }
          emit({ type: 'response.completed', response: raw });
        }
        stream.close();
      }).catch(error => stream.error(error));
    },
    /** 消费方取消时停止脚本，输入取消原因，返回终止状态。 */
    cancel() { controller.abort(); },
  }), { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' } });
}
