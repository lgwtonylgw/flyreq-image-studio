'use client';

import { useEffect, useState } from 'react';
import { nanoid } from 'nanoid';
import { useI18n } from '@/components/LanguageProvider';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { getPromptSourceCache, getPromptSourceLabel, listPromptSources, loadPromptSourcePreferences, PROMPT_SOURCES_UPDATED_EVENT, refreshPromptSource, savePromptSourcePreferences, type PromptDataSource, type PromptSourceCache } from '@/lib/prompt-gallery-data';

/** 管理内置及标准 JSON 来源，输入保存的来源配置，返回独立刷新、缓存状态及编辑表单。 */
export function PromptSourceSettings() {
  const { t, locale } = useI18n();
  const [preferences, setPreferences] = useState(loadPromptSourcePreferences);
  const [sources, setSources] = useState(listPromptSources);
  const [status, setStatus] = useState<Record<string, PromptSourceCache | null>>({});
  const [editing, setEditing] = useState<PromptDataSource | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    void Promise.all(sources.map(async source => [source.name, await getPromptSourceCache(source.name)] as const)).then(entries => { if (live) setStatus(Object.fromEntries(entries)); }).catch(error => { if (live) setError(String(error)); });
    return () => { live = false; };
  }, [sources]);

  /** 保存来源草稿，输入配置，输出保存结果，失败时保留表单。 */
  function save(next: typeof preferences): boolean {
    try {
      savePromptSourcePreferences(next);
      setPreferences(next);
      setSources(listPromptSources());
      setError('');
      return true;
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); return false; }
  }

  /** 单独刷新来源并通知已打开列表，输入来源，返回完成状态。 */
  async function refresh(source: PromptDataSource) {
    setBusy(source.name);
    try {
      const result = await refreshPromptSource(source, true);
      setStatus(previous => ({ ...previous, [source.name]: result }));
      window.dispatchEvent(new Event(PROMPT_SOURCES_UPDATED_EVENT));
    } catch (error) { setError(String(error)); }
    finally { setBusy(null); }
  }

  /** 校验并保存标准 JSON 地址，输入编辑草稿，返回更新后的来源列表。 */
  function saveEditing() {
    if (!editing) return;
    try {
      const url = new URL(editing.url);
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error(t('sources.invalidUrl'));
      const next = { ...editing, label: editing.label?.trim(), url: url.href, sourceUrl: url.href };
      const custom = preferences.custom.some(item => item.name === next.name) ? preferences.custom.map(item => item.name === next.name ? next : item) : [...preferences.custom, next];
      if (save({ ...preferences, custom })) setEditing(null);
    } catch (error) { setError(String(error)); }
  }

  return <section className="space-y-3 rounded-lg border border-border p-4">
    <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-medium">{t('sources.title')}</h3><Button size="sm" variant="outline" onClick={() => setEditing({ name: `custom-${nanoid()}`, type: 'standard-json', url: '', sourceUrl: '' })}>{t('sources.add')}</Button></div>
    <p className="text-xs text-muted-foreground">{t('sources.description')}</p>
    <label className="flex flex-wrap items-center gap-2 text-sm">{t('sources.interval')}<Input type="number" min="1" className="w-24" value={preferences.intervalHours} onChange={event => { const hours = Number(event.target.value); if (Number.isFinite(hours) && hours >= 1) save({ ...preferences, intervalHours: hours }); }} /></label>
    <div className="space-y-2">{sources.map(source => <div key={source.name} className="flex flex-wrap items-center gap-2 rounded-lg border border-border p-2">
      <Switch aria-label={source.label || getPromptSourceLabel(source.sourceUrl)} checked={!preferences.disabled.includes(source.name)} onCheckedChange={checked => save({ ...preferences, disabled: checked ? preferences.disabled.filter(name => name !== source.name) : [...preferences.disabled, source.name] })} />
      <div className="min-w-0 flex-1"><p className="break-all text-xs font-medium">{source.label || getPromptSourceLabel(source.sourceUrl)}</p><p className="text-xs text-muted-foreground">{status[source.name]?.prompts.length || 0} · {status[source.name]?.updatedAt ? new Date(status[source.name]!.updatedAt).toLocaleString(locale) : t('sources.never')}</p>{status[source.name]?.error && <p className="break-all text-xs text-destructive">{status[source.name]?.error}</p>}</div>
      <Button size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => void refresh(source)}>{busy === source.name ? t('common.loading') : t('storage.refresh')}</Button>
      {preferences.custom.some(item => item.name === source.name) && <><Button size="sm" variant="ghost" onClick={() => setEditing({ ...source })}>{t('sources.edit')}</Button><Button size="sm" variant="ghost" onClick={() => save({ ...preferences, custom: preferences.custom.filter(item => item.name !== source.name), disabled: preferences.disabled.filter(name => name !== source.name) })}>{t('common.delete')}</Button></>}
    </div>)}</div>
    {editing && <div className="space-y-2 rounded-lg border border-border p-3">
      <Input value={editing.label || ''} onChange={event => setEditing({ ...editing, label: event.target.value })} aria-label={t('sources.name')} placeholder={t('sources.name')} />
      <Input value={editing.url} onChange={event => setEditing({ ...editing, url: event.target.value })} aria-label={t('sources.url')} placeholder={t('sources.url')} />
      <p className="text-xs text-muted-foreground">{t('sources.schema')}</p>
      <div className="flex gap-2"><Button size="sm" onClick={saveEditing} disabled={!editing.url.trim()}>{t('common.save')}</Button><Button size="sm" variant="outline" onClick={() => setEditing(null)}>{t('common.cancel')}</Button></div>
    </div>}
    {error && <p role="alert" className="break-words text-sm text-destructive">{error}</p>}
  </section>;
}
