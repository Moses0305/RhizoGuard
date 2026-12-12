import type { IncidentAlert } from '../types/telemetry';

export type AlertDeliveryChannel = 'Email' | 'SMS';

export interface AlertDraftRecipient {
  channel: AlertDeliveryChannel;
  name: string;
  address: string;
}

export function buildAlertMessage(alert: IncidentAlert, accountStationId?: string) {
  const title = alert.title.replace(/[\r\n]+/g, ' ').slice(0, 125);
  const subject = 'RhizoGuard ' + alert.severity + ' alert: ' + title;
  const body = [
    subject,
    'Source station: ' + alert.station_id,
    ...(accountStationId ? ['Account station: ' + accountStationId] : []),
    'Alert ID: ' + alert.id,
    'Recorded: ' + alert.timestamp,
    'Source: ' + alert.source,
    alert.description,
  ].join('\n');
  return { subject, body, smsBody: body.slice(0, 720) };
}
