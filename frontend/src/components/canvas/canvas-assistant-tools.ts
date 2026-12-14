import type { CanvasAssistantTool } from './canvas-assistant-client';

/** 工具参数均由执行器复核，模型只获得轻量节点元数据与已选图片。 */
export const CANVAS_ASSISTANT_TOOLS: CanvasAssistantTool[] = [
  { name: 'read_canvas', description: 'Read nodes, connections and selection from the current canvas.', parameters: { type: 'object', properties: {} } },
  { name: 'create_node', description: 'Create a text or image-generation configuration node. Generation requires a separate generate_image call.', parameters: { type: 'object', properties: { type: { type: 'string', enum: ['text', 'config'] }, title: { type: 'string' }, content: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' } }, required: ['type', 'content'] } },
  { name: 'update_node', description: 'Update title, text/prompt or position of an existing node.', parameters: { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string' }, content: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' } }, required: ['id'] } },
  { name: 'delete_nodes', description: 'Delete nodes explicitly requested by the user.', parameters: { type: 'object', properties: { ids: { type: 'array', items: { type: 'string' } } }, required: ['ids'] } },
  { name: 'connect_nodes', description: 'Connect an upstream resource node to a downstream generation node.', parameters: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } }, required: ['from', 'to'] } },
  { name: 'generate_image', description: 'Generate images using an existing config node and the configured model. This submits a billable generation task.', parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
];
