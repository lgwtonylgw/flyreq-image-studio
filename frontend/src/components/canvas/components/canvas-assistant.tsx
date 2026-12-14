'use client';

import { useEffect, useRef, useState } from 'react';
import { nanoid } from 'nanoid';
import { ArrowUp, CircleStop, MessageSquare, Plus, Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { useI18n } from '@/components/LanguageProvider';
import { Select } from '@/components/ui/select';
import { runCanvasAssistant, type CanvasAssistantTool } from '../canvas-assistant-client';
import { compressReferenceDataUrl, readFileAsDataUrl } from '../lib/image-utils';
import type { CanvasAssistantSession } from '../types';

/** 渲染支持历史会话和画布工具的助手，输入上下文与执行器，返回可收起的侧栏。 */
export function CanvasAssistant({ sessions, onChange, context, tools, execute, getImages, onInsertText, onPasteFiles }: {
  sessions: CanvasAssistantSession[];
  onChange: (sessions: CanvasAssistantSession[]) => void;
  context: () => string;
  tools: CanvasAssistantTool[];
  execute: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  getImages: () => Promise<Array<{ dataUrl: string; mimeType: string }>>;
  onInsertText: (text: string) => void;
  onPasteFiles: (files: File[]) => Promise<void>;
}) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const [activeId, setActiveId] = useState(sessions[0]?.id || '');
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const controllerRef = useRef<AbortController | null>(null);
  const sessionsRef = useRef(sessions);
  const executeRef = useRef(execute);
  const changeRef = useRef(onChange);
  const scrollRef = useRef<HTMLDivElement>(null);
  const attachmentsRef = useRef<File[]>([]);
  useEffect(() => { sessionsRef.current = sessions; executeRef.current = execute; changeRef.current = onChange; }, [sessions, execute, onChange]);
  const active = sessions.find(session => session.id === activeId);

  useEffect(() => () => controllerRef.current?.abort(), []);
  useEffect(() => { if (open) scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' }); }, [open, sessions]);

  /** 原子更新当前会话，输入会话快照，返回已持久化到父级的会话集合。 */
  function updateSession(session: CanvasAssistantSession) {
    const existing = sessionsRef.current;
    const next = existing.some(item => item.id === session.id) ? existing.map(item => item.id === session.id ? session : item) : [session, ...existing];
    sessionsRef.current = next;
    changeRef.current(next);
  }

  /** 发送用户消息并持续执行工具，输入当前草稿，返回最终回复并保留失败消息。 */
  async function send(text = draft, retryId?: string) {
    if (busy || !text.trim()) return;
    const session = active || { id: nanoid(), title: text.slice(0, 50), messages: [] };
    const retryIndex = retryId ? session.messages.findIndex(message => message.id === retryId) : -1;
    const history = retryIndex >= 0 ? session.messages.slice(0, retryIndex) : [...session.messages, { id: nanoid(), role: 'user' as const, text }];
    const reply = { id: nanoid(), role: 'assistant' as const, text: '' };
    setActiveId(session.id);
    setDraft('');
    setError('');
    setBusy(true);
    const controller = new AbortController();
    controllerRef.current = controller;
    updateSession({ ...session, messages: [...history, reply] });
    try {
      const images = await getImages();
      for (const file of attachmentsRef.current) images.push(await compressReferenceDataUrl(await readFileAsDataUrl(file)));
      attachmentsRef.current = [];
      const text = await runCanvasAssistant({ messages: history, context: context(), images, tools, language: locale, signal: controller.signal,
        execute: (name, args) => executeRef.current(name, args),
        onProgress: text => updateSession({ ...session, messages: [...history, { ...reply, text }] }),
      });
      updateSession({ ...session, messages: [...history, { ...reply, text }] });
    } catch (error) {
      if (!controller.signal.aborted) {
        const message = error instanceof Error ? error.message : String(error);
        setError(message);
        updateSession({ ...session, messages: [...history, { ...reply, text: message, error: true }] });
      }
    } finally { setBusy(false); controllerRef.current = null; }
  }

  return <>
    <Button className="absolute right-3 top-3 z-50" size="icon-sm" variant="outline" aria-label={t('canvas.assistant')} onClick={() => setOpen(value => !value)}><MessageSquare className="size-4" /></Button>
    <aside style={{ display: open ? 'flex' : 'none' }} className="absolute inset-y-0 right-0 z-[60] w-full flex-col border-l border-border bg-card shadow-xl sm:w-96" data-canvas-no-zoom onPointerDown={event => event.stopPropagation()}>
      <div className="flex items-center gap-2 border-b p-3">
        <h2 className="min-w-0 flex-1 text-sm font-medium">{t('canvas.assistant')}</h2>
        <Button size="icon-sm" variant="ghost" aria-label={t('canvas.newConversation')} onClick={() => { setActiveId(''); setError(''); }}><Plus className="size-4" /></Button>
        <Button size="icon-sm" variant="ghost" aria-label={t('common.delete')} disabled={busy || !active} onClick={() => { onChange(sessions.filter(session => session.id !== activeId)); setActiveId(''); }}><Trash2 className="size-4" /></Button>
        <Button size="icon-sm" variant="ghost" aria-label={t('common.close')} onClick={() => setOpen(false)}><X className="size-4" /></Button>
      </div>
      <div className="p-2"><Select value={activeId} onValueChange={setActiveId} options={sessions.map(session => ({ value: session.id, label: session.title }))} placeholder={t('canvas.newConversation')} /></div>
      <div ref={scrollRef} className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        {active?.messages.map(message => <div key={message.id} className={`break-words rounded-lg p-3 text-sm ${message.role === 'user' ? 'bg-muted' : 'border border-border'}`}>
          <p className="whitespace-pre-wrap">{message.text}</p>
          {message.role === 'assistant' && message.text && <div className="mt-2 flex flex-wrap gap-1"><Button size="sm" variant="ghost" onClick={() => onInsertText(message.text)}>{t('canvas.insert')}</Button><Button size="sm" variant="ghost" disabled={busy} onClick={() => void send(message.text, message.id)}>{t('common.retry')}</Button></div>}
        </div>)}
      </div>
      {error && <p role="alert" className="break-words px-3 text-xs text-destructive">{error}</p>}
      <div className="space-y-2 border-t p-3">
        <Textarea value={draft} rows={3} className="max-h-48 resize-y" placeholder={t('canvas.assistantPlaceholder')} onChange={event => setDraft(event.target.value)}
          onPaste={event => { const files = Array.from(event.clipboardData.files).filter(file => file.type.startsWith('image/')); if (files.length) { event.preventDefault(); attachmentsRef.current.push(...files); void onPasteFiles(files).catch(error => setError(String(error))); } }}
          onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }} />
        <div className="flex justify-end"><Button size="icon-sm" aria-label={busy ? t('canvas.stop') : t('canvas.send')} disabled={!busy && !draft.trim()} onClick={() => { if (busy) controllerRef.current?.abort(); else void send(); }}>{busy ? <CircleStop className="size-4" /> : <ArrowUp className="size-4" />}</Button></div>
      </div>
    </aside>
  </>;
}
