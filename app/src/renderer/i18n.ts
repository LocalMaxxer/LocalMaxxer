import { ZH_CN } from './zh-CN.js';

export type Locale = 'en' | 'zh-CN';

export const LANGUAGES: { value: Locale; label: string }[] = [
  { value: 'en', label: 'English' },
  { value: 'zh-CN', label: '简体中文' },
];

const STORAGE_KEY = 'lmx.lang';
const CATALOGS: Record<Exclude<Locale, 'en'>, Record<string, string>> = { 'zh-CN': ZH_CN };

function normalize(value: string | null | undefined): Locale | null {
  if (!value) return null;
  return /^zh(?:[-_]|$)/i.test(value) ? 'zh-CN' : /^en(?:[-_]|$)/i.test(value) ? 'en' : null;
}

function initialLocale(): Locale {
  try {
    const saved = normalize(localStorage.getItem(STORAGE_KEY));
    if (saved) return saved;
  } catch {
  }
  for (const tag of [navigator.language, ...(navigator.languages ?? [])]) {
    const detected = normalize(tag);
    if (detected) return detected;
  }
  return 'en';
}

let locale: Locale = initialLocale();
document.documentElement.lang = locale;

export function getLocale(): Locale {
  return locale;
}

export function setLocale(next: Locale): void {
  locale = next;
  document.documentElement.lang = next;
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
  }
}

export function nextLocale(): Locale {
  return locale === 'zh-CN' ? 'en' : 'zh-CN';
}

/**
 * Translate a complete UI string. Missing strings deliberately fall back to
 * English, so new screens remain usable before their translations are added.
 * Only call this for interface copy, never for chat messages or model output.
 */
export function t(text: string, vars?: Record<string, string | number>): string {
  if (locale === 'en') return text;
  const catalog = CATALOGS[locale];
  const key = text.replace(/\s+/g, ' ').trim();
  let out = catalog[key] ?? text;
  if (vars) {
    out = out.replace(/\{(\w+)\}/g, (match, name: string) => (name in vars ? String(vars[name]) : match));
  }
  return out;
}
