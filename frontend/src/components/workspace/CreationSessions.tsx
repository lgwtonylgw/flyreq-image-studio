'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/components/LanguageProvider';
import { LOCAL_STORAGE_KEYS } from '@/lib/storage-contract';
import { generateModelId } from '@/lib/flyreq-models';
import { getImageSrc, type StoredJob } from '@/lib/job-store';
import type { StoredVideoJob } from '@/lib/video-job-store';
import { addImagePayloadToAssets, applyImagePayloadAsReference, downloadImagePayload, type ImageActionPayload } from '@/lib/image-actions';
import { addMediaAsset } from '@/lib/asset-store';

type Session = { id: string; title: string };
type SessionState = { sessions: Session[]; active: string };
const initial: SessionState = { sessions: [], active: '' };

/** 管理本地创作会话，无输入，返回当前会话、列表和持久化更新函数。 */
export function useCreationSessions() {
  const [state, setState] = useState(initial);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      try {
        const parsed = JSON.parse(localStorage.getItem(LOCAL_STORAGE_KEYS.creationSessions) || 'null') as SessionState | null;
        if (parsed && Array.isArray(parsed.sessions)) {
          const sessions = parsed.sessions.filter(item => item && typeof item.id === 'string' && typeof item.title === 'string');
          setState({ sessions, active: sessions.some(item => item.id === parsed.active) ? parsed.active : '' });
        }
      } catch { /* 读取失败时仍可访问既有任务历史。 */ }
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  /** 保存列表和选中的会话，输入新快照，返回保存后的状态。 */
  function save(next: SessionState) {
    localStorage.setItem(LOCAL_STORAGE_KEYS.creationSessions, JSON.stringify(next));
    setState(next);
  }
  return { ...state, save };
}

