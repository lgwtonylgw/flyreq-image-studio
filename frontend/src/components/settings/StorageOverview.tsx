'use client';

import { useCallback, useEffect, useState } from 'react';
import localforage from 'localforage';
import { Download, RefreshCw } from 'lucide-react';
import { useI18n } from '@/components/LanguageProvider';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { INDEXED_DB_CONTRACTS, LOCAL_FORAGE, LOCAL_STORAGE_CONTRACT } from '@/lib/storage-contract';

type StorageRow = { id: string; category: string; key: string; bytes: number; blob?: Blob };

/** 计算存储值的占用量，输入任意可持久化值，返回字节数。 */
function storageBytes(value: unknown): number {
  if (value instanceof Blob) return value.size;
  if (value instanceof ArrayBuffer) return value.byteLength;
  if (ArrayBuffer.isView(value)) return value.byteLength;
  if (Array.isArray(value)) return value.reduce((sum, item) => sum + storageBytes(item), 0);
  if (value && typeof value === 'object') return Object.entries(value).reduce((sum, [key, item]) => sum + key.length * 2 + storageBytes(item), 0);
  return typeof value === 'string' ? value.length * 2 : 8;
}

/** 显示浏览器存储分类和可浏览明细，输入当前站点存储契约，返回可搜索分页的存储面板。 */
export function StorageOverview() {
  const { t } = useI18n();
  const [rows, setRows] = useState<StorageRow[]>([]);
  const [estimate, setEstimate] = useState<StorageEstimate | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [category, setCategory] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);

  /** 枚举已存在的业务存储，输入站点数据库清单，返回各条目大小，私有配置仅参与汇总。 */
  const refresh = useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      const next: StorageRow[] = [];
      for (const entry of LOCAL_STORAGE_CONTRACT) {
        const value = localStorage.getItem(entry.key);
        if (value) next.push({ id: entry.key, category: entry.owner, key: entry.key, bytes: value.length * 2 });
      }
      const databases = await indexedDB.databases();
      for (const contract of INDEXED_DB_CONTRACTS) {
        if (!databases.some(database => database.name === contract.name)) continue;
        await new Promise<void>((resolve, reject) => {
          const request = indexedDB.open(contract.name);
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result;
            const stores = [...db.objectStoreNames];
            if (!stores.length) { db.close(); resolve(); return; }
            const tx = db.transaction(stores, 'readonly');
            for (const name of stores) {
              const cursor = tx.objectStore(name).openCursor();
              cursor.onsuccess = () => {
                const item = cursor.result;
                if (!item) return;
                const blob = item.value instanceof Blob ? item.value : item.value?.blob instanceof Blob ? item.value.blob : undefined;
                next.push({ id: `${contract.name}/${name}/${item.key}`, category: contract.owner, key: `${name}/${item.key}`, bytes: storageBytes(item.value), blob });
                item.continue();
              };
            }
            tx.oncomplete = () => { db.close(); resolve(); };
            tx.onerror = () => { db.close(); reject(tx.error); };
            tx.onabort = () => { db.close(); reject(tx.error); };
          };
        });
      }
      for (const contract of Object.values(LOCAL_FORAGE)) {
        if (!databases.some(database => database.name === contract.name)) continue;
        const store = localforage.createInstance(contract);
        await store.iterate((value, key) => { next.push({ id: `${contract.name}/${key}`, category: contract.owner, key, bytes: storageBytes(value), blob: value instanceof Blob ? value : undefined }); });
      }
      setRows(next);
      if (navigator.storage?.estimate) setEstimate(await navigator.storage.estimate());
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  }, []);

  useEffect(() => { const frame = requestAnimationFrame(() => void refresh()); return () => cancelAnimationFrame(frame); }, [refresh]);
  const categories = [...new Set(rows.map(row => row.category))];
  const filtered = rows.filter(row => row.category === category && row.key.toLowerCase().includes(query.toLowerCase()));

  /** 下载用户选择的原始媒体，输入带 Blob 的明细，返回浏览器下载操作。 */
  function download(row: StorageRow) {
    if (!row.blob) return;
    const url = URL.createObjectURL(row.blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${row.key.replace(/[\\/:*?"<>|]/g, '_')}.${row.blob.type.split('/')[1]?.split(';')[0] || 'bin'}`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return <section className="space-y-3 rounded-lg border border-border p-4">
    <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-medium">{t('storage.title')}</h3><Button size="sm" variant="outline" disabled={busy} onClick={() => void refresh()}><RefreshCw className={`size-4 ${busy ? 'animate-spin' : ''}`} />{t('storage.refresh')}</Button></div>
    {estimate && <p className="text-sm text-muted-foreground">{t('storage.siteUsage', { used: ((estimate.usage || 0) / 1048576).toFixed(1), quota: ((estimate.quota || 0) / 1048576).toFixed(0) })}</p>}
    {error && <p role="alert" className="break-words text-sm text-destructive">{error}</p>}
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">{categories.map(value => <button key={value} disabled={value === 'models' || value === 'platform'} className="flex min-w-0 justify-between gap-2 rounded-lg border border-border p-3 text-left text-sm enabled:hover:bg-muted disabled:text-muted-foreground" onClick={() => { setCategory(value); setPage(0); setQuery(''); }}><span className="truncate">{value}</span><span className="shrink-0">{(rows.filter(row => row.category === value).reduce((sum, row) => sum + row.bytes, 0) / 1048576).toFixed(2)} MB</span></button>)}</div>
    <Dialog open={Boolean(category)} onOpenChange={open => { if (!open) setCategory(null); }}><DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl"><DialogHeader><DialogTitle>{t('storage.title')} · {category}</DialogTitle></DialogHeader><Input value={query} onChange={event => { setQuery(event.target.value); setPage(0); }} placeholder={t('common.search')} /><div className="space-y-2">{filtered.slice(page * 20, (page + 1) * 20).map(row => <div key={row.id} className="flex min-w-0 items-center gap-2 rounded-lg border p-2 text-xs"><span className="min-w-0 flex-1 break-all">{row.key}</span><span>{(row.bytes / 1024).toFixed(1)} KB</span>{row.blob && <Button size="icon-sm" variant="ghost" onClick={() => download(row)} aria-label={t('canvas.download')}><Download className="size-4" /></Button>}</div>)}</div><div className="flex items-center justify-between"><Button variant="outline" size="sm" disabled={page === 0} onClick={() => setPage(page - 1)}>{t('storage.previous')}</Button><span className="text-xs">{page + 1} / {Math.max(1, Math.ceil(filtered.length / 20))}</span><Button variant="outline" size="sm" disabled={(page + 1) * 20 >= filtered.length} onClick={() => setPage(page + 1)}>{t('storage.next')}</Button></div></DialogContent></Dialog>
  </section>;
}
