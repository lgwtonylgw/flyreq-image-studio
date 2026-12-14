import { LOCAL_STORAGE_KEYS } from './storage-contract';

export type CallStat = { model: string; capability: 'text' | 'audio' | 'image' | 'video'; at: number; duration?: number; status: 'ok' | 'failed' | 'cancelled' | 'running'; input?: number; output?: number };
export const CALL_STATS_UPDATED = 'flyreq-model-call-stats-updated';

/** 读取浏览器调用记录，无参数，返回从新到旧的统计。 */
export function readCallStats(): CallStat[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(LOCAL_STORAGE_KEYS.modelCallStats) || '[]');
    return Array.isArray(parsed) ? parsed.filter(item => item && typeof item.at === 'number' && typeof item.model === 'string') : [];
  } catch { return []; }
}

/** 保存脱敏调用摘要，输入计时、状态和用量，无返回值。存储失败不影响模型结果。 */
export function recordCallStat(stat: CallStat) {
  try {
    localStorage.setItem(LOCAL_STORAGE_KEYS.modelCallStats, JSON.stringify([stat, ...readCallStats()].slice(0, 2000)));
    window.dispatchEvent(new Event(CALL_STATS_UPDATED));
  } catch { /* 统计独立于用户请求。 */ }
}

/** 读取供应商返回的 token 数，输入 JSON 响应或事件，返回可用的两项计数。 */
function readUsage(value: unknown): Pick<CallStat, 'input' | 'output'> {
  if (!value || typeof value !== 'object') return {};
  const record = value as Record<string, unknown>;
  if (record.response) return readUsage(record.response);
  const usage = record.usage || record.usageMetadata;
  if (!usage || typeof usage !== 'object') return {};
  const fields = usage as Record<string, unknown>;
  const input = fields.input_tokens ?? fields.prompt_tokens ?? fields.promptTokenCount;
  const output = fields.output_tokens ?? fields.completion_tokens ?? fields.candidatesTokenCount;
  return {
    input: typeof input === 'number' && Number.isFinite(input) && input >= 0 ? input : undefined,
    output: typeof output === 'number' && Number.isFinite(output) && output >= 0 ? output : undefined,
  };
}

/** 跟踪文本响应，以同一数据流交付调用方。输入模型、请求及取消信号，返回响应与实测状态。 */
export async function trackTextCall(model: string, request: () => Promise<Response>, signal?: AbortSignal | null): Promise<Response> {
  const at = Date.now();
  let usage: Pick<CallStat, 'input' | 'output'> = {};
  let finished = false;
  /** 记一次网络请求结果，输入终态，无返回值。 */
  function finish(status: CallStat['status']) {
    if (finished) return;
    finished = true;
    recordCallStat({ model: model.slice(0, 180), capability: 'text', at, duration: Date.now() - at, status, ...usage });
  }
  let response: Response;
  try { response = await request(); }
  catch (error) { finish(signal?.aborted ? 'cancelled' : 'failed'); throw error; }
  if (!response.ok || !response.body) {
    finish(response.ok ? 'ok' : 'failed');
    return response;
  }
  const contentType = response.headers.get('content-type') || '';
  const sse = contentType.includes('text/event-stream');
  if (!sse && !contentType.includes('json')) {
    finish('ok');
    return response;
  }
  const decoder = new TextDecoder();
  const reader = response.body.getReader();
  let text = '';
  let oversizedJson = false;
  let upstreamFailed = false;
  const maxEventChars = 1024 * 1024;

  /** 提取统计所需的字段，输入一行 SSE 数据或完整 JSON，无返回值。 */
  function inspect(value: string) {
    if (!value || value.length > maxEventChars) return;
    try {
      const data = JSON.parse(value);
      const next = readUsage(data);
      usage = { input: next.input ?? usage.input, output: next.output ?? usage.output };
      upstreamFailed ||= Boolean(data?.error) || data?.type === 'error' || data?.type === 'response.failed';
    } catch { /* 非 JSON 事件照常交给请求方。 */ }
  }

  const body = new ReadableStream<Uint8Array>({
    /** 按下游消费节奏转发字节，输入流控制器，无返回值。 */
    async pull(controller) {
      try {
        const next = await reader.read();
        if (next.done) {
          text += decoder.decode();
          if (!oversizedJson) inspect(sse ? (text.startsWith('data:') ? text.slice(5).trim() : '') : text);
          finish(upstreamFailed ? 'failed' : 'ok');
          controller.close();
          return;
        }
        if (!oversizedJson) text += decoder.decode(next.value, { stream: true });
        if (sse) {
          const lines = text.split('\n');
          text = lines.pop() || '';
          for (const line of lines) if (line.startsWith('data:')) inspect(line.slice(5).trim());
          if (text.length > maxEventChars) text = '';
        } else if (text.length > maxEventChars) {
          text = '';
          oversizedJson = true;
        }
        controller.enqueue(next.value);
      } catch (error) {
        finish(signal?.aborted ? 'cancelled' : 'failed');
        controller.error(error);
      }
    },
    /** 下游停止读取时终止原流，输入取消原因，返回上游取消结果。 */
    cancel(reason) {
      finish(sse && !signal?.aborted && usage.output !== undefined ? 'ok' : 'cancelled');
      return reader.cancel(reason);
    },
  });
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}
