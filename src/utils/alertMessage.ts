import type { IncidentAlert } from '../types/telemetry';

export type AlertDeliveryChannel = 'Email' | 'SMS';

export interface AlertDraftRecipient {
  channel: AlertDeliveryChannel;
  name: string;
  address: string;
}

export function buildAlertMessage(alert: IncidentAlert, accountStationId?: string, appUrl?: string) {
  const title = alert.title.replace(/[\r\n]+/g, ' ').slice(0, 125);
  const subject = 'RhizoGuard ' + alert.severity + ' alert: ' + title;
  let evidence: string | undefined;
  if (appUrl && alert.capture_id) {
    try {
      const url = new URL(appUrl);
      if (url.protocol === 'https:' || url.protocol === 'http:') {
        url.searchParams.set('sighting', alert.capture_id);
        evidence = url.toString();
      }
    } catch {
      // Leave out the link until the deployment URL is configured.
    }
  }
  const body = [
    subject,
    'Source station: ' + alert.station_id,
    ...(accountStationId ? ['Account station: ' + accountStationId] : []),
    'Alert ID: ' + alert.id,
    'Recorded: ' + alert.timestamp,
    'Source: ' + alert.source,
    ...(evidence ? ['Sighting evidence: ' + evidence] : []),
    alert.description,
  ].join('\n');
  return { subject, body, smsBody: body.slice(0, 720) };
}
