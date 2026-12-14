'use client';

import { useEffect, useRef, useState } from 'react';
import { useI18n } from '@/components/LanguageProvider';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { loadRemoteStorage, requestStorage, saveRemoteStorage, webdavFileUrl, type RemoteStorageConfig } from '@/lib/remote-storage';
import { importRemoteCanvasCopies, synchronizeCanvases } from '@/components/canvas/canvas-sync';

/** 编辑 WebDAV 和对象存储，输入已保存配置，返回含连接检查和冲突处理的设置界面。 */
export function RemoteStorageSettings() {
  const { t } = useI18n();
  const [config, setConfig] = useState(loadRemoteStorage);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  /** 执行存储操作并展示结果，输入操作类型，返回本次请求的完成状态。 */
  async function act(action: 'save' | 'test' | 'sync' | 'import') {
    if (busy) return;
    const request = new AbortController();
    controller.current = request;
    setBusy(true);
    setMessage('');
    setError(false);
    try {
      if (action === 'save') {
        if (config.webdav.url) webdavFileUrl(config.webdav, 'flyreq-canvases.zip');
        saveRemoteStorage(config);
        setMessage(t('remote.saved'));
      } else if (action === 'test') {
        const saved = loadRemoteStorage().webdav;
        const response = await requestStorage({ kind: 'webdav', ...saved, url: webdavFileUrl(saved, '').replace(/\/$/, '') + '/', method: 'PROPFIND' }, undefined, request.signal);
        await response.body?.cancel();
        if (!response.ok) throw new Error(`WebDAV HTTP ${response.status}`);
        setMessage(t('remote.connected'));
      } else if (action === 'sync') {
        const result = await synchronizeCanvases(request.signal);
        setMessage(t(`remote.${result}`));
      } else {
        const count = await importRemoteCanvasCopies(request.signal);
        setMessage(t('remote.imported', { count }));
      }
    } catch (error) {
      if (!request.signal.aborted) {
        setError(true);
        const message = error instanceof Error ? error.message : String(error);
        setMessage(message === 'SYNC_CONFLICT' ? t('remote.conflict') : message === 'SYNC_REVISION_REQUIRED' ? t('remote.revisionRequired') : message === 'SYNC_LOCAL_UNAVAILABLE' ? t('remote.localUnavailable') : message);
      }
    } finally { setBusy(false); controller.current = null; }
  }

  /** 更新单个存储字段，输入分组、字段和值，返回更新后的配置草稿。 */
  function field(group: keyof RemoteStorageConfig, key: string, value: string | boolean) {
    setConfig(previous => ({ ...previous, [group]: { ...previous[group], [key]: value } }));
  }

  return <section className="space-y-4 rounded-lg border border-border p-4">
    <h3 className="font-medium">{t('remote.title')}</h3>
    <p className="text-xs text-muted-foreground">{t('remote.description')}</p>
    <h4 className="text-sm font-medium">WebDAV</h4>
    <div className="grid gap-3 sm:grid-cols-2">{(['url', 'username', 'password'] as const).map(key => <label key={key} className="min-w-0 space-y-1 text-sm">{t(`remote.${key}`)}<Input type={key === 'password' ? 'password' : 'text'} autoComplete="off" value={config.webdav[key]} onChange={event => field('webdav', key, event.target.value)} /></label>)}</div>
    <div className="flex flex-wrap gap-2"><Button variant="outline" disabled={busy} onClick={() => void act('test')}>{t('remote.test')}</Button><Button variant="outline" disabled={busy} onClick={() => void act('sync')}>{t('remote.sync')}</Button><Button variant="outline" disabled={busy} onClick={() => void act('import')}>{t('remote.importCopies')}</Button></div>
    <h4 className="text-sm font-medium">{t('remote.s3')}</h4>
    <div className="grid gap-3 sm:grid-cols-2">{(['endpoint', 'region', 'bucket', 'accessKeyId', 'secretAccessKey', 'publicBaseUrl'] as const).map(key => <label key={key} className="min-w-0 space-y-1 text-sm">{t(`remote.${key}`)}<Input type={key === 'secretAccessKey' ? 'password' : 'text'} autoComplete="off" value={config.s3[key]} onChange={event => field('s3', key, event.target.value)} /></label>)}</div>
    <label className="flex items-center gap-2 text-sm"><Switch checked={config.s3.forcePathStyle} onCheckedChange={value => field('s3', 'forcePathStyle', value)} />{t('remote.pathStyle')}</label>
    {message && <p role="status" className={`break-words text-sm ${error ? 'text-destructive' : 'text-muted-foreground'}`}>{message}</p>}
    <div className="flex flex-wrap gap-2"><Button disabled={busy} onClick={() => void act('save')}>{t('common.save')}</Button>{busy && <Button variant="outline" onClick={() => controller.current?.abort()}>{t('common.cancel')}</Button>}</div>
  </section>;
}
