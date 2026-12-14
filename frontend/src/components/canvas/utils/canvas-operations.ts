import { nanoid } from 'nanoid';
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from '../types';

/** 根据选中节点递归展开组成员，输入节点及选中 ID，返回去重后的 ID。 */
export function expandCanvasSelection(nodes: CanvasNodeData[], ids: string[]): string[] {
  const selected = new Set(ids);
  let previousSize = -1;
  while (previousSize !== selected.size) {
    previousSize = selected.size;
    for (const node of nodes) {
      if (node.metadata?.groupId && selected.has(node.metadata.groupId)) selected.add(node.id);
    }
  }
  return [...selected];
}

/** 克隆节点及内部连线，输入子图和位移，返回重新编号且移除运行中任务的副本。 */
export function cloneCanvasSelection(nodes: CanvasNodeData[], connections: CanvasConnection[], offset = 32) {
  const ids = new Map(nodes.map(node => [node.id, nanoid()]));
  const clonedNodes = nodes.map(source => {
    const node = structuredClone(source);
    node.id = ids.get(source.id)!;
    node.position = { x: node.position.x + offset, y: node.position.y + offset };
    const metadata = node.metadata;
    if (metadata) {
      metadata.groupId = ids.get(metadata.groupId || '');
      metadata.batchRootId = ids.get(metadata.batchRootId || '');
      metadata.batchChildIds = metadata.batchChildIds?.map(id => ids.get(id)).filter((id): id is string => Boolean(id));
      metadata.primaryImageId = ids.get(metadata.primaryImageId || '');
      metadata.composerContent = metadata.composerContent?.replace(/@\[node:([^\]]+)\]/g, (token, id: string) => ids.has(id) ? `@[node:${ids.get(id)}]` : token);
      delete metadata.generationTaskId;
      delete metadata.generationStartedAt;
      delete metadata.streamPreview;
      delete metadata.isStreaming;
      if (['loading', 'submitting', 'queued', 'processing'].includes(metadata.status || '')) metadata.status = 'idle';
    }
    return node;
  });
  return {
    nodes: clonedNodes,
    connections: connections.filter(edge => ids.has(edge.fromNodeId) && ids.has(edge.toNodeId)).map(edge => ({
      id: nanoid(), fromNodeId: ids.get(edge.fromNodeId)!, toNodeId: ids.get(edge.toNodeId)!,
    })),
  };
}

/** 将同层选中节点归组，输入全部节点和 ID，返回含边界组的新节点数组及组 ID。 */
export function groupCanvasNodes(nodes: CanvasNodeData[], ids: string[], title: string) {
  const candidates = new Set(ids);
  // 已选父组包含的后代保持原层级，只有最外层节点进入新组。
  const selected = nodes.filter(node => {
    if (!candidates.has(node.id)) return false;
    const visited = new Set([node.id]);
    let parent = node.metadata?.groupId;
    while (parent && !visited.has(parent)) {
      if (candidates.has(parent)) return false;
      visited.add(parent);
      parent = nodes.find(item => item.id === parent)?.metadata?.groupId;
    }
    return true;
  });
  if (selected.length < 2) return null;
  const groupId = nanoid();
  const x = Math.min(...selected.map(node => node.position.x)) - 24;
  const y = Math.min(...selected.map(node => node.position.y)) - 48;
  const right = Math.max(...selected.map(node => node.position.x + node.width)) + 24;
  const bottom = Math.max(...selected.map(node => node.position.y + node.height)) + 24;
  const group: CanvasNodeData = { id: groupId, type: CanvasNodeType.Group, title, position: { x, y }, width: right - x, height: bottom - y };
  const selectedIds = new Set(selected.map(node => node.id));
  return { groupId, nodes: [group, ...nodes.map(node => selectedIds.has(node.id) ? { ...node, metadata: { ...node.metadata, groupId } } : node)] };
}