/** 编辑和切换创作会话，输入状态、当前模式及回调，返回创作工具栏。 */
export function CreationSessionBar({ state, mode, onMode, onError }: {
  state: ReturnType<typeof useCreationSessions>;
  mode: 'image-generation' | 'video-generation';
  onMode: (mode: 'image-generation' | 'video-generation') => void;
  onError: (message: string) => void;
}) {
  const { t } = useI18n();
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState('');
  const current = state.sessions.find(item => item.id === state.active);
  /** 提交会话操作，输入新列表和当前标识，保存失败时返回原设置。 */
  function update(next: SessionState) {
    try { state.save(next); setRenaming(false); }
    catch { onError(t('creation.saveFailed')); }
  }
  return <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card p-2">
    <select className="max-w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm" aria-label={t('creation.sessions')} value={state.active} onChange={event => update({ sessions: state.sessions, active: event.target.value })}>
      <option value="">{t('creation.all')}</option>
      {state.sessions.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
    </select>
    <Button size="sm" variant="outline" onClick={() => {
      const session = { id: generateModelId('creation'), title: t('creation.untitled', { number: state.sessions.length + 1 }) };
      update({ sessions: [session, ...state.sessions], active: session.id });
    }}>{t('creation.new')}</Button>
    {current && <Button size="sm" variant="ghost" onClick={() => { setTitle(current.title); setRenaming(true); }}>{t('canvas.projects.rename')}</Button>}
    {current && <Button size="sm" variant="ghost" onClick={() => update({ sessions: state.sessions.filter(item => item.id !== current.id), active: '' })}>{t('creation.remove')}</Button>}
    {renaming && current && <form className="flex min-w-0 flex-wrap gap-2" onSubmit={event => {
      event.preventDefault();
      if (title.trim()) update({ sessions: state.sessions.map(item => item.id === current.id ? { ...item, title: title.trim() } : item), active: current.id });
    }}>
      <Input className="w-40" value={title} onChange={event => setTitle(event.target.value)} aria-label={t('creation.sessions')} maxLength={120} />
      <Button type="submit" size="sm" disabled={!title.trim()}>{t('common.save')}</Button>
      <Button type="button" size="sm" variant="ghost" onClick={() => setRenaming(false)}>{t('common.cancel')}</Button>
    </form>}
    <div className="flex flex-wrap gap-1 sm:ml-auto">
      <Button size="sm" variant={mode === 'image-generation' ? 'secondary' : 'ghost'} onClick={() => onMode('image-generation')}>{t('tabs.imageGeneration')}</Button>
      <Button size="sm" variant={mode === 'video-generation' ? 'secondary' : 'ghost'} onClick={() => onMode('video-generation')}>{t('tabs.videoGeneration')}</Button>
    </div>
  </div>;
}

/** 显示同一创作会话的两类结果，输入任务记录及通知回调，返回混合历史。 */
export function CreationTimeline({ images, videos, notify }: { images: StoredJob[]; videos: StoredVideoJob[]; notify: (message: string, type: 'success' | 'error' | 'info') => void }) {
  const { t, locale } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const [limit, setLimit] = useState(15);
  /** 执行结果操作，输入异步回调，返回完成状态且报告异常。 */
  async function run(action: () => Promise<unknown>, saved = false) {
    try { await action(); if (saved) notify(t('creation.savedAsset'), 'success'); }
    catch (error) { notify(error instanceof Error ? error.message : String(error), 'error'); }
  }
  const entries = [...images.map(job => ({ kind: 'image' as const, job, date: job.created_at })), ...videos.map(job => ({ kind: 'video' as const, job, date: job.createdAt }))]
    .sort((left, right) => right.date.localeCompare(left.date));
  return <details className="mb-3 rounded-lg border border-border bg-card p-3" onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary className="cursor-pointer text-sm font-medium">{t('creation.timeline', { count: entries.length })}</summary>
    {expanded && <div className="mt-2 max-h-[45dvh] space-y-3 overflow-y-auto pr-1">
      {entries.slice(0, limit).map(entry => {
        const job = entry.job;
        const status = job.status === 'completed' ? 'completed' : job.status === 'failed' ? 'failed' : job.status === 'cancelled' ? 'cancelled' : 'running';
        return <article key={`${entry.kind}:${job.id}`} className="min-w-0 rounded-lg border border-border p-2">
          <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
            <span>{t(entry.kind === 'image' ? 'tabs.imageGeneration' : 'tabs.videoGeneration')}</span>
            <span>{t(`creation.${status}`)}</span>
            <time dateTime={entry.date}>{new Date(entry.date).toLocaleString(locale)}</time>
          </div>
          <p className="my-1 whitespace-pre-wrap break-words text-sm">{job.effectivePrompt || job.prompt}</p>
          {job.error && status === 'failed' && <p className="break-words text-xs text-destructive">{job.error}</p>}
          {entry.kind === 'image' && entry.job.status === 'completed' && (entry.job.images || (entry.job.imageData ? [entry.job.imageData] : [])).map((imageRef, index) => {
            const src = entry.job.blobUrls?.[index] || getImageSrc(imageRef);
            const payload: ImageActionPayload = { src, storedRef: { jobId: job.id, imageRef, imageIndex: index }, sourceKind: entry.job.mode, sourceRef: job.id, prompt: job.prompt };
            return <div key={index} className="mt-2 flex flex-wrap items-center gap-2">
              {src && <a href={src} target="_blank" rel="noreferrer"><img src={src} alt={job.prompt} loading="lazy" className="max-h-36 max-w-40 rounded object-contain" /></a>}
              <Button size="sm" variant="outline" onClick={() => void run(() => downloadImagePayload(payload))}>{t('canvas.download')}</Button>
              <Button size="sm" variant="outline" onClick={() => void run(() => addImagePayloadToAssets(payload), true)}>{t('canvas.saveAsset')}</Button>
              <Button size="sm" variant="outline" onClick={() => void run(() => applyImagePayloadAsReference(payload))}>{t('creation.reference')}</Button>
            </div>;
          })}
          {entry.kind === 'video' && entry.job.status === 'completed' && (entry.job.videoUrl || entry.job.videoSourceUrl) && <div className="mt-2 space-y-2">
            <video src={entry.job.videoUrl || entry.job.videoSourceUrl} controls preload="none" className="max-h-52 max-w-full rounded bg-black" />
            <div className="flex flex-wrap gap-2">
              <a className="rounded-md border border-input px-3 py-1.5 text-sm" href={entry.job.videoUrl || entry.job.videoSourceUrl} download={job.id + '.mp4'}>{t('canvas.download')}</a>
              <Button size="sm" variant="outline" onClick={() => void run(async () => {
                const response = await fetch((entry.job.videoUrl || entry.job.videoSourceUrl)!);
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                await addMediaAsset({ blob: await response.blob(), kind: 'video', name: job.prompt.slice(0, 80), sourceKind: 'video-generation', sourceRef: job.id });
              }, true)}>{t('canvas.saveAsset')}</Button>
            </div>
          </div>}
        </article>;
      })}
      {limit < entries.length && <Button size="sm" variant="outline" onClick={() => setLimit(limit + 15)}>{t('creation.more')}</Button>}
    </div>}
  </details>;
}
