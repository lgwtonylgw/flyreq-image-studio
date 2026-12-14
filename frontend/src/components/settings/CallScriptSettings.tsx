'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { nanoid } from 'nanoid';
import { useI18n } from '@/components/LanguageProvider';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Select } from '@/components/ui/select';
import { getResolvedImageModelId, getResolvedVideoModelId, loadRegistry } from '@/lib/flyreq-models';
import { listCallScripts, loadCallScriptLibrary, saveCallScriptLibrary } from '@/lib/call-scripts/library';
import { createCallScriptSource } from '@/lib/call-scripts/builtin/template';
import type { CallScript, ModelCapability } from '@/lib/call-scripts/types';
import { executeCallScript } from '@/lib/call-scripts/runner';
import { normalizePluginImages } from '@/lib/call-scripts/script';
import { audioPluginBlob, videoPluginResult } from '@/lib/call-scripts/media';
import { scriptToBlob } from '@/lib/call-scripts/runner';
import { addImageAsset, addMediaAsset, addTextAsset } from '@/lib/asset-store';

/** 管理与运行兼容 Infinite Canvas 的调用脚本，输入当前模型库，返回源码编辑、导入导出及模型绑定界面。 */
export function CallScriptSettings() {
  const { t } = useI18n();
  const [library, setLibrary] = useState(loadCallScriptLibrary);
  const [capability, setCapability] = useState<ModelCapability>('image');
  const [draft, setDraft] = useState<CallScript | null>(null);
  const [modelId, setModelId] = useState('');
  const [prompt, setPrompt] = useState('');
  const [options, setOptions] = useState('{}');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const scripts = listCallScripts(library, capability);
  const registry = useMemo(() => loadRegistry(), []);
  const models = capability === 'image' ? registry.imageModels : capability === 'video' ? registry.videoModels : registry.textModels;

  /** 保存库并保留失败草稿，输入新库，返回成功标记。 */
  function save(next: typeof library): boolean {
    try { saveCallScriptLibrary(next); setLibrary(next); setMessage(t('remote.saved')); return true; }
    catch (error) { setMessage(String(error)); return false; }
  }

  /** 导入标准脚本 JSON 或纯 JS，输入文件，返回尚未保存的编辑草稿。 */
  async function importFile(file: File) {
    try {
      const source = await file.text();
      const value = file.name.endsWith('.json') ? JSON.parse(source) : { name: file.name, source, capability };
      if (typeof value.source !== 'string' || !['image', 'video', 'text', 'audio'].includes(value.capability)) throw new Error(t('scripts.invalid'));
      setCapability(value.capability);
      setDraft({ id: `custom-${nanoid()}`, name: String(value.name || file.name), description: String(value.description || ''), capability: value.capability, source: value.source });
    } catch (error) { setMessage(String(error)); }
  }

  /** 下载编辑的脚本，输入当前源码，返回标准 JSON 文件。 */
  function exportFile() {
    if (!draft) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(draft, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a'); link.href = url; link.download = `${draft.id}.json`; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /** 使用选定模型运行脚本并保存成功素材，输入提示词及 JSON 参数，返回素材保存结果。 */
  async function run() {
    const model = models.find(model => model.id === modelId);
    if (!draft || !model || busy) return;
    const request = new AbortController(); controller.current = request; setBusy(true); setMessage('');
    try {
      const modelName = 'builtinPreset' in model ? getResolvedImageModelId(model) : 'presetModelId' in model ? getResolvedVideoModelId(model) : model.modelId;
      const result = await executeCallScript({ capability, script: draft.source, config: { model: modelName, baseUrl: model.baseUrl, apiKey: model.apiKey, systemPrompt: '', reasoningEffort: 'auto' }, prompt, messages: [{ role: 'user', content: prompt }], options: JSON.parse(options), signal: request.signal });
      request.signal.throwIfAborted();
      if (capability === 'image') {
        for (const url of normalizePluginImages(result)) await addImageAsset({ blob: await scriptToBlob(url, request.signal), name: draft.name, prompt, sourceKind: 'manual' });
      } else if (capability === 'text') {
        const text = typeof result === 'string' ? result : (result as { text?: string })?.text;
        if (!text) throw new Error(t('scripts.invalid'));
        await addTextAsset({ content: text, sourceLabel: draft.name, sourceKind: 'manual' });
      } else if (capability === 'audio') {
        await addMediaAsset({ blob: await audioPluginBlob(result, 'mp3', url => scriptToBlob(url, request.signal)), kind: 'audio', name: draft.name, sourceKind: 'upload' });
      } else {
        let video = result;
        const taskId = result && typeof result === 'object' && 'id' in result ? String(result.id) : '';
        if (taskId) {
          let remainingPolls = 360;
          do {
            await new Promise<void>((resolve, reject) => {
              const timer = setTimeout(() => { request.signal.removeEventListener('abort', abort); resolve(); }, 5000);
              /** 取消等待，输入取消事件，返回等待终止状态。 */
              function abort() { clearTimeout(timer); reject(new DOMException('Aborted', 'AbortError')); }
              request.signal.addEventListener('abort', abort, { once: true });
            });
            const state = await executeCallScript({ capability, script: draft.source, taskId, config: { model: modelName, baseUrl: model.baseUrl, apiKey: model.apiKey, systemPrompt: '', reasoningEffort: 'auto' }, signal: request.signal }) as { status: string; result?: unknown; message?: string };
            if (state.status === 'failed') throw new Error(state.message || t('video.failed'));
            if (state.status === 'completed') { video = state.result; break; }
          } while (--remainingPolls > 0);
          if (video === result) throw new Error(t('scripts.timeout'));
        }
        const media = videoPluginResult(video);
        await addMediaAsset({ blob: media.blob || await scriptToBlob(media.url!, request.signal), kind: 'video', name: draft.name, sourceKind: 'upload' });
      }
      setMessage(t('scripts.resultSaved'));
    } catch (error) { if (!request.signal.aborted) setMessage(String(error)); }
    finally { setBusy(false); controller.current = null; }
  }

  return <section className="space-y-3 rounded-lg border border-border p-4">
    <h3 className="font-medium">{t('scripts.title')}</h3>
    <p className="text-xs text-muted-foreground">{t('scripts.description')}</p>
    <div className="flex flex-wrap gap-2"><Select value={capability} onValueChange={value => { setCapability(value); setDraft(null); setModelId(''); }} options={(['image', 'video', 'text', 'audio'] as const).map(value => ({ value, label: t(`scripts.${value}`) }))} /><Button variant="outline" size="sm" onClick={() => setDraft({ id: `custom-${nanoid()}`, name: '', description: '', capability, source: createCallScriptSource(capability) })}>{t('scripts.new')}</Button><Button variant="outline" size="sm" onClick={() => input.current?.click()}>{t('common.import')}</Button><input ref={input} type="file" accept=".json,.js" hidden onChange={event => { const file = event.target.files?.[0]; if (file) void importFile(file); event.target.value = ''; }} /></div>
    <Select value={draft?.id || ''} onValueChange={id => setDraft(structuredClone(scripts.find(script => script.id === id)!))} options={scripts.map(script => ({ value: script.id, label: script.name }))} placeholder={t('scripts.select')} />
    <Select value={modelId} onValueChange={setModelId} options={models.map(model => ({ value: model.id, label: model.name }))} placeholder={t('workbench.channel')} />
    {modelId && <Select value={library.bindings[`${capability}:${modelId}`] || 'builtin'} onValueChange={id => save({ ...library, bindings: { ...library.bindings, [`${capability}:${modelId}`]: id === 'builtin' ? '' : id } })} options={[{ value: 'builtin', label: t('scripts.original') }, ...scripts.map(script => ({ value: script.id, label: script.name }))]} />}
    {draft && <><Input value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} aria-label={t('scripts.name')} /><Textarea value={draft.description} onChange={event => setDraft({ ...draft, description: event.target.value })} aria-label={t('scripts.note')} rows={2} /><Textarea value={draft.source} onChange={event => setDraft({ ...draft, source: event.target.value })} aria-label={t('scripts.source')} rows={14} className="font-mono text-xs" spellCheck={false} /><div className="flex flex-wrap gap-2"><Button size="sm" disabled={!draft.name.trim() || busy} onClick={() => save({ ...library, scripts: [...library.scripts.filter(script => script.id !== draft.id), draft], removedBuiltinIds: library.removedBuiltinIds.filter(id => id !== draft.id) })}>{t('common.save')}</Button><Button variant="outline" size="sm" onClick={exportFile}>{t('scripts.export')}</Button><Button variant="outline" size="sm" disabled={busy} onClick={() => { const next = { ...library, scripts: library.scripts.filter(script => script.id !== draft.id), removedBuiltinIds: [...library.removedBuiltinIds, draft.id], bindings: Object.fromEntries(Object.entries(library.bindings).filter(([, id]) => id !== draft.id)) }; if (save(next)) setDraft(null); }}>{t('common.delete')}</Button></div><Textarea value={prompt} onChange={event => setPrompt(event.target.value)} placeholder={t('scripts.prompt')} /><Textarea value={options} onChange={event => setOptions(event.target.value)} aria-label={t('scripts.options')} className="font-mono text-xs" rows={3} /><div className="flex gap-2"><Button variant="outline" disabled={busy || !modelId} onClick={() => void run()}>{t('scripts.run')}</Button>{busy && <Button variant="outline" onClick={() => controller.current?.abort()}>{t('common.cancel')}</Button>}</div></>}
    {message && <p role="status" className="whitespace-pre-wrap break-words text-xs">{message}</p>}
  </section>;
}
