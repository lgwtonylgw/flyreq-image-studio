import type { PromptGalleryData, PromptGalleryItem, PromptGallerySection } from '@/lib/prompt-gallery-types';
import localforage from 'localforage';
import { LOCAL_FORAGE, LOCAL_STORAGE_KEYS } from './storage-contract';

export interface PromptDataSource {
  name: string;
  label?: string;
  url: string;
  sourceUrl: string;
  type: string;
  baseUrl?: string;
  caseFiles?: string[];
  modelTag?: string;
}

export type PromptWithKey = PromptGalleryItem & { uniqueKey: string };

export type PromptSourcePreferences = { custom: PromptDataSource[]; disabled: string[]; intervalHours: number };
export type PromptSourceCache = { signature: string; prompts: PromptWithKey[]; updatedAt: string; attemptedAt?: string; error?: string };
const promptCache = localforage.createInstance(LOCAL_FORAGE.promptCache);
const pendingSources = new Map<string, Promise<PromptSourceCache>>();
export const PROMPT_SOURCES_UPDATED_EVENT = 'flyreq-prompt-sources-updated';

/** 读取来源配置，无输入，返回自定义来源、停用项和刷新周期。 */
export function loadPromptSourcePreferences(): PromptSourcePreferences {
  try {
    const data = JSON.parse(localStorage.getItem(LOCAL_STORAGE_KEYS.promptSources) || '{}');
    return {
      custom: Array.isArray(data.custom) ? data.custom.filter((item: PromptDataSource) => item && typeof item.name === 'string' && typeof item.url === 'string') : [],
      disabled: Array.isArray(data.disabled) ? data.disabled.filter((item: unknown) => typeof item === 'string') : [],
      intervalHours: typeof data.intervalHours === 'number' && data.intervalHours >= 1 ? data.intervalHours : 24,
    };
  } catch { return { custom: [], disabled: [], intervalHours: 24 }; }
}

/** 保存来源配置，输入已校验偏好，返回写入状态并通知列表刷新。 */
export function savePromptSourcePreferences(value: PromptSourcePreferences): void {
  localStorage.setItem(LOCAL_STORAGE_KEYS.promptSources, JSON.stringify(value));
  window.dispatchEvent(new Event(PROMPT_SOURCES_UPDATED_EVENT));
}

/** 返回内置及自定义来源，无输入，输出完整来源列表。 */
export function listPromptSources(): PromptDataSource[] {
  return [...PROMPT_DATA_SOURCES, ...loadPromptSourcePreferences().custom];
}

/** 读取来源上次成功结果和状态，输入来源标识，返回缓存或空值。 */
export function getPromptSourceCache(name: string): Promise<PromptSourceCache | null> {
  return promptCache.getItem(name);
}

/** 校验并转换标准 JSON，输入载荷和来源，返回含稳定引用键的提示词数组。 */
function parseStandardSource(data: unknown, source: PromptDataSource): PromptWithKey[] {
  if (data && typeof data === 'object' && 'sections' in data) return parseNanobanana(data, source);
  const items = Array.isArray(data) ? data : data && typeof data === 'object' && 'prompts' in data ? data.prompts : null;
  if (!Array.isArray(items)) throw new Error('Expected an array of prompts or {prompts: []}');
  const seen = new Set<string>();
  const prompts = items.flatMap((item, index) => {
    if (!item || typeof item.title !== 'string') return [];
    const content = typeof item.prompt === 'string' ? item.prompt : item.content;
    if (typeof content !== 'string' || !item.title.trim() || !content.trim()) return [];
    const id = String(item.id ?? index);
    if (seen.has(id)) return [];
    seen.add(id);
    const tags = Array.isArray(item.tags) ? item.tags.filter((tag: unknown) => typeof tag === 'string') : [];
    const urls = [...(Array.isArray(item.images) ? item.images : []), item.coverUrl, ...(Array.isArray(item.referenceImageUrls) ? item.referenceImageUrls : [])];
    const images = [...new Set(urls.map(url => promptSourceUrl(url, source.url)).filter(Boolean))];
    return [{ id, title: item.title, content, images, tags, contributor: String(item.author || item.contributor || ''), notes: String(item.description || item.notes || ''), source: source.name, sourceUrl: promptSourceUrl(item.sourceUrl, source.url) || source.sourceUrl, category: typeof item.category === 'string' ? item.category : inferCategory(item.title, content, tags), uniqueKey: `${source.name}-${id}` }];
  });
  if (items.length && !prompts.length) throw new Error('Each prompt requires a title and prompt content');
  return prompts;
}

