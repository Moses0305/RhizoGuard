import type { IncidentAlert } from '../types/telemetry';

const labels = ['Open critical alerts', 'Requires attention', 'Today', 'Earlier'];
const stationDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', dateStyle: 'short' });

export function prioritizeAlerts(alerts: IncidentAlert[], now = new Date()) {
  const groups: IncidentAlert[][] = labels.map(() => []);
  const today = stationDay.format(now);
  for (const alert of [...alerts].sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))) {
    const timestamp = Date.parse(alert.timestamp);
    const group = !alert.acknowledged && alert.severity === 'critical' ? 0
      : !alert.acknowledged && alert.severity === 'warning' ? 1
      : Number.isFinite(timestamp) && stationDay.format(timestamp) === today ? 2 : 3;
    groups[group].push(alert);
  }
  return groups.flatMap((group, i) => group.map((alert, index) => ({
    alert,
    heading: index === 0 ? labels[i] : undefined,
  })));
}

export function recommendedAlertAction(alert: IncidentAlert): string {
  if (alert.source === 'ESP32_HYDROLOGY') return 'Check the latest readings and verify the sensor on site.';
  if (alert.source === 'DEVICE_HEARTBEAT') return 'Check the gateway’s power and uplink.';
  if (alert.capture_id) return 'Review the sighting and confirm the field observation.';
  return 'Review the station record and record the outcome.';
}

export function notificationSummary(records: IncidentAlert['notifications']): string {
  const direct = (['Email', 'SMS'] as const).flatMap((channel) => {
    const latest = new Map<string, IncidentAlert['notifications'][number]>();
    for (const record of records) {
      if (record.channel === channel && !latest.has(record.recipient)) latest.set(record.recipient, record);
    }
    if (!latest.size) return [];
    const results = [...latest.values()];
    if (results.length === 1) return [channel + ': ' + results[0].status];
    const accepted = results.filter((record) => record.status !== 'Failed').length;
    return [channel + ': ' + accepted + '/' + results.length + ' sent'];
  });
  return direct.length ? direct.join(' · ') : records[0]?.status ?? 'Pending';
}
