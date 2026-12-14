'use client';

import { useEffect, useRef, useState } from 'react';
import { useI18n } from '@/components/LanguageProvider';
import { recordCallStat, type CallStat } from '@/lib/model-call-stats';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Select } from '@/components/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { getCompleteTextModels, loadRegistry } from '@/lib/flyreq-models';
import { LOCAL_STORAGE_KEYS } from '@/lib/storage-contract';
import { configuredCallScript } from '@/lib/call-scripts/library';
import { executeCallScript, scriptToBlob } from '@/lib/call-scripts/runner';
import { audioPluginBlob } from '@/lib/call-scripts/media';

/** 恢复音频生成偏好，无输入，返回上次保存的表单字段，旧设备使用空值。 */
function loadAudioPreferences(): Record<string, string> {
  try { return JSON.parse(localStorage.getItem(LOCAL_STORAGE_KEYS.audioSettings) || '{}'); } catch { return {}; }
}

/** 使用已配置渠道生成音频，输入初始文本和插入回调，返回支持音色、语速与格式的弹窗。 */
export function CanvasAudioDialog({ initialText, onClose, onInsert }: { initialText: string; onClose: () => void; onInsert: (blob: Blob, text: string) => Promise<void> }) {
  const { t } = useI18n();
  const [preferences] = useState(loadAudioPreferences);
  const [models] = useState(() => getCompleteTextModels(loadRegistry()).filter(model => model.protocol === 'openai'));
  const [channelId, setChannelId] = useState(models.some(model => model.id === preferences.channelId) ? preferences.channelId : models[0]?.id || '');
  const [modelId, setModelId] = useState(preferences.modelId || '');
  const [text, setText] = useState(initialText);
  const [voice, setVoice] = useState(preferences.voice || 'alloy');
  const [format, setFormat] = useState(preferences.format || 'mp3');
  const [speed, setSpeed] = useState(preferences.speed || '1');
  const [instructions, setInstructions] = useState(preferences.instructions || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  /** 提交语音请求并持久化成功结果，输入当前表单，返回音频节点插入结果。 */
  async function generate() {
    const channel = models.find(model => model.id === channelId);
    if (!channel || !modelId.trim() || !text.trim() || busy) return;
    setBusy(true);
    setError('');
    const request = new AbortController();
    controller.current = request;
    const at = Date.now();
    let status: CallStat['status'] = 'failed';
    try {
      localStorage.setItem(LOCAL_STORAGE_KEYS.audioSettings, JSON.stringify({ channelId, modelId, voice, format, speed, instructions }));
      const script = configuredCallScript('audio', channel.id);
      if (script) {
        const result = await executeCallScript({ capability: 'audio', script: script.source, config: { model: modelId.trim(), baseUrl: channel.baseUrl, apiKey: channel.apiKey, systemPrompt: '', reasoningEffort: 'auto' }, prompt: text, options: { voice, format, speed, instructions }, signal: request.signal });
        const audio = await audioPluginBlob(result, format, url => scriptToBlob(url, request.signal));
        request.signal.throwIfAborted();
        status = 'ok';
        await onInsert(audio, text);
        onClose();
        return;
      }
      const response = await fetch('/api/flyreq/proxy/audio', { method: 'POST', signal: request.signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ baseUrl: channel.baseUrl, apiKey: channel.apiKey, model: modelId.trim(), input: text, voice, format, speed: Number(speed), instructions }) });
      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.error?.message || data.error || `HTTP ${response.status}`);
      }
      const audio = await response.blob();
      request.signal.throwIfAborted();
      status = 'ok';
      await onInsert(audio, text);
      onClose();
    } catch (error) { if (!request.signal.aborted) setError(error instanceof Error ? error.message : String(error)); }
    finally {
      recordCallStat({ model: modelId.trim().slice(0, 180), capability: 'audio', at, duration: Date.now() - at, status: request.signal.aborted ? 'cancelled' : status });
      setBusy(false);
      controller.current = null;
    }
  }

  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}><DialogContent className="max-h-[90dvh] overflow-y-auto"><DialogHeader><DialogTitle>{t('canvas.generateAudio')}</DialogTitle></DialogHeader>
    <label className="space-y-1 text-sm">{t('workbench.channel')}<Select value={channelId} onValueChange={setChannelId} options={models.map(model => ({ value: model.id, label: model.name }))} /></label>
    <label className="space-y-1 text-sm">{t('workbench.model')}<Input value={modelId} onChange={event => setModelId(event.target.value)} placeholder={t('canvas.audioModelPlaceholder')} /></label>
    <Textarea value={text} onChange={event => setText(event.target.value)} rows={5} aria-label={t('canvas.audioText')} />
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3"><label className="text-sm">{t('canvas.voice')}<Input value={voice} onChange={event => setVoice(event.target.value)} /></label><label className="text-sm">{t('canvas.speed')}<Input type="number" min="0.25" max="4" step="0.25" value={speed} onChange={event => setSpeed(event.target.value)} /></label><label className="text-sm">{t('canvas.format')}<Select value={format} onValueChange={setFormat} options={['mp3', 'wav', 'opus', 'aac', 'flac'].map(value => ({ value, label: value }))} /></label></div>
    <Textarea value={instructions} onChange={event => setInstructions(event.target.value)} placeholder={t('canvas.audioInstructions')} />
    {error && <p role="alert" className="break-words text-sm text-destructive">{error}</p>}
    <Button disabled={busy || !models.length || !text.trim() || !modelId.trim() || Number(speed) < 0.25 || Number(speed) > 4 || !Number.isFinite(Number(speed))} onClick={() => void generate()}>{busy ? t('common.loading') : t('canvas.generateAudio')}</Button>
    {busy && <Button variant="outline" onClick={() => controller.current?.abort()}>{t('common.cancel')}</Button>}
  </DialogContent></Dialog>;
}
