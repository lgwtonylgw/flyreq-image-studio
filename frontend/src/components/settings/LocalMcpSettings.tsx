'use client';

import { useEffect, useState } from 'react';
import { useI18n } from '@/components/LanguageProvider';
import { Button } from '@/components/ui/button';

/** 展示本地 MCP 接入状态，无输入，返回配置复制入口。 */
export function LocalMcpSettings() {
  const { t } = useI18n();
  const [state, setState] = useState<{ url: string; connected: number } | null>(null);
  const [revision, setRevision] = useState(0);
  const [copyStatus, setCopyStatus] = useState<'copied' | 'copyFailed' | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void fetch('/api/flyreq/mcp/status', { cache: 'no-store', signal: controller.signal })
      .then(response => response.ok ? response.json() : null)
      .then(value => { if (!controller.signal.aborted) setState(value); })
      .catch(() => { if (!controller.signal.aborted) setState(null); });
    return () => controller.abort();
  }, [revision]);
  const config = state ? `[mcp_servers.flyreq_canvas]\nurl = ${JSON.stringify(state.url)}\nbearer_token_env_var = "FLYREQ_MCP_TOKEN"` : '';
  return <section className="space-y-3 rounded-lg border border-border p-3 sm:p-4">
    <h3 className="font-semibold">{t('localMcp.title')}</h3>
    <p className="text-sm text-muted-foreground">{state ? t('localMcp.connected', { count: state.connected }) : t('localMcp.disabled')}</p>
    {state && <pre className="overflow-x-auto rounded-md bg-muted p-2 text-xs">{config}</pre>}
    <div className="flex flex-wrap gap-2">
      {state && <Button size="sm" variant="outline" onClick={() => void navigator.clipboard.writeText(config).then(() => setCopyStatus('copied'), () => setCopyStatus('copyFailed'))}>{t('localMcp.copy')}</Button>}
      <Button size="sm" variant="outline" onClick={() => setRevision(revision + 1)}>{t('localMcp.refresh')}</Button>
    </div>
    {copyStatus && <p role="status" className="text-sm text-muted-foreground">{t(`localMcp.${copyStatus}`)}</p>}
  </section>;
}
