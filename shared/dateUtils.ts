/**
 * Calculates an accurate ISO posted date from LinkedIn's datetime attribute and relative text.
 * Supports 24h scan heuristics where LinkedIn omits exact hour granularity.
 */
export function calculateAccuratePostedDate(
  datetimeAttr?: string,
  relativeText?: string,
  is24hScan: boolean = true,
  nowMs: number = Date.now()
): string {
  const rel = (relativeText || '').toLowerCase().trim();

  const minMatch = rel.match(/(\d+)\s*(?:minute|min)s?\s*ago/);
  if (minMatch) {
    const mins = parseInt(minMatch[1], 10);
    return new Date(nowMs - mins * 60 * 1000).toISOString();
  }

  if (rel.includes('just now') || rel.includes('moment')) {
    return new Date(nowMs).toISOString();
  }

  const hrMatch = rel.match(/(\d+)\s*(?:hour|hr)s?\s*ago/);
  if (hrMatch) {
    const hrs = parseInt(hrMatch[1], 10);
    return new Date(nowMs - hrs * 3600 * 1000).toISOString();
  }

  if (rel === '1 day ago' || rel === 'yesterday' || rel.startsWith('1 day')) {
    const hoursBack = is24hScan ? 20 : 25;
    return new Date(nowMs - hoursBack * 3600 * 1000).toISOString();
  }

  const daysMatch = rel.match(/(\d+)\s*days?\s*ago/);
  if (daysMatch) {
    const days = parseInt(daysMatch[1], 10);
    return new Date(nowMs - days * 24 * 3600 * 1000).toISOString();
  }

  const weeksMatch = rel.match(/(\d+)\s*weeks?\s*ago/);
  if (weeksMatch) {
    const weeks = parseInt(weeksMatch[1], 10);
    return new Date(nowMs - weeks * 7 * 24 * 3600 * 1000).toISOString();
  }

  const monthsMatch = rel.match(/(\d+)\s*months?\s*ago/);
  if (monthsMatch) {
    const months = parseInt(monthsMatch[1], 10);
    return new Date(nowMs - months * 30 * 24 * 3600 * 1000).toISOString();
  }

  if (is24hScan && !rel.includes('week') && !rel.includes('month') && !rel.includes('year') && !rel.includes('day')) {
    return new Date(nowMs - 12 * 3600 * 1000).toISOString();
  }

  if (datetimeAttr) {
    const parsed = Date.parse(datetimeAttr);
    if (!Number.isNaN(parsed)) {
      return new Date(parsed).toISOString();
    }
  }

  return new Date(nowMs).toISOString();
}

export function formatRelativeTime(isoString?: string | null, fallbackText?: string): string {
  if (!isoString) return fallbackText || 'Recently';
  const dateMs = Date.parse(isoString);
  if (Number.isNaN(dateMs)) return fallbackText || 'Recently';
  const diffSec = Math.max(0, Math.floor((Date.now() - dateMs) / 1000));
  if (diffSec < 60) return 'Just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  const weeks = Math.floor(days / 7);
  if (weeks < 5) return `${weeks}w ago`;
  const months = Math.floor(days / 30);
  return `${Math.max(1, months)}mo ago`;
}

export function formatCompactNumber(val: number | undefined | null): string {
  const n = Number(val ?? 0);
  if (!Number.isFinite(n)) return '0';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return n.toLocaleString();
}
