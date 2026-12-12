export const STATIONS = [
  { id: 'RHIZO-STN-01', label: 'Station 01' },
  { id: 'RHIZO-STN-02', label: 'Station 02' },
] as const;

export type StationId = typeof STATIONS[number]['id'];

export function getStationId(value: unknown): StationId | undefined {
  const id = typeof value === 'string' ? value.trim().toUpperCase() : '';
  return STATIONS.find((station) => station.id === id)?.id;
}
