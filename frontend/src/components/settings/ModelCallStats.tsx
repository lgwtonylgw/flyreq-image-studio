'use client';

import { useEffect, useState } from 'react';
import { useI18n } from '@/components/LanguageProvider';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { CALL_STATS_UPDATED, readCallStats, type CallStat } from '@/lib/model-call-stats';
import type { StoredJob } from '@/lib/job-store';
import type { StoredVideoJob } from '@/lib/video-job-store';

const capabilities = ['image', 'video', 'text', 'audio'] as const;

/** 将任务历史转换成统计记录，输入图片和视频任务，返回任务状态和时间。 */
function summarizeJobs(images: StoredJob[], videos: StoredVideoJob[]): CallStat[] {
  return [
    ...images.map((job): CallStat => ({
      model: job.remoteModelId || job.model, capability: 'image', at: Date.parse(job.created_at),
      duration: job.completed_at ? Math.max(0, Date.parse(job.completed_at) - Date.parse(job.created_at)) : undefined,
      status: job.status === 'completed' ? 'ok' : job.status === 'failed' ? 'failed' : 'running',
    })),
    ...videos.map((job): CallStat => ({
      model: job.apiModelId || job.modelName || job.modelId, capability: 'video', at: Date.parse(job.createdAt), duration: job.durationMs,
      status: job.status === 'completed' ? 'ok' : job.status === 'failed' ? 'failed' : job.status === 'cancelled' ? 'cancelled' : 'running',
    })),
  ];
}

/** 展示本地任务和文本语音调用统计，输入任务列表，返回可筛选概览与明细。 */
export function ModelCallStats({ images, videos }: { images: StoredJob[]; videos: StoredVideoJob[] }) {
  const { t, locale } = useI18n();
  const [calls, setCalls] = useState<CallStat[]>([]);
  const [capability, setCapability] = useState('all');
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('all');
  const [limit, setLimit] = useState(30);
  useEffect(() => {
    /** 从本地重新读取调用摘要，无输入，无返回值。 */
    const refresh = () => setCalls(readCallStats());
    const frame = requestAnimationFrame(refresh);
    window.addEventListener(CALL_STATS_UPDATED, refresh);
    window.addEventListener('storage', refresh);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener(CALL_STATS_UPDATED, refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);
  const records = [...calls, ...summarizeJobs(images, videos)].filter(call =>
    (capability === 'all' || call.capability === capability)
    && (status === 'all' || call.status === status)
    && call.model.toLowerCase().includes(query.trim().toLowerCase()),
  ).sort((left, right) => right.at - left.at);
  const completed = records.filter(call => call.status === 'ok').length;
  const durations = records.flatMap(call => call.duration !== undefined && Number.isFinite(call.duration) ? [call.duration] : []);
  const totals = records.reduce((total, call) => ({
    input: (total.input === undefined && call.input === undefined) ? undefined : (total.input || 0) + (call.input || 0),
    output: (total.output === undefined && call.output === undefined) ? undefined : (total.output || 0) + (call.output || 0),
  }), {} as Pick<CallStat, 'input' | 'output'>);
  const fmt = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  return <section className="space-y-4 rounded-lg border border-border p-3 sm:p-4">
    <div><h3 className="font-semibold">{t('callStats.title')}</h3><p className="text-xs text-muted-foreground">{t('callStats.scope')}</p></div>
    <div className="flex flex-wrap gap-2">
      <select aria-label={t('callStats.type')} value={capability} onChange={event => { setCapability(event.target.value); setLimit(30); }} className="max-w-full rounded-md border border-input bg-background px-2 text-sm">
        <option value="all">{t('callStats.allTypes')}</option>
        {capabilities.map(item => <option key={item} value={item}>{t(`callStats.${item}`)}</option>)}
      </select>
      <select aria-label={t('callStats.status')} value={status} onChange={event => { setStatus(event.target.value); setLimit(30); }} className="max-w-full rounded-md border border-input bg-background px-2 text-sm">
        <option value="all">{t('callStats.allStatuses')}</option>
        {(['ok', 'failed', 'cancelled', 'running'] as const).map(item => <option key={item} value={item}>{t(`callStats.${item}`)}</option>)}
      </select>
      <Input value={query} onChange={event => { setQuery(event.target.value); setLimit(30); }} placeholder={t('callStats.search')} className="max-w-56" />
    </div>
    <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
      <div><dt className="text-muted-foreground">{t('callStats.count')}</dt><dd>{fmt.format(records.length)}</dd></div>
      <div><dt className="text-muted-foreground">{t('callStats.ok')}</dt><dd>{fmt.format(completed)}</dd></div>
      <div><dt className="text-muted-foreground">{t('callStats.average')}</dt><dd>{durations.length ? fmt.format(durations.reduce((sum, value) => sum + value, 0) / durations.length / 1000) : '—'}</dd></div>
      <div><dt className="text-muted-foreground">{t('callStats.tokens')}</dt><dd>{totals.input === undefined ? '—' : fmt.format(totals.input)} / {totals.output === undefined ? '—' : fmt.format(totals.output)}</dd></div>
    </dl>
    <ul className="divide-y divide-border rounded-md border border-border">
      {records.slice(0, limit).map((call, index) => <li key={`${call.at}:${index}`} className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2 p-2 text-sm">
        <div className="min-w-0"><p className="break-all font-medium">{call.model}</p><p className="text-xs text-muted-foreground">{t(`callStats.${call.capability}`)} · {new Date(call.at).toLocaleString(locale)}</p></div>
        <div className="text-right"><p>{t(`callStats.${call.status}`)}</p><p className="text-xs text-muted-foreground">{call.duration !== undefined && Number.isFinite(call.duration) ? `${fmt.format(call.duration / 1000)} s` : '—'}</p></div>
      </li>)}
      {!records.length && <li className="p-3 text-sm text-muted-foreground">{t('callStats.empty')}</li>}
    </ul>
    {limit < records.length && <Button variant="outline" size="sm" onClick={() => setLimit(limit + 30)}>{t('creation.more')}</Button>}
  </section>;
}