/** 解析来源文档内的链接，输入字段和来源地址，返回 HTTP 地址或空字符串。 */
function promptSourceUrl(value: unknown, base: string): string {
  if (typeof value !== 'string' || !value.trim()) return '';
  try {
    const url = new URL(value, base);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : '';
  } catch { return ''; }
}

/** 合并同一来源的并行刷新，输入来源和是否强制更新，返回缓存快照。 */
export async function refreshPromptSource(source: PromptDataSource, force = false): Promise<PromptSourceCache> {
  const signature = JSON.stringify(source);
  const pending = pendingSources.get(signature);
  if (pending) return pending;
  const refresh = refreshSourceCache(source, force).finally(() => pendingSources.delete(signature));
  pendingSources.set(signature, refresh);
  return refresh;
}

/** 更新单个来源，输入来源及刷新选项，返回结果或保留同地址的最后一次成功缓存。 */
async function refreshSourceCache(source: PromptDataSource, force: boolean): Promise<PromptSourceCache> {
  const signature = JSON.stringify(source);
  const previous = await getPromptSourceCache(source.name);
  const valid = previous?.signature === signature ? previous : null;
  const interval = loadPromptSourcePreferences().intervalHours * 3600000;
  if (!force && valid) {
    const age = Date.now() - Date.parse(valid.error ? valid.attemptedAt || '' : valid.updatedAt);
    if (age < (valid.error ? Math.min(interval, 300000) : interval)) return valid;
  }
  let next: PromptSourceCache;
  try {
    const prompts = await fetchSource(source);
    next = { signature, prompts, updatedAt: new Date().toISOString() };
  } catch (error) {
    next = { signature, prompts: valid?.prompts || [], updatedAt: valid?.updatedAt || '', attemptedAt: new Date().toISOString(), error: error instanceof Error ? error.message : String(error) };
  }
  if (listPromptSources().some(item => JSON.stringify(item) === signature)) await promptCache.setItem(source.name, next);
  return next;
}

export const PROMPT_DATA_SOURCES: PromptDataSource[] = [
  {
    name: 'nanobanana',
    url: 'https://raw.githubusercontent.com/unknowlei/nanobanana-website/refs/heads/main/public/data.json',
    sourceUrl: 'https://github.com/unknowlei/nanobanana-website',
    type: 'nanobanana',
  },
  {
    name: 'gpt-image-2-prompts',
    url: 'https://raw.githubusercontent.com/EvoLinkAI/awesome-gpt-image-2-API-and-Prompts/main/data/ingested_tweets.json',
    sourceUrl: 'https://github.com/EvoLinkAI/awesome-gpt-image-2-API-and-Prompts',
    baseUrl: 'https://raw.githubusercontent.com/EvoLinkAI/awesome-gpt-image-2-API-and-Prompts/main',
    type: 'gpt-image-2',
    caseFiles: ['README.md', 'cases/ad-creative.md', 'cases/character.md', 'cases/comparison.md', 'cases/ecommerce.md', 'cases/portrait.md', 'cases/poster.md', 'cases/ui.md'],
  },
  {
    name: 'awesome-gpt-image',
    url: 'https://raw.githubusercontent.com/ZeroLu/awesome-gpt-image/main/README.zh-CN.md',
    sourceUrl: 'https://github.com/ZeroLu/awesome-gpt-image',
    baseUrl: 'https://raw.githubusercontent.com/ZeroLu/awesome-gpt-image/main',
    type: 'markdown-awesome',
  },
  {
    name: 'awesome-gpt4o-image-prompts',
    url: 'https://raw.githubusercontent.com/ImgEdify/Awesome-GPT4o-Image-Prompts/main/README.zh-CN.md',
    sourceUrl: 'https://github.com/ImgEdify/Awesome-GPT4o-Image-Prompts',
    baseUrl: 'https://raw.githubusercontent.com/ImgEdify/Awesome-GPT4o-Image-Prompts/main',
    type: 'markdown-gpt4o',
  },
  {
    name: 'youmind-gpt-image-2',
    url: 'https://raw.githubusercontent.com/YouMind-OpenLab/awesome-gpt-image-2/main/README_zh.md',
    sourceUrl: 'https://github.com/YouMind-OpenLab/awesome-gpt-image-2',
    baseUrl: 'https://raw.githubusercontent.com/YouMind-OpenLab/awesome-gpt-image-2/main',
    type: 'markdown-youmind',
    modelTag: 'gpt-image-2',
  },
  {
    name: 'youmind-nano-banana-pro',
    url: 'https://raw.githubusercontent.com/YouMind-OpenLab/awesome-nano-banana-pro-prompts/main/README_zh.md',
    sourceUrl: 'https://github.com/YouMind-OpenLab/awesome-nano-banana-pro-prompts',
    baseUrl: 'https://raw.githubusercontent.com/YouMind-OpenLab/awesome-nano-banana-pro-prompts/main',
    type: 'markdown-youmind',
    modelTag: 'nano-banana-pro',
  },
  {
    name: 'davidwu-gpt-image2-prompts',
    url: 'https://raw.githubusercontent.com/davidwuw0811-boop/awesome-gpt-image2-prompts/main/prompts.json',
    sourceUrl: 'https://github.com/davidwuw0811-boop/awesome-gpt-image2-prompts',
    baseUrl: 'https://raw.githubusercontent.com/davidwuw0811-boop/awesome-gpt-image2-prompts/main',
    type: 'davidwu-json',
  },
];

