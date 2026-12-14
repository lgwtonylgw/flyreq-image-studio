'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/components/LanguageProvider';
import { fetchPluginMarket, installMarketPlugin, installPluginArchive, latestPluginVersion, listInstalledPlugins, PLUGIN_CHANGED, setPluginEnabled, uninstallPlugin, type MarketEntry } from '@/lib/plugin-packages';
import { PluginBoundary, pluginPoint, useActivePlugins, type PluginSettings } from '@/lib/plugin-runtime';
import { gt, valid } from 'semver';

/** 管理市场和本地插件包，无参数，返回安装、更新、启停和卸载控件。 */
export function PluginMarket() {
  const { t } = useI18n();
  const [market, setMarket] = useState<MarketEntry[]>([]);
  const [installed, setInstalled] = useState<ReturnType<typeof listInstalledPlugins>>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const runtimes = useActivePlugins();
  useEffect(() => {
    /** 读取安装快照，无参数，无返回值。 */
    const refresh = () => setInstalled(listInstalledPlugins());
    const frame = requestAnimationFrame(refresh);
    window.addEventListener(PLUGIN_CHANGED, refresh);
    window.addEventListener('storage', refresh);
    return () => { cancelAnimationFrame(frame); window.removeEventListener(PLUGIN_CHANGED, refresh); window.removeEventListener('storage', refresh); };
  }, []);
  /** 执行市场变更，输入操作，返回完成状态并报告失败。 */
  async function run(action: () => unknown) {
    setError('');
    setBusy(true);
    try { await action(); }
    catch (reason) {
      const detail = reason instanceof Error ? reason.message : String(reason);
      setError(detail === 'PLUGIN_WORKER' ? t('plugin.worker') : t('plugin.failed', { error: detail }));
    } finally { setBusy(false); }
  }
  return <section className="space-y-3 rounded-lg border border-border p-3 sm:p-4">
    <h3 className="font-semibold">{t('plugin.title')}</h3>
    <p className="text-xs text-muted-foreground">{t('plugin.supported')} {t('plugin.trust')}</p>
    <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => setMarket(await fetchPluginMarket()))}>{t('plugin.refresh')}</Button>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => input.current?.click()}>{t('plugin.upload')}</Button>
      <input ref={input} type="file" accept=".tgz,.tar.gz" hidden onChange={event => {
        const file = event.target.files?.[0];
        if (file) void run(() => installPluginArchive(file));
        event.target.value = '';
      }} />
    </div>
    {error && <p role="alert" className="break-words text-sm text-destructive">{error}</p>}
    {installed.map(item => {
      const runtime = runtimes.find(entry => entry.record.generation === item.generation);
      const marketEntry = market.find(entry => entry.name === item.name);
      const version = marketEntry ? latestPluginVersion(marketEntry) : undefined;
      const canUpdate = version && (valid(item.version) ? gt(version, item.version) : version !== item.version);
      return <div key={item.id} className="space-y-2 rounded-md border border-border p-2">
        <div className="flex flex-wrap items-center gap-2 text-sm"><span className="break-all font-medium">{item.title}</span><span className="text-muted-foreground">v{item.version} · {t(item.enabled ? 'plugin.active' : 'plugin.inactive')}</span></div>
        {runtime?.error && <p className="break-words text-xs text-destructive">{runtime.error === 'PLUGIN_WORKER' ? t('plugin.worker') : t('plugin.failed', { error: runtime.error })}</p>}
        {!!runtime?.unsupported.length && <p className="break-words text-xs text-muted-foreground">{t('plugin.partial', { points: runtime.unsupported.join(', ') })}</p>}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(() => setPluginEnabled(item.id, !item.enabled))}>{t(item.enabled ? 'plugin.disable' : 'plugin.enable')}</Button>
          {marketEntry && version && canUpdate && <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(() => installMarketPlugin(marketEntry, version))}>{t('plugin.update')} {version}</Button>}
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(() => uninstallPlugin(item.id))}>{t('plugin.remove')}</Button>
        </div>
        {runtime?.contributions.filter(contribution => pluginPoint(contribution.point) === 'builtin:settings').map(contribution => {
          const view = contribution.value as PluginSettings;
          if (!view?.Content) return null;
          return <details key={contribution.id} className="rounded border border-border p-2">
            <summary className="cursor-pointer text-sm">{view.title}</summary>
            <PluginBoundary fallback={<p className="text-sm text-destructive">{t('plugin.nodeFailed')}</p>}><view.Content ctx={runtime.ctx} /></PluginBoundary>
          </details>;
        })}
      </div>;
    })}
    {market.filter(item => !installed.some(record => record.name === item.name)).map(item => {
      const version = latestPluginVersion(item);
      if (!version) return null;
      return <div key={item.name} className="flex flex-wrap items-start justify-between gap-2 rounded-md border border-border p-2">
        <div className="min-w-0 flex-1"><p className="break-words text-sm font-medium">{item.title} <span className="text-xs text-muted-foreground">v{version}</span></p><p className="break-words text-xs text-muted-foreground">{item.description}</p></div>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(() => installMarketPlugin(item, version))}>{t('plugin.install')}</Button>
      </div>;
    })}
  </section>;
}
