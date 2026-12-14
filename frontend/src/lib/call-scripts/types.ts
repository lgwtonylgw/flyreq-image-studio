export type ModelCapability = 'image' | 'video' | 'text' | 'audio';
export type CallScript = { id: string; name: string; description: string; logo?: string; invertInDark?: boolean; capability: ModelCapability; source: string };
export type ModelExecutionConfig = { model: string; baseUrl: string; apiKey: string; systemPrompt: string; reasoningEffort: string };
export type ModelCallUpstream = { method: string; url: string; headers?: Record<string, string>; body?: unknown; status?: number; response?: unknown; error?: string };

/** 保留调用脚本原始错误码，输入错误码，返回可被既有任务界面展示的异常。 */
export class ModelExecutionError extends Error {
  constructor(code: string) { super(code); this.name = 'ModelExecutionError'; }
}