export const DEFAULT_CATEGORIES = ['全部', '海报', '角色', '电商', 'UI', '风格转换', 'gpt-image-2', 'gpt4o', '其他'];

export const ALL_CATEGORY = '全部';

/** 从 GitHub 来源链接推导展示名（owner/repo），用于来源列表展示 */
export function getPromptSourceLabel(sourceUrl: string): string {
  return sourceUrl.replace(/^https?:\/\/github\.com\//, '').replace(/\/$/, '');
}

// --- Parsing utilities ---

export function inferCategory(title: string, content: string, tags: string[]): string {
  const text = `${title} ${content} ${tags.join(' ')}`.toLowerCase();
  if (text.includes('海报') || text.includes('poster')) return '海报';
  if (text.includes('角色') || text.includes('character') || text.includes('oc')) return '角色';
  if (text.includes('电商') || text.includes('商品') || text.includes('product')) return '电商';
  if (text.includes('ui') || text.includes('界面') || text.includes('设计')) return 'UI';
  if (text.includes('风格') || text.includes('转换') || text.includes('style')) return '风格转换';
  if (text.includes('gpt4o')) return 'gpt4o';
  if (text.includes('gpt-image-2')) return 'gpt-image-2';
  return '其他';
}

function splitBeforeHeading(markdown: string, prefix: string): string[] {
  const blocks: string[] = [];
  const lines = markdown.split('\n');
  let current: string[] = [];
  for (const line of lines) {
    if (line.startsWith(prefix) && current.length > 0) {
      blocks.push(current.join('\n'));
      current = [];
    }
    current.push(line);
  }
  if (current.length > 0) {
    blocks.push(current.join('\n'));
  }
  return blocks;
}

function firstMatch(value: string, pattern: RegExp): string {
  const match = value.match(pattern);
  return match && match[1] ? match[1] : '';
}

function absoluteImage(baseURL: string, image: string): string {
  if (!image) return '';
  if (image.startsWith('http://') || image.startsWith('https://')) return image;
  return `${baseURL}/${image.replace(/^\./, '').replace(/^\//, '')}`;
}

function extractMarkdownImages(baseURL: string, block: string): string[] {
  const seen = new Set<string>();
  const images: string[] = [];
  const patterns = [/<img[^>]+src="([^"]+)"/g, /!\[[^\]]*\]\(([^)]+)\)/g];
  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(block)) !== null) {
      const image = absoluteImage(baseURL, match[1]);
      if (image && !seen.has(image)) {
        seen.add(image);
        images.push(image);
      }
    }
  }
  return images;
}

function tagsFromHeading(heading: string): string[] {
  if (!heading) return [];
  return heading.replace(/[^\p{L}\p{N}/&、与 ]/gu, '').split(/\s*(\/|&|、|与)\s*/).map(t => t.trim().toLowerCase()).filter(Boolean);
}

function tagsFromCategory(category?: string): string[] {
  if (!category) return [];
  return category.replace(/\s+Cases$/i, '').split(/\s*(&|and)\s*/).map(t => t.trim()).filter(Boolean);
}

function youMindTags(title: string, modelTag: string): string[] {
  const tags = [modelTag];
  const parts = title.split(' - ', 2);
  if (parts.length > 1) {
    tags.push(...tagsFromHeading(parts[0]));
  }
  return tags;
}

function collectGptImage2Cases(cases: Record<string, string>, markdown: string) {
  const re = /### Case \d+: \[[^\]]+\]\(([^)]+)\).*?\*\*Prompt:\*\*\s*\r?\n\s*```[\w-]*\r?\n([\s\S]*?)\r?\n```/g;
  let match;
  while ((match = re.exec(markdown)) !== null) {
    cases[match[1]] = match[2].trim();
  }
}

