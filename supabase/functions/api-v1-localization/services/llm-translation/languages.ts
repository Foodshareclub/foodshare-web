/**
 * Language-code mappings per provider (extracted from llm-translation.ts; pure).
 */

export function mapToDeepLLanguage(lang: string): string {
  const mapping: Record<string, string> = {
    "en": "EN",
    "ru": "RU",
    "es": "ES",
    "fr": "FR",
    "de": "DE",
    "it": "IT",
    "pt": "PT-BR",
    "ja": "JA",
    "ko": "KO",
    "zh": "ZH",
    "ar": "AR",
    "nl": "NL",
    "pl": "PL",
    "tr": "TR",
    "uk": "UK",
    "cs": "CS",
    "da": "DA",
    "fi": "FI",
    "el": "EL",
    "hu": "HU",
    "id": "ID",
    "no": "NB",
    "ro": "RO",
    "sk": "SK",
    "sv": "SV",
    "th": "TH",
    "vi": "VI",
    "hi": "HI",
  };
  return mapping[lang.toLowerCase()] || lang.toUpperCase();
}

export function mapToGoogleLanguage(lang: string): string {
  const mapping: Record<string, string> = {
    "zh": "zh-CN", // Simplified Chinese
    "pt": "pt-BR", // Brazilian Portuguese
  };
  return mapping[lang.toLowerCase()] || lang.toLowerCase();
}

export function mapToMicrosoftLanguage(lang: string): string {
  const mapping: Record<string, string> = {
    "zh": "zh-Hans", // Simplified Chinese
    "pt": "pt-br", // Brazilian Portuguese
  };
  return mapping[lang.toLowerCase()] || lang.toLowerCase();
}

export function mapToAmazonLanguage(lang: string): string {
  const mapping: Record<string, string> = {
    "zh": "zh", // Simplified Chinese
    "pt": "pt-BR", // Brazilian Portuguese
  };
  return mapping[lang.toLowerCase()] || lang.toLowerCase();
}
