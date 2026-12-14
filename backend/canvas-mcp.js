const { timingSafeEqual, randomUUID } = require('node:crypto');
const { WebSocketServer } = require('ws');
const { Server } = require('@modelcontextprotocol/sdk/server/index.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { CallToolRequestSchema, ListToolsRequestSchema } = require('@modelcontextprotocol/sdk/types.js');

const loopback = new Set(['127.0.0.1', 'localhost', '::1']);
const peers = new Map();
const sockets = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });
const properties = {
  projectId: { type: 'string', description: 'Project ID from read_canvas' },
  clientId: { type: 'string', description: 'Browser tab ID from read_canvas' },
  id: { type: 'string' }, title: { type: 'string', maxLength: 512 },
  content: { type: 'string', maxLength: 100000 }, x: { type: 'number' }, y: { type: 'number' },
  from: { type: 'string' }, to: { type: 'string' },
  type: { type: 'string', enum: ['text', 'config'] },
};

/** 创建 MCP 工具描述，输入名称、参数和字段约束，返回 JSON Schema。 */
function tool(name, description, fields, required = [], readOnly = false) {
  return {
    name, description, annotations: { readOnlyHint: readOnly, destructiveHint: false, idempotentHint: readOnly },
    inputSchema: { type: 'object', properties: Object.fromEntries(fields.map(field => [field, properties[field]])), required, additionalProperties: false },
  };
}

const tools = [
  tool('read_canvas', 'Read the active FlyReq canvas. Returns the tab and project IDs required for updates.', ['clientId'], [], true),
  tool('create_node', 'Create a text or image configuration node.', ['projectId', 'clientId', 'type', 'title', 'content', 'x', 'y'], ['projectId', 'clientId', 'type', 'content']),
  tool('update_node', 'Update the title, text, or position of a node.', ['projectId', 'clientId', 'id', 'title', 'content', 'x', 'y'], ['projectId', 'clientId', 'id']),
  tool('connect_nodes', 'Connect a resource node to another node.', ['projectId', 'clientId', 'from', 'to'], ['projectId', 'clientId', 'from', 'to']),
  tool('generate_image', 'Submit a billable image task from an existing configuration node.', ['projectId', 'clientId', 'id'], ['projectId', 'clientId', 'id']),
];

/** 校验工具参数，输入客户端传入值及工具描述，返回经校验的命名参数。 */
function validateArguments(input, schema) {
  if (input === undefined) input = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid tool arguments.');
  for (const field of schema.required) {
    if (!Object.hasOwn(input, field)) throw new Error(`Missing ${field}.`);
  }
  for (const [field, value] of Object.entries(input)) {
    const spec = Object.hasOwn(schema.properties, field) ? schema.properties[field] : null;
    if (!spec || typeof value !== spec.type) throw new Error(`Invalid ${field}.`);
    if (spec.enum && !spec.enum.includes(value)) throw new Error(`Invalid ${field}.`);
    if (spec.type === 'string' && value.length > (spec.maxLength || 512)) throw new Error(`Invalid ${field} length.`);
    if (spec.type === 'number' && !Number.isFinite(value)) throw new Error(`Invalid ${field}.`);
  }
  return input;
}

/** 检查是否为显式启用的本地服务，输入 HTTP 请求，返回令牌或空值。 */
function localToken(req) {
  const token = process.env.FLYREQ_MCP_TOKEN || '';
  if (token.length < 32 || !loopback.has(process.env.HOSTNAME || '')) return '';
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) return '';
  if (req.headers.forwarded || req.headers['x-forwarded-for'] || req.headers['x-forwarded-host']) return '';
  try {
    const host = new URL(`http://${req.headers.host}`);
    return loopback.has(host.hostname.replace(/^\[|\]$/g, '')) ? token : '';
  } catch { return ''; }
}

/** 检查浏览器来源是否严格同源，输入请求，返回来源匹配结果。 */
function localOrigin(req) {
  return req.headers.origin === `http://${req.headers.host}` || req.headers.origin === `https://${req.headers.host}`;
}

