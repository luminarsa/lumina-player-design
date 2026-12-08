const NON_LANGUAGE_TOKENS = new Set([
  '', 'null', 'none', 'n/a', 'na', 'und', 'unknown', 'auto', 'default',
  'orig', 'original', 'multi', 'dual', 'dub', 'sub', 'subs',
  'hevc', 'h264', 'h265', 'x264', 'x265', 'av1', 'vp9', 'mpeg',
  'aac', 'ac3', 'eac3', 'dts', 'atmos', 'truehd',
  'uhd', '4k', '2k', 'fhd', 'hd', 'sd', 'hdr', 'hdr10', 'dv', 'dolby',
  'cam', 'ts', 'hdcam', 'watchout', 'verified', 'ad-free'
]);

const LANGUAGE_ALIASES: Record<string, string> = {
  en: 'en', eng: 'en', english: 'en', 'en-us': 'en', 'en-gb': 'en', 'en-au': 'en', 'en-ca': 'en',
  es: 'es', spa: 'es', spanish: 'es', espanol: 'es', 'español': 'es', castellano: 'es', latino: 'es',
  fr: 'fr', fra: 'fr', fre: 'fr', french: 'fr', francais: 'fr', 'français': 'fr',
  de: 'de', deu: 'de', ger: 'de', german: 'de', deutsch: 'de',
  hi: 'hi', hin: 'hi', hindi: 'hi', 'हिन्दी': 'hi', 'हिंदी': 'hi',
  ja: 'ja', jpn: 'ja', japanese: 'ja', '日本語': 'ja',
  ko: 'ko', kor: 'ko', korean: 'ko', '한국어': 'ko',
  ar: 'ar', ara: 'ar', arabic: 'ar', 'اَلْعَرَبِيَّةُ': 'ar', 'العربية': 'ar',
  pt: 'pt', por: 'pt', portuguese: 'pt', portugues: 'pt', 'português': 'pt', 'pt-br': 'pt', 'pt-pt': 'pt',
  zh: 'zh', zho: 'zh', chi: 'zh', chinese: 'zh', mandarin: 'zh', cantonese: 'zh', '中文': 'zh',
  bn: 'bn', ben: 'bn', bengali: 'bn', bangla: 'bn', 'বাংলা': 'bn',
  ur: 'ur', urd: 'ur', urdu: 'ur', 'اُردُو': 'ur', 'اردو': 'ur',
  id: 'id', ind: 'id', indonesian: 'id', 'bahasa indonesia': 'id',
  ms: 'ms', msa: 'ms', may: 'ms', malay: 'ms', 'bahasa melayu': 'ms',
  fil: 'fil', tl: 'fil', tgl: 'fil', filipino: 'fil', tagalog: 'fil', pilipino: 'fil',
  kn: 'kn', kan: 'kn', kannada: 'kn', 'ಕನ್ನಡ': 'kn',
  ta: 'ta', tam: 'ta', tamil: 'ta', 'தமிழ்': 'ta',
  te: 'te', tel: 'te', telugu: 'te', 'తెలుగు': 'te',
  ml: 'ml', mal: 'ml', malayalam: 'ml', 'മലയാളം': 'ml',
  mr: 'mr', mar: 'mr', marathi: 'mr',
  pa: 'pa', pan: 'pa', punjabi: 'pa',
  gu: 'gu', guj: 'gu', gujarati: 'gu',
  it: 'it', ita: 'it', italian: 'it', italiano: 'it',
  ru: 'ru', rus: 'ru', russian: 'ru', 'русский': 'ru',
  tr: 'tr', tur: 'tr', turkish: 'tr', 'türkçe': 'tr',
  nl: 'nl', nld: 'nl', dut: 'nl', dutch: 'nl', nederlands: 'nl',
  pl: 'pl', pol: 'pl', polish: 'pl', polski: 'pl',
  vi: 'vi', vie: 'vi', vietnamese: 'vi', 'tiếng việt': 'vi',
  th: 'th', tha: 'th', thai: 'th', 'ไทย': 'th',
  sv: 'sv', swe: 'sv', swedish: 'sv',
  no: 'no', nor: 'no', norwegian: 'no',
  da: 'da', dan: 'da', danish: 'da',
  fi: 'fi', fin: 'fi', finnish: 'fi',
  el: 'el', ell: 'el', gre: 'el', greek: 'el',
  he: 'he', heb: 'he', iw: 'he', hebrew: 'he',
  uk: 'uk', ukr: 'uk', ukrainian: 'uk',
  ro: 'ro', ron: 'ro', rum: 'ro', romanian: 'ro',
  hu: 'hu', hun: 'hu', hungarian: 'hu',
  cs: 'cs', ces: 'cs', cze: 'cs', czech: 'cs',
  fa: 'fa', fas: 'fa', per: 'fa', persian: 'fa', farsi: 'fa',
  ne: 'ne', nep: 'ne', nepali: 'ne',
  si: 'si', sin: 'si', sinhala: 'si'
};

