'use client';

import { Download, Link, Save, Upload } from 'lucide-react';
import { useState } from 'react';
import { uploadPublicMedia } from '@/lib/remote-storage';
import { useI18n } from '@/components/LanguageProvider';
import { Button } from '@/components/ui/button';
import { addMediaAsset } from '@/lib/asset-store';
import { getImageBlob } from '../lib/image-storage';
import { CanvasNodeType, type CanvasNodeData } from '../types';

/** 显示媒体播放器及上传、下载、存入素材库操作，输入节点及已恢复地址，返回节点内容。 */
export function CanvasMediaNode({ node, url, onUpload, onError }: {
  node: CanvasNodeData;
  url?: string;
  onUpload?: (id: string) => void;
  onError: (message: string) => void;
}) {
  const { t } = useI18n();
  const kind = node.type === CanvasNodeType.Video ? 'video' : 'audio';
  const [uploading, setUploading] = useState(false);
  const [publicUrl, setPublicUrl] = useState('');

  /** 上传到已保存的对象存储，输入节点媒体，返回可复制的公开链接。 */
  async function publish() {
    setUploading(true);
    try {
      const blob = node.metadata?.storageKey ? await getImageBlob(node.metadata.storageKey) : null;
      if (!blob) throw new Error(t('canvas.mediaUnavailable'));
      setPublicUrl(await uploadPublicMedia(blob));
    } catch (error) { onError(error instanceof Error ? error.message : String(error)); }
    finally { setUploading(false); }
  }

  /** 将当前媒体保存到素材库，输入当前节点闭包，返回异步完成状态。 */
  async function saveAsset() {
    try {
      const blob = node.metadata?.storageKey ? await getImageBlob(node.metadata.storageKey) : null;
      if (!blob) throw new Error(t('canvas.mediaUnavailable'));
      await addMediaAsset({ blob, kind, name: node.title, sourceKind: 'upload', sourceRef: node.id });
    } catch (error) {
      onError(error instanceof Error ? error.message : t('canvas.mediaUnavailable'));
    }
  }

  return <div className="flex h-full flex-col gap-2 p-2" data-canvas-no-zoom data-no-drag onPointerDown={event => event.stopPropagation()}>
    {url && (kind === 'video'
      ? <video controls preload="metadata" src={url} className="min-h-0 w-full flex-1 rounded-lg bg-black" />
      : <audio controls preload="metadata" src={url} className="my-auto w-full min-w-0" />)}
    <div className="flex flex-wrap justify-center gap-1">
      <Button size="icon-sm" variant="outline" aria-label={t('common.import')} onClick={() => onUpload?.(node.id)}><Upload className="size-4" /></Button>
      {url && <>
        <a href={url} download={node.title} className="inline-flex size-8 items-center justify-center rounded-md border border-border" aria-label={t('canvas.download')}><Download className="size-4" /></a>
        <Button size="icon-sm" variant="outline" aria-label={t('canvas.saveAsset')} onClick={() => void saveAsset()}><Save className="size-4" /></Button>
        <Button size="icon-sm" variant="outline" disabled={uploading} aria-label={t('remote.publish')} onClick={() => void publish()}><Link className="size-4" /></Button>
      </>}
    </div>
    {publicUrl && <input readOnly value={publicUrl} onFocus={event => event.target.select()} aria-label={t('remote.publicLink')} className="w-full rounded border border-border bg-background p-1 text-xs" />}
  </div>;
}
