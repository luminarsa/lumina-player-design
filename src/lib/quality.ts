const QUALITY_ALIASES: Array<[RegExp, number]> = [
  [/\b(?:8k|4320(?:p)?|7680\s*x\s*4320)\b/i, 4320],
  [/\b(?:4k|uhd|2160(?:p)?|3840\s*x\s*2160)\b/i, 2160],
  [/\b(?:2k|qhd|1440(?:p)?|2560\s*x\s*1440)\b/i, 1440],
  [/\b(?:1080(?:p)?|1920\s*x\s*1080|full\s*hd|fhd)\b/i, 1080],
  [/\b(?:720(?:p)?|1280\s*x\s*720|hd)\b/i, 720],
  [/\b576(?:p)?\b/i, 576],
  [/\b540(?:p)?\b/i, 540],
  [/\b480(?:p)?\b/i, 480],
  [/\b380(?:p)?\b/i, 380],
  [/\b360(?:p)?\b/i, 360]
];

/**
 * Maps actual video pixel dimensions (including cinema aspect ratios such as
 * 3840x1600 4K or 1920x800 1080p) to canonical vertical quality tiers.
 */
export function resolutionRankFromDimensions(width: number, height: number): number {
  const w = Number.isFinite(width) && width > 0 ? width : 0;
  const h = Number.isFinite(height) && height > 0 ? height : 0;
  if (!w && !h) return 0;

  if (w >= 7600 || h >= 4300) return 4320;
  if (w >= 3800 || h >= 2100) return 2160;
  if (w >= 2500 || h >= 1400) return 1440;
  if (w >= 1900 || h >= 1050) return 1080;
  if (w >= 1200 || h >= 700) return 720;
  if (w >= 960 || h >= 540) return 540;
  if (w >= 800 || h >= 470) return 480;
  if (h >= 375) return 380;
  if (w >= 600 || h >= 340) return 360;
  return Math.round(h || w);
}

/** Returns the vertical pixel resolution tier represented by a provider label or metadata value. */
export function qualityRank(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 0 ? resolutionRankFromDimensions(0, Math.round(value)) : 0;
  }
  const text = String(value ?? '').toLowerCase().replace(/[_-]+/g, ' ');
  for (const [pattern, height] of QUALITY_ALIASES) {
    if (pattern.test(text)) return height;
  }
  const dimensions = text.match(/\b(\d{3,4})\s*x\s*(\d{3,4})\b/);
  if (dimensions) {
    return resolutionRankFromDimensions(Number(dimensions[1]), Number(dimensions[2]));
  }
  const numeric = text.match(/\b(4320|2160|1440|1080|720|576|540|480|380|360)\b/);
  return numeric ? Number(numeric[1]) : 0;
}

/** Canonical quality label for menus and source comparisons. */
export function normalizeQualityLabel(value: unknown): string {
  const rank = qualityRank(value);
  return rank ? rank + 'p' : '';
}

/** Compact badge label for quality summaries (maps 2160p -> 4K). */
export function formatQualityBadge(value: unknown): string {
  const rank = qualityRank(value);
  if (!rank) return 'SD';
  if (rank >= 4320) return '8K';
  if (rank >= 2160) return '4K';
  return `${rank}P`;
}

/** Human-readable quality label for quality picker items. */
export function formatQualityLabel(value: unknown): string {
  const rank = qualityRank(value);
  if (!rank) return 'Auto';
  if (rank >= 4320) return '8K (4320P)';
  if (rank >= 2160) return '4K (2160P)';
  return `${rank}P`;
}
