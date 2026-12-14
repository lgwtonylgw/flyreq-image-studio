import { LOCAL_STORAGE_KEYS } from './storage-contract';

export const PALETTE_FIELDS = ['background', 'card', 'foreground', 'primary', 'accent', 'border', 'muted', 'mutedForeground'] as const;
export type Palette = Record<typeof PALETTE_FIELDS[number], string>;
export type PaletteMode = 'light' | 'dark';
export type Palettes = Partial<Record<PaletteMode, Palette>>;

export const DEFAULT_PALETTES: Record<PaletteMode, Palette> = {
  light: { background: '#f7f7f8', card: '#ffffff', foreground: '#0f172a', primary: '#6d4aff', accent: '#7c5cff', border: '#e5e7eb', muted: '#f1f1f3', mutedForeground: '#64748b' },
  dark: { background: '#101010', card: '#181818', foreground: '#f1f5f9', primary: '#b794ff', accent: '#9b7bff', border: '#282828', muted: '#222222', mutedForeground: '#94a3b8' },
};

/** 从存储读取有效十六进制颜色，无输入，返回已定制的明暗主题。 */
export function loadPalettes(): Palettes {
  try {
    const raw = JSON.parse(localStorage.getItem(LOCAL_STORAGE_KEYS.themePalettes) || '{}') as Palettes;
    const palettes: Palettes = {};
    for (const mode of ['light', 'dark'] as const) {
      const palette = raw[mode];
      if (palette && PALETTE_FIELDS.every(field => /^#[0-9a-f]{6}$/i.test(palette[field]))) palettes[mode] = palette;
    }
    return palettes;
  } catch { return {}; }
}

/** 计算按钮前景色，输入六位颜色值，返回黑白中 WCAG 对比度较高的一种。 */
export function contrastingText(color: string): string {
  const channels = [1, 3, 5].map(index => parseInt(color.slice(index, index + 2), 16) / 255);
  const [red, green, blue] = channels.map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  return (red * 0.2126 + green * 0.7152 + blue * 0.0722) > 0.179 ? '#000000' : '#ffffff';
}

/** 编译主题的固定 CSS 变量，输入经校验的颜色，无返回值之外输出 CSS 声明。 */
function cssVariables(palette: Palette): string {
  const { background, card, foreground, primary, accent, border, muted, mutedForeground } = palette;
  return `--background:${background};--card:${card};--popover:${card};--foreground:${foreground};--card-foreground:${foreground};--popover-foreground:${foreground};--primary:${primary};--primary-foreground:${contrastingText(primary)};--accent:${accent};--accent-foreground:${contrastingText(accent)};--border:${border};--input:${border};--muted:${muted};--secondary:${muted};--secondary-foreground:${foreground};--muted-foreground:${mutedForeground};--ring:${primary};`;
}

/** 应用本地明暗配色，输入当前浏览器文档，返回更新后的样式效果。 */
export function applyPalettes(doc: Document = document) {
  const palettes = loadPalettes();
  let sheet = doc.querySelector<HTMLStyleElement>('style[data-flyreq-palettes]');
  if (!sheet) {
    sheet = doc.createElement('style');
    sheet.setAttribute('data-flyreq-palettes', '');
    doc.head.append(sheet);
  }
  const light = palettes.light ? cssVariables(palettes.light) : '';
  const dark = palettes.dark ? cssVariables(palettes.dark) : '';
  sheet.textContent = `:root[data-theme="light"]{${light}}:root[data-theme="dark"]{${dark}}@media(prefers-color-scheme:light){:root:not([data-theme]){${light}}}@media(prefers-color-scheme:dark){:root:not([data-theme]){${dark}}}`;
}

/** 保存主题覆盖，输入已选明暗配色，无返回值。 */
export function savePalettes(palettes: Palettes) {
  localStorage.setItem(LOCAL_STORAGE_KEYS.themePalettes, JSON.stringify(palettes));
  applyPalettes();
}
