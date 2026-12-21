import type { StreamSource } from '../types';
import { qualityRank } from './quality';

export const MAX_INITIAL_SOURCE_ATTEMPTS = 4;

function startupTier(source: StreamSource): number {
  const rank = qualityRank(source.quality);
  if (rank >= 1080 && rank <= 1440) return 0;
  if (rank >= 720 && rank < 1080) return 1;
  if (rank === 0) return 2;
  if (rank > 1440) return 3;
  return 4;
}

/**
 * Rank only sources already proven to have an English audio declaration.
 * 1080p–1440p is the startup sweet spot; 4K+ remains available for later
 * upgrades rather than delaying the first picture.
 */
export function rankStartupCandidates(
  sources: StreamSource[],
  isEligible: (source: StreamSource) => boolean
): StreamSource[] {
  return sources
    .filter(isEligible)
    .map((source, index) => ({ source, index, tier: startupTier(source) }))
    .sort((a, b) =>
      a.tier - b.tier ||
      ((a.tier === 0 || a.tier === 1 || a.tier === 4)
        ? qualityRank(b.source.quality) - qualityRank(a.source.quality)
        : qualityRank(a.source.quality) - qualityRank(b.source.quality)) ||
      Number(b.source.urlKind === 'direct') - Number(a.source.urlKind === 'direct') ||
      a.index - b.index
    )
    .map(item => item.source);
}

/** Select the next untried candidate without reopening earlier failures. */
export function nextStartupCandidate(
  sources: StreamSource[],
  attemptedIds: Set<string>,
  isEligible: (source: StreamSource) => boolean
): StreamSource | undefined {
  return rankStartupCandidates(sources, isEligible)
    .find(source => !attemptedIds.has(source.id));
}