// --- Source-specific parsers ---

function parseNanobanana(json: unknown, source: PromptDataSource): PromptWithKey[] {
  const results: PromptWithKey[] = [];
  const data = json as PromptGalleryData;
  data.sections.forEach((section: PromptGallerySection, sectionIdx: number) => {
    section.prompts.forEach((prompt: PromptGalleryItem, promptIdx: number) => {
      const category = inferCategory(prompt.title, prompt.content, prompt.tags);
      results.push({
        ...prompt,
        source: source.name,
        sourceUrl: source.sourceUrl,
        category,
        uniqueKey: `${source.name}-${section.id}-${prompt.id}-${sectionIdx}-${promptIdx}`
      });
    });
  });
  return results;
}

async function parseGptImage2(source: PromptDataSource): Promise<PromptWithKey[]> {
  const cases: Record<string, string> = {};
  const res = await fetch(source.url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await res.json();

  if (source.caseFiles) {
    const markdownResults = await Promise.allSettled(
      source.caseFiles.map(file => fetch(`${source.baseUrl}/${file}`).then(r => r.ok ? r.text() : ''))
    );
    for (const result of markdownResults) {
      if (result.status === 'fulfilled' && result.value) {
        collectGptImage2Cases(cases, result.value);
      }
    }
  }

  const results: PromptWithKey[] = [];
  if (Array.isArray(json.records)) {
    json.records.forEach((record: { title?: string; tweet_url?: string; image_dir?: string; category?: string }, idx: number) => {
      if (!record.title) return;
      const promptText = cases[record.tweet_url || ''];
      if (!promptText) return;
      const imageUrl = `${source.baseUrl}/${record.image_dir}/output.jpg`;
      results.push({
        id: `gpt-image-2-${idx}`,
        title: record.title,
        content: promptText,
        images: [imageUrl],
        tags: tagsFromCategory(record.category),
        contributor: '',
        notes: '',
        source: source.name,
        sourceUrl: source.sourceUrl,
        category: 'gpt-image-2',
        uniqueKey: `${source.name}-${idx}`
      });
    });
  }
  return results;
}

async function parseMarkdownAwesome(source: PromptDataSource): Promise<PromptWithKey[]> {
  const res = await fetch(source.url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const markdown = await res.text();
  const baseURL = source.baseUrl || '';
  const prompts: PromptWithKey[] = [];
  const sections = splitBeforeHeading(markdown, '## ');
  for (const section of sections) {
    const sectionTags = tagsFromHeading(firstMatch(section, /^##\s+(.+)$/m));
    const blocks = splitBeforeHeading(section, '### ');
    for (const block of blocks) {
      let title = firstMatch(block, /^###\s+(.+)$/m);
      title = title.replace(/\[([^\]]+)]\([^)]+\)/g, '$1').trim();
      const prompt = firstMatch(block, /\*\*提示词:\*\*\s*\r?\n\s*```[\w-]*\r?\n([\s\S]*?)\r?\n```/);
      if (!title || !prompt) continue;
      const category = inferCategory(title, prompt, sectionTags);
      const idx = prompts.length;
      prompts.push({
        id: `${source.name}-${idx}`,
        title,
        content: prompt.trim(),
        images: extractMarkdownImages(baseURL, block),
        tags: sectionTags,
        contributor: '',
        notes: '',
        source: source.name,
        sourceUrl: source.sourceUrl,
        category,
        uniqueKey: `${source.name}-${idx}`,
      });
    }
  }
  return prompts;
}

async function parseMarkdownGpt4o(source: PromptDataSource): Promise<PromptWithKey[]> {
  const res = await fetch(source.url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const markdown = await res.text();
  const baseURL = source.baseUrl || '';
  const prompts: PromptWithKey[] = [];
  const blocks = splitBeforeHeading(markdown, '### ');
  for (const block of blocks) {
    const title = firstMatch(block, /^###\s+(.+)$/m).trim();
    const prompt = firstMatch(block, /- \*\*提示词文本：\*\*\s*`([\s\S]*?)`/);
    if (!title || !prompt) continue;
    const idx = prompts.length;
    prompts.push({
      id: `${source.name}-${idx}`,
      title,
      content: prompt.trim(),
      images: extractMarkdownImages(baseURL, block),
      tags: ['gpt4o'],
      contributor: '',
      notes: '',
      source: source.name,
      sourceUrl: source.sourceUrl,
      category: 'gpt4o',
      uniqueKey: `${source.name}-${idx}`,
    });
  }
  return prompts;
}

async function parseMarkdownYouMind(source: PromptDataSource): Promise<PromptWithKey[]> {
  const res = await fetch(source.url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const markdown = await res.text();
  const baseURL = source.baseUrl || '';
  const modelTag = source.modelTag || '';
  const prompts: PromptWithKey[] = [];
  const blocks = splitBeforeHeading(markdown, '### ');
  for (const block of blocks) {
    const title = firstMatch(block, /^###\s+No\.\s*\d+:\s*(.+)$/m).trim();
    const prompt = firstMatch(block, /#### .*?提示词\s*\r?\n\s*```[\w-]*\r?\n([\s\S]*?)\r?\n```/);
    if (!title || !prompt) continue;
    const tags = youMindTags(title, modelTag);
    const category = inferCategory(title, prompt, tags);
    const idx = prompts.length;
    prompts.push({
      id: `${source.name}-${idx}`,
      title,
      content: prompt.trim(),
      images: extractMarkdownImages(baseURL, block),
      tags,
      contributor: '',
      notes: '',
      source: source.name,
      sourceUrl: source.sourceUrl,
      category,
      uniqueKey: `${source.name}-${idx}`,
    });
  }
  return prompts;
}

interface DavidWuItem {
  id?: string;
  title_cn?: string;
  title_en?: string;
  prompt?: string;
  image?: string;
  category_cn?: string;
  category?: string;
  author?: string;
  source?: string;
  needs_ref?: boolean;
  note?: string;
}

async function parseDavidWuJson(source: PromptDataSource): Promise<PromptWithKey[]> {
  const res = await fetch(source.url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await res.json();
  if (!Array.isArray(json)) return [];
  const baseURL = source.baseUrl || '';
  const prompts: PromptWithKey[] = [];
  for (const item of json as DavidWuItem[]) {
    const title = item.title_cn?.trim() || item.title_en?.trim();
    if (!title) continue;
    const prompt = item.prompt?.trim();
    if (!prompt) continue;
    const image = absoluteImage(baseURL, item.image || '');
    const tags: string[] = [];
    if (item.category_cn) tags.push(item.category_cn);
    if (item.category) tags.push(item.category);
    if (item.author) tags.push(item.author);
    if (item.source) tags.push(item.source);
    if (item.needs_ref) tags.push('需要参考图');
    const category = inferCategory(title, prompt, tags);
    const idx = prompts.length;
    prompts.push({
      id: `${source.name}-${item.id || idx}`,
      title,
      content: prompt,
      images: image ? [image] : [],
      tags: tags.filter(Boolean),
      contributor: item.author || '',
      notes: item.note || '',
      source: source.name,
      sourceUrl: source.sourceUrl,
      category,
      uniqueKey: `${source.name}-${idx}`,
    });
  }
  return prompts;
}

// --- Fetch all sources in parallel ---

function fetchSource(source: PromptDataSource): Promise<PromptWithKey[]> {
  switch (source.type) {
    case 'standard-json':
      return fetch(source.url, { signal: AbortSignal.timeout(30000) }).then(async response => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return parseStandardSource(await response.json(), source);
      });
    case 'nanobanana':
      return fetch(source.url)
        .then(res => res.ok ? res.json() : Promise.reject())
        .then(json => parseNanobanana(json, source));
    case 'gpt-image-2':
      return parseGptImage2(source);
    case 'markdown-awesome':
      return parseMarkdownAwesome(source);
    case 'markdown-gpt4o':
      return parseMarkdownGpt4o(source);
    case 'markdown-youmind':
      return parseMarkdownYouMind(source);
    case 'davidwu-json':
      return parseDavidWuJson(source);
    default:
      return Promise.resolve([]);
  }
}

export interface FetchResult {
  prompts: PromptWithKey[];
  categories: string[];
  sources: PromptDataSource[];
}

export async function fetchAllPromptSources(force = false): Promise<FetchResult> {
  const preferences = loadPromptSourcePreferences();
  const sources = listPromptSources().filter(source => !preferences.disabled.includes(source.name));
  const settled = await Promise.allSettled(
    sources.map(source => refreshPromptSource(source, force))
  );

  const categorySet = new Set<string>(DEFAULT_CATEGORIES.filter(c => c !== ALL_CATEGORY));
  const prompts: PromptWithKey[] = [];

  for (const result of settled) {
    if (result.status === 'fulfilled') {
      for (const p of result.value.prompts) {
        if (p.category) categorySet.add(p.category);
        prompts.push(p);
      }
    }
  }

  return {
    prompts,
    categories: [ALL_CATEGORY, ...Array.from(categorySet)],
    sources,
  };
}