/** 将本地页面接入 MCP，输入升级请求和连接，返回是否接管该 websocket。 */
function upgradeCanvasMcp(req, socket, head) {
  if (!localToken(req) || !localOrigin(req) || peers.size >= 16) {
    socket.destroy();
    return;
  }
  sockets.handleUpgrade(req, socket, head, ws => {
    const clientId = randomUUID();
    const peer = { clientId, ws, projectId: '', activeAt: 0, pending: null };
    peers.set(clientId, peer);
    ws.on('error', () => ws.terminate());
    ws.on('message', buffer => {
      try {
        const message = JSON.parse(buffer.toString());
        if (message.type === 'ready' && typeof message.projectId === 'string' && message.projectId.length <= 100) {
          peer.projectId = message.projectId;
          peer.activeAt = Date.now();
        } else if (message.type === 'result' && peer.pending && peer.pending.id === message.id) {
          if (message.error) peer.pending.reject(new Error(String(message.error).slice(0, 512)));
          else peer.pending.resolve(message.result);
        }
      } catch { ws.close(1003); }
    });
    ws.on('close', () => {
      peers.delete(clientId);
      peer.pending?.reject(new Error('The canvas tab disconnected.'));
    });
  });
}

/** 调用当前画布工具，输入工具名称、参数和信号，返回经过页面处理的结果。 */
async function callCanvas(name, input, signal) {
  const definition = tools.find(item => item.name === name);
  if (!definition) throw new Error('Unknown canvas tool.');
  const { clientId, projectId, ...args } = validateArguments(input, definition.inputSchema);
  if (name !== 'read_canvas' && (!clientId || !projectId)) throw new Error('Call read_canvas first and pass its clientId and projectId.');
  const peer = clientId ? peers.get(clientId) : [...peers.values()].filter(item => item.projectId).sort((a, b) => b.activeAt - a.activeAt)[0];
  if (!peer?.projectId) throw new Error('Open a canvas in the local FlyReq browser first.');
  if (projectId && projectId !== peer.projectId) throw new Error('The active canvas has changed.');
  if (peer.pending) throw new Error('Another operation on this canvas is in progress.');
  const activeProjectId = peer.projectId;
  signal.throwIfAborted();
  const id = randomUUID();
  try {
    const result = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => peer.pending?.reject(new Error('The canvas did not respond in time.')), 30000);
      /** 回收超时及取消订阅，无输入，无返回值。 */
      const clean = () => { clearTimeout(timeout); signal.removeEventListener('abort', abort); };
      /** 停止等待断开的调用，无输入，无返回值。 */
      const abort = () => peer.pending?.reject(signal.reason);
      peer.pending = {
        id,
        resolve: value => { clean(); resolve(value); },
        reject: error => { clean(); reject(error); },
      };
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) { abort(); return; }
      peer.ws.send(JSON.stringify({ id, projectId: activeProjectId, name, args }), error => { if (error && peer.pending?.id === id) peer.pending.reject(error); });
    });
    return { clientId: peer.clientId, projectId: activeProjectId, result };
  } finally { peer.pending = null; }
}

/** 处理本地 MCP 状态与 Streamable HTTP 请求，输入 HTTP 对象与请求体解析器，无返回值。 */
async function handleCanvasMcp(req, res, pathname, readBody) {
  const token = localToken(req);
  res.setHeader('Cache-Control', 'no-store');
  if (!token || (req.headers.origin && !localOrigin(req))) { res.writeHead(404).end(); return; }
  if (pathname.endsWith('/status') && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ url: `http://${req.headers.host}/api/flyreq/mcp`, connected: [...peers.values()].filter(peer => peer.projectId).length }));
    return;
  }
  const authorization = String(req.headers.authorization || '');
  if (!authorization.startsWith('Bearer ')) { res.writeHead(401).end(); return; }
  const supplied = Buffer.from(authorization.slice(7));
  const expected = Buffer.from(token);
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) { res.writeHead(401).end(); return; }
  if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }).end(); return; }
  const body = await readBody(req);
  const server = new Server({ name: 'flyreq-canvas', version: '1.0.0' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
    try {
      const result = await callCanvas(params.name, params.arguments, signal);
      return { content: [{ type: 'text', text: JSON.stringify(result) }] };
    } catch (error) {
      return { isError: true, content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }] };
    }
  });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.once('close', () => { void server.close(); });
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
}

module.exports = { upgradeCanvasMcp, handleCanvasMcp };
