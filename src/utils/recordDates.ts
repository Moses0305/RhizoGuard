export function stationDayStart(date: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return NaN;
  const at = Date.parse(date + 'T00:00:00+08:00');
  return Number.isFinite(at) && new Date(at + 8 * 60 * 60 * 1000).toISOString().slice(0, 10) === date ? at : NaN;
}

export const DAY_MS = 86_400_000;

export function inStationDateRange(timestamp: string, from: string, through: string): boolean {
  const at = Date.parse(timestamp);
  return (!from || at >= stationDayStart(from)) && (!through || at < stationDayStart(through) + DAY_MS);
}
