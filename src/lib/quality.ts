const QUALITY_ALIASES: Array<[RegExp, number]> = [
  [/\b(?:8k|4320(?:p)?|7680\s*x\s*4320)\b/i, 4320],
  [/\b(?:4k|uhd|2160(?:p)?|3840\s*x\s*2160)\b/i, 2160],
  [/\b(?:2k|qhd|1440(?:p)?|2560\s*x\s*1440)\b/i, 1440],
  [/\b(?:1080(?:p)?|1920\s*x\s*1080|full\s*hd|fhd)\b/i, 1080],
  [/\b(?:720(?:p)?|1280\s*x\s*720|hd)\b/i, 720],
  [/\b576(?:p)?\b/i, 576],
  [/\b540(?:p)?\b/i, 540],
  [/\b480(?:p)?\b/i, 480],
  [/\b360(?:p)?\b/i, 360]
];

/** Returns the vertical pixel resolution represented by a provider label or metadata value. */
export function qualityRank(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value > 0 ? Math.round(value) : 0;
  const text = String(value ?? '').toLowerCase().replace(/[_-]+/g, ' ');
  for (const [pattern, height] of QUALITY_ALIASES) {
    if (pattern.test(text)) return height;
  }
  const dimensions = text.match(/\b\d{3,4}\s*x\s*(\d{3,4})\b/);
  if (dimensions) return Number(dimensions[1]);
  const numeric = text.match(/\b(4320|2160|1440|1080|720|576|540|480|360)\b/);
  return numeric ? Number(numeric[1]) : 0;
}

/** Canonical quality label for menus and source comparisons. */
export function normalizeQualityLabel(value: unknown): string {
  const rank = qualityRank(value);
  return rank ? rank + 'p' : '';
}
