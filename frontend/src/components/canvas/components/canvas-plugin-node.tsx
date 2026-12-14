'use client';

import { useState } from 'react';
import { useI18n } from '@/components/LanguageProvider';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { PluginBoundary, pluginPoint, type ActivePlugin, type PluginNode, type PluginNodeContext } from '@/lib/plugin-runtime';
import { canvasTheme } from '../lib/canvas-theme';
import type { CanvasConnection, CanvasNodeData, CanvasNodeMetadata } from '../types';

/** 解析可用节点扩展，输入已启用插件，返回带宿主上下文的节点定义。 */
export function getPluginNodes(plugins: ActivePlugin[]) {
  return plugins.flatMap(plugin => plugin.contributions.flatMap(contribution => {
    if (pluginPoint(contribution.point) !== 'builtin:nodes') return [];
    const node = contribution.value as PluginNode;
    if (!node || typeof node.type !== 'string' || !node.type.startsWith(plugin.record.id + ':') || typeof node.title !== 'string'
      || !Number.isFinite(node.defaultSize?.width) || !Number.isFinite(node.defaultSize?.height)) return [];
    return [{ plugin, node }];
  }));
}

/** 用上游 SDK 视图展示一个插件节点，输入节点和图快照，返回节点视图与面板。 */
export function CanvasPluginNode({ entry, data, nodes, connections, selected, scale, onChange }: {
  entry?: ReturnType<typeof getPluginNodes>[number];
  data: CanvasNodeData;
  nodes: CanvasNodeData[];
  connections: CanvasConnection[];
  selected: boolean;
  scale: number;
  onChange: (patch: Partial<CanvasNodeData>) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [interacting, setInteracting] = useState(false);
  const [toolFailed, setToolFailed] = useState(false);
  if (!entry) return <div className="p-2 text-xs text-muted-foreground">{t('plugin.missing')}</div>;
  const { plugin, node: definition } = entry;
  /** 转换宿主插件节点的类型名称，输入画布节点，返回独立副本。 */
  function toPluginNode(node: CanvasNodeData) {
    return structuredClone({ ...node, type: node.metadata?.pluginType || node.type });
  }
  /** 获取当前面板可读快照，无输入，返回节点和连线的独立副本。 */
  const snapshot = () => ({ nodes: nodes.map(toPluginNode), connections: structuredClone(connections) });
  /** 合并插件对本节点的更新，输入节点补丁，返回更新后的图快照。 */
  function apply(patch: Partial<CanvasNodeData>) {
    plugin.ctx.signal.throwIfAborted();
    onChange(patch);
    return { ...snapshot(), nodes: nodes.map(node => toPluginNode(node.id === data.id ? { ...node, ...patch, metadata: { ...node.metadata, ...patch.metadata } } : node)) };
  }
  const ctx: PluginNodeContext = {
    plugin: plugin.ctx, node: toPluginNode(data),
    scope: plugin.ctx.scope, theme: canvasTheme, scale, isSelected: selected, isGenerating: false, expanded, setExpanded,
    images: plugin.ctx.images, media: plugin.ctx.media, storage: plugin.ctx.storage,
    models: plugin.ctx.models,
    getSnapshot: snapshot, getNodes: () => nodes.map(toPluginNode), getConnections: () => structuredClone(connections),
    getNode: (id: string) => { const node = nodes.find(item => item.id === id); return node ? toPluginNode(node) : null; },
    getUpstream: () => nodes.filter(item => connections.some(edge => edge.toNodeId === data.id && edge.fromNodeId === item.id)).map(toPluginNode),
    getDownstream: () => nodes.filter(item => connections.some(edge => edge.fromNodeId === data.id && edge.toNodeId === item.id)).map(toPluginNode),
    updateMetadata: async (patch: CanvasNodeMetadata, attachments?: unknown) => {
      plugin.ctx.signal.throwIfAborted();
      if (attachments) throw new Error('Unsupported plugin node attachments');
      return apply({ metadata: { ...patch, pluginType: data.metadata?.pluginType } });
    },
    updateNode: async (patch: Partial<Pick<CanvasNodeData, 'title' | 'width' | 'height'>>) => {
      plugin.ctx.signal.throwIfAborted();
      const next: Partial<CanvasNodeData> = {};
      if (typeof patch.title === 'string') next.title = patch.title.slice(0, 512);
      if (typeof patch.width === 'number' && Number.isFinite(patch.width)) next.width = Math.max(100, Math.min(2000, patch.width));
      if (typeof patch.height === 'number' && Number.isFinite(patch.height)) next.height = Math.max(70, Math.min(2000, patch.height));
      return apply(next);
    },
    transact: async (ops: { type: string; id: string; metadata?: CanvasNodeMetadata; title?: string }[]) => {
      const patch: Partial<CanvasNodeData> = {};
      for (const op of ops) {
        if (op.type !== 'update_node' || op.id !== data.id) throw new Error('The host only supports updating the current plugin node');
        if (op.metadata) patch.metadata = { ...patch.metadata, ...op.metadata, pluginType: data.metadata?.pluginType };
        if (typeof op.title === 'string') patch.title = op.title.slice(0, 512);
      }
      return apply(patch);
    },
    openPanel: () => setOpen(true), closePanel: () => setOpen(false),
  };
  const fallback = <p className="p-2 text-sm text-destructive">{t('plugin.nodeFailed')}</p>;
  const tools = plugin.contributions.flatMap(contribution => {
    if (pluginPoint(contribution.point) !== 'builtin:node-tools') return [];
    const item = contribution.value as { resolve?: (ctx: PluginNodeContext) => { label: string; disabled?: boolean; run: () => unknown } | null };
    try {
      const action = item?.resolve?.(ctx);
      return action && typeof action.run === 'function' ? [{ ...action, id: contribution.id }] : [];
    } catch { return []; }
  });
  return <div className="flex h-full min-h-0 flex-col gap-1 p-1.5">
    <div className="flex flex-wrap gap-1">
      {definition.Panel && <Button size="sm" variant="outline" onPointerDown={event => event.stopPropagation()} onClick={() => setOpen(true)}>{t('plugin.openPanel')}</Button>}
      {definition.Content && <Button size="sm" variant="ghost" aria-pressed={interacting} onPointerDown={event => event.stopPropagation()} onClick={() => setInteracting(!interacting)}>{t('plugin.interact')}</Button>}
      {tools.map(action => <Button key={action.id} size="sm" variant="ghost" disabled={action.disabled} onPointerDown={event => event.stopPropagation()} onClick={() => {
        setToolFailed(false);
        void Promise.resolve().then(() => action.run()).catch(() => setToolFailed(true));
      }}>{action.label}</Button>)}
    </div>
    {toolFailed && fallback}
    {definition.Content && <div className="min-h-0 flex-1 overflow-auto" data-no-drag={interacting ? '' : undefined} onPointerDown={event => { if (interacting) event.stopPropagation(); }}>
      <PluginBoundary key={plugin.record.generation} fallback={fallback}><definition.Content ctx={ctx} /></PluginBoundary>
    </div>}
    {open && definition.Panel && <Dialog open onOpenChange={setOpen}>
      <DialogContent onPointerDown={event => event.stopPropagation()} className="max-h-[90dvh] overflow-auto sm:max-w-3xl">
        <DialogHeader><DialogTitle>{definition.title}</DialogTitle></DialogHeader>
        <PluginBoundary fallback={fallback}><definition.Panel ctx={ctx} onClose={() => setOpen(false)} /></PluginBoundary>
      </DialogContent>
    </Dialog>}
  </div>;
}
