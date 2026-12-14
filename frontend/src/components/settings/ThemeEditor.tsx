'use client';

import { useState } from 'react';
import { useI18n } from '@/components/LanguageProvider';
import { Button } from '@/components/ui/button';
import { contrastingText, DEFAULT_PALETTES, loadPalettes, PALETTE_FIELDS, savePalettes, type PaletteMode, type Palettes } from '@/lib/theme-palettes';

/** 编辑独立浅色和深色配色，无输入，返回即时样例及保存控件。 */
export function ThemeEditor() {
  const { t } = useI18n();
  const [mode, setMode] = useState<PaletteMode>('light');
  const [draft, setDraft] = useState<Palettes>(loadPalettes);
  const [message, setMessage] = useState<'saved' | 'failed' | null>(null);
  const palette = draft[mode] || DEFAULT_PALETTES[mode];
  /** 写入配色，输入待保存主题，返回保存通知。 */
  function save(next: Palettes) {
    try { savePalettes(next); setDraft(next); setMessage('saved'); }
    catch { setMessage('failed'); }
  }
  return <section className="space-y-3 rounded-lg border border-border p-3 sm:p-4">
    <h3 className="font-semibold">{t('palette.title')}</h3>
    <div className="flex flex-wrap gap-2">
      {(['light', 'dark'] as const).map(value => <Button key={value} size="sm" variant={mode === value ? 'secondary' : 'outline'} aria-pressed={mode === value} onClick={() => setMode(value)}>{t(`theme.${value}`)}</Button>)}
    </div>
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="grid grid-cols-2 gap-2">
        {PALETTE_FIELDS.map(field => <label key={field} className="flex min-w-0 flex-wrap items-center gap-1.5 text-sm">
          <input type="color" value={palette[field]} onChange={event => {
            setDraft({ ...draft, [mode]: { ...palette, [field]: event.target.value } });
            setMessage(null);
          }} className="size-8 shrink-0 cursor-pointer rounded border border-input bg-background" />
          <span>{t(`palette.${field}`)}</span>
        </label>)}
      </div>
      <div className="rounded-md border p-3" style={{ background: palette.background, color: palette.foreground, borderColor: palette.border }}>
        <div className="space-y-2 rounded border p-3" style={{ background: palette.card, borderColor: palette.border }}>
          <p className="font-medium">{t('palette.preview')}</p>
          <p className="rounded p-2 text-xs" style={{ background: palette.muted, color: palette.mutedForeground }}>{t('palette.mutedForeground')}</p>
          <div className="flex flex-wrap gap-2">
            <span className="rounded px-2 py-1 text-sm" style={{ background: palette.primary, color: contrastingText(palette.primary) }}>{t('palette.primary')}</span>
            <span className="rounded px-2 py-1 text-sm" style={{ background: palette.accent, color: contrastingText(palette.accent) }}>{t('palette.accent')}</span>
          </div>
        </div>
      </div>
    </div>
    <div className="flex flex-wrap gap-2">
      <Button size="sm" onClick={() => save(draft)}>{t('common.save')}</Button>
      <Button size="sm" variant="outline" onClick={() => { const next = { ...draft }; delete next[mode]; save(next); }}>{t('palette.reset')}</Button>
    </div>
    {message && <p role="status" className={message === 'failed' ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'}>{t(`palette.${message}`)}</p>}
  </section>;
}