const DISPLAY_OVERRIDES: Record<string, string> = {
  en: 'English',
  hi: 'Hindi',
  es: 'Spanish',
  fr: 'French',
  de: 'German',
  pt: 'Portuguese',
  ar: 'Arabic',
  bn: 'Bengali',
  ur: 'Urdu',
  id: 'Indonesian',
  ms: 'Malay',
  fil: 'Filipino',
  kn: 'Kannada',
  ta: 'Tamil',
  te: 'Telugu',
  ml: 'Malayalam',
  ja: 'Japanese',
  ko: 'Korean',
  zh: 'Chinese',
  it: 'Italian',
  ru: 'Russian',
  tr: 'Turkish',
  nl: 'Dutch',
  pl: 'Polish',
  vi: 'Vietnamese',
  th: 'Thai'
};

const PROVIDER_LANGUAGE_HINTS: Array<[RegExp, string]> = [
  [/\benglish\b/i, 'en'],
  [/\bhindi\b/i, 'hi'],
  [/\bkannada\b/i, 'kn'],
  [/\btamil\b/i, 'ta'],
  [/\btelugu\b/i, 'te'],
  [/\bmalayalam\b/i, 'ml'],
  [/\bmarathi\b/i, 'mr'],
  [/\bpunjabi\b/i, 'pa'],
  [/\bbengali\b/i, 'bn'],
  [/\bspanish\b|\bespanol\b|\bespañol\b|\blatino\b/i, 'es'],
  [/\bfrench\b|\bfrancais\b|\bfrançais\b/i, 'fr'],
  [/\bgerman\b|\bdeutsch\b/i, 'de'],
  [/\bportuguese\b|\bportuguês\b/i, 'pt'],
  [/\barabic\b/i, 'ar'],
  [/\bjapanese\b/i, 'ja'],
  [/\bkorean\b/i, 'ko'],
  [/\bchinese\b|\bmandarin\b/i, 'zh'],
  [/\bindonesian\b/i, 'id'],
  [/\bmalay\b/i, 'ms'],
  [/\bfilipino\b|\btagalog\b/i, 'fil'],
  [/\burdu\b/i, 'ur'],
  [/\bitalian\b/i, 'it'],
  [/\brussian\b/i, 'ru'],
  [/\bturkish\b/i, 'tr']
];

let displayNames: Intl.DisplayNames | null = null;
function getDisplayNames() {
  if (!displayNames && typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function') {
    displayNames = new Intl.DisplayNames(['en'], { type: 'language' });
  }
  return displayNames;
}

export function normalizeLanguageCode(value: unknown): string {
  if (typeof value !== 'string' && typeof value !== 'number') return 'und';
  const raw = String(value).trim().toLowerCase().replace(/_/g, '-');
  if (!raw || NON_LANGUAGE_TOKENS.has(raw)) return 'und';
  if (LANGUAGE_ALIASES[raw]) return LANGUAGE_ALIASES[raw];

  const base = raw.split('-')[0];
  if (!base || NON_LANGUAGE_TOKENS.has(base)) return 'und';
  if (LANGUAGE_ALIASES[base]) return LANGUAGE_ALIASES[base];
  if (/^[a-z]{2,3}$/.test(base)) return base;
  return 'und';
}

export function detectLanguageFromHint(text: unknown): string {
  if (typeof text !== 'string' || !text.trim()) return 'und';
  for (const [pattern, code] of PROVIDER_LANGUAGE_HINTS) {
    if (pattern.test(text)) return code;
  }
  return 'und';
}

export function isEnglishCode(value: unknown): boolean {
  return normalizeLanguageCode(value) === 'en';
}

export function languageDisplayName(codeOrName: string): string {
  const code = normalizeLanguageCode(codeOrName);
  if (code === 'und') {
    const trimmed = String(codeOrName || '').trim();
    return trimmed && !NON_LANGUAGE_TOKENS.has(trimmed.toLowerCase()) ? trimmed : 'English';
  }
  if (DISPLAY_OVERRIDES[code]) return DISPLAY_OVERRIDES[code];
  try {
    return getDisplayNames()?.of(code) || code.toUpperCase();
  } catch {
    return code.toUpperCase();
  }
}
