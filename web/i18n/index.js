// Zero-dependency frontend i18n loader and helpers for Cal PWA.
// To add a new language: add web/i18n/<code>.js, register it here, and add data/base-foods-<code>.json.

import { en } from './en.js';
import { it } from './it.js';

export const SUPPORTED_LOCALES = ['en', 'it'];
export const DEFAULT_LOCALE = 'en';

export const DICTIONARIES = Object.freeze({ en, it });

export function resolveLocale(prefLang, navLang) {
  if (typeof prefLang === 'string') {
    const p = prefLang.trim().toLowerCase();
    if (SUPPORTED_LOCALES.includes(p)) return p;
  }
  const nav = typeof navLang === 'string'
    ? navLang.trim().toLowerCase()
    : (typeof navigator !== 'undefined' ? String(navigator.language || '').trim().toLowerCase() : '');
  if (nav.startsWith('it')) return 'it';
  return DEFAULT_LOCALE;
}

export function t(locale, key, vars = null) {
  const dict = DICTIONARIES[locale] || DICTIONARIES[DEFAULT_LOCALE];
  let str = Object.hasOwn(dict, key)
    ? dict[key]
    : (Object.hasOwn(DICTIONARIES.en, key) ? DICTIONARIES.en[key] : key);
  if (vars && typeof vars === 'object') {
    for (const [k, v] of Object.entries(vars)) {
      str = str.replaceAll(`{${k}}`, String(v ?? ''));
    }
  }
  return str;
}

export function formatDateLabel(dayStr, todayStr, locale = DEFAULT_LOCALE) {
  if (dayStr === todayStr) return t(locale, 'date.today');
  const [y, m, d] = String(dayStr || '').split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const [ty, tm, td] = String(todayStr || '').split('-').map(Number);
  const today = new Date(ty, tm - 1, td);
  const diffDays = Math.round((dt - today) / 86400000);
  if (diffDays === -1) return t(locale, 'date.yesterday');
  if (diffDays === 1) return t(locale, 'date.tomorrow');
  const intlLocale = locale === 'it' ? 'it-IT' : 'en-GB';
  return new Intl.DateTimeFormat(intlLocale, { weekday: 'short', day: 'numeric', month: 'short' }).format(dt);
}

export function formatDecimal1(n, locale = DEFAULT_LOCALE) {
  const s = String((Math.round((Number(n) || 0) * 10) / 10) || 0);
  return locale === 'it' ? s.replace('.', ',') : s;
}

export function formatItemCount(count, locale = DEFAULT_LOCALE) {
  return count === 1 ? t(locale, 'oggi.item_one', { count }) : t(locale, 'oggi.item_other', { count });
}
