/**
 * Texts. Names, options and their help come in every language the plugin
 * declares; what the screen's card says while it runs (connected, waiting,
 * an error and what to do about it) in English and Spanish, the rest
 * falling back to English, as Kiosko's own device messages do.
 */
import type { Localized } from '@kiosko/sdk';

export const LANGUAGES = ['en', 'es', 'de', 'zh-Hant', 'zh-Hans'];

/** A text in the plugin's five languages: English, Spanish, German, Simplified and Traditional Chinese. */
export const L = (en: string, es: string, de: string, hans: string, hant: string): Localized => ({ en, es, de, 'zh-Hans': hans, 'zh-Hant': hant });

/** Pieces of a status line, in each language that any of them has, joined with "; ". */
export function join(...parts: (Localized | string | null | undefined)[]): Localized {
  const given = parts.filter((p): p is Localized => !!p);
  const langs = new Set<string>(['en']);
  for (const p of given) if (typeof p !== 'string') for (const k of Object.keys(p)) langs.add(k);
  const pick = (p: Localized, lang: string): string => (typeof p === 'string' ? p : (p[lang] ?? p.en ?? ''));
  const out: Record<string, string> = {};
  for (const lang of langs) out[lang] = given.map((p) => pick(p, lang)).join('; ');
  return out as Localized;
}

/** What a kind of panel is called on the card: "Turing USB panel", "pantalla Turing USB". */
export interface Noun {
  en: string;
  es: string;
}

export const says = {
  connected: (what: string): Localized => ({ en: `connected: ${what}`, es: `conectada: ${what}` }),
  retrying: (s: number): Localized => ({ en: `trying again in ${s} s`, es: `se vuelve a intentar en ${s} s` }),
  several: (n: number): Localized => ({
    en: `${n} panels of this kind are plugged in: using the first; give its serial number to choose`,
    es: `hay ${n} pantallas de este tipo enchufadas: se usa la primera; indica su número de serie para elegir`,
  }),
  none: (n: Noun): Localized => ({ en: `no ${n.en} plugged in; waiting for it`, es: `no hay ninguna ${n.es} enchufada; esperándola` }),
  noSerial: (n: Noun, serial: string): Localized => ({
    en: `no ${n.en} with serial number ${serial} plugged in; waiting for it`,
    es: `no hay ninguna ${n.es} con número de serie ${serial} enchufada; esperándola`,
  }),
  noPort: (port: string): Localized => ({ en: `${port} is not there; waiting for it`, es: `${port} no está; esperándolo` }),
};
