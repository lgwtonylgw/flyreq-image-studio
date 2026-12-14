'use client';

import { useEffect, useEffectEvent } from 'react';

/** 连接明确启用的本地 MCP 服务，输入活动画布与工具执行器，无返回值。 */
export function useLocalCanvasMcp(active: boolean, projectId: string, execute: (name: string, args: Record<string, unknown>) => Promise<unknown>) {
  const call = useEffectEvent(async (socket: WebSocket, message: MessageEvent<string>) => {
    const request = JSON.parse(message.data) as { id?: string; projectId?: string; name?: string; args?: Record<string, unknown> };
    if (!request.id || typeof request.name !== 'string' || !request.args) return;
    if (!active || request.projectId !== projectId) {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'result', id: request.id, error: 'The active canvas has changed.' }));
      return;
    }
    let result: unknown;
    let error: string | undefined;
    try { result = await execute(request.name, request.args); }
    catch (reason) { error = reason instanceof Error ? reason.message : String(reason); }
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'result', id: request.id, result, error }));
  });
  useEffect(() => {
    if (!active || !['127.0.0.1', 'localhost', '[::1]'].includes(window.location.hostname)) return;
    const controller = new AbortController();
    let socket: WebSocket | undefined;
    let reconnect: number | undefined;
    /** 检查服务状态后绑定当前画布，无输入，无返回值。 */
    async function connect() {
      try {
        const response = await fetch('/api/flyreq/mcp/status', { signal: controller.signal, cache: 'no-store' });
        if (!response.ok || controller.signal.aborted) return;
        const url = new URL('/api/flyreq/mcp/browser', window.location.origin);
        url.protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const connection = new WebSocket(url);
        socket = connection;
        connection.onopen = () => connection.send(JSON.stringify({ type: 'ready', projectId }));
        connection.onmessage = event => { void call(connection, event).catch(() => connection.close(1003)); };
        connection.onclose = () => {
          if (!controller.signal.aborted) reconnect = window.setTimeout(() => void connect(), 2000);
        };
      } catch { /* 服务重启和关闭页面时保持画布正常可用。 */ }
    }
    void connect();
    return () => {
      controller.abort();
      window.clearTimeout(reconnect);
      socket?.close();
    };
  }, [active, projectId]);
}
