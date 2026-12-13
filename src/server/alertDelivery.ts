
import { randomUUID } from 'node:crypto';
import { createGmailAlertSender } from './gmailAlertSender.ts';
import type { IncidentAlert, LguNotificationRecord } from '../types/telemetry.ts';
import type { NotificationContact } from '../utils/accountContacts.ts';
import { buildAlertMessage, type AlertDeliveryChannel } from '../utils/alertMessage.ts';

export const ALERT_CHANNELS = ['Email', 'SMS'] as const;
type Channel = AlertDeliveryChannel;
type Environment = Record<string, string | undefined>;
type DeliveryRequest = () => Promise<{ accepted: boolean; httpStatus?: number }>;

export function createAlertDelivery(env: Environment, alert: IncidentAlert, contacts: NotificationContact, accountStationId?: string) {
  const { RESEND_API_KEY, RHIZOGUARD_ALERT_EMAIL_FROM, TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN } = env;
  const service = env.TWILIO_MESSAGING_SERVICE_SID?.trim();
  const from = env.TWILIO_FROM_NUMBER?.trim();
  const sender: Record<string, string> | undefined = service ? { MessagingServiceSid: service } : from && /^\+[1-9]\d{7,14}$/.test(from) ? { From: from } : undefined;
  const { subject, body, smsBody } = buildAlertMessage(alert, accountStationId, env.APP_URL);
  const channels: Partial<Record<Channel, DeliveryRequest>> = {};
  const gmail = createGmailAlertSender(env);

  if (gmail) {
    channels.Email = async () => ({ accepted: await gmail.send(contacts.gmail, subject, body) });
  } else if (RESEND_API_KEY && RHIZOGUARD_ALERT_EMAIL_FROM) {
    channels.Email = async () => providerResult('Email', await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + RESEND_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: RHIZOGUARD_ALERT_EMAIL_FROM, to: [contacts.gmail], subject, text: body }),
      signal: AbortSignal.timeout(8000),
      redirect: 'error',
    }));
  }

  if (/^AC[a-f\d]{32}$/i.test(TWILIO_ACCOUNT_SID ?? '') && TWILIO_AUTH_TOKEN && sender) {
    const token = Buffer.from(TWILIO_ACCOUNT_SID + ':' + TWILIO_AUTH_TOKEN).toString('base64');
    channels.SMS = async () => providerResult('SMS', await fetch('https://api.twilio.com/2010-04-01/Accounts/' + TWILIO_ACCOUNT_SID + '/Messages.json', {
      method: 'POST',
      headers: { Authorization: 'Basic ' + token, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ ...sender, To: contacts.phone, Body: smsBody }),
      signal: AbortSignal.timeout(8000),
      redirect: 'error',
    }));
  }

  return channels;
}

async function providerResult(channel: Channel, response: Response) {
  if (!response.ok) return { accepted: false, httpStatus: response.status };
  const result = await response.json() as { id?: string; sid?: string; status?: string };
  const accepted = channel === 'Email'
    ? Boolean(result.id)
    : Boolean(result.sid) && result.status !== 'failed' && result.status !== 'undelivered';
  return { accepted, httpStatus: response.status };
}

export async function sendAlertChannel(
  alertId: string,
  channel: Channel,
  request: DeliveryRequest,
  recipient: string,
): Promise<LguNotificationRecord> {
  const start = performance.now();
  let status: LguNotificationRecord['status'] = 'Failed';
  let httpStatus: number | undefined;
  try {
    const result = await request();
    httpStatus = result.httpStatus;
    if (result.accepted) status = 'Sent';
  } catch {
    // Network or provider errors leave the channel available for a manual retry.
  }
  return {
    id: randomUUID(),
    alert_id: alertId,
    channel,
    recipient,
    dispatched_at: new Date().toISOString(),
    status,
    latency_ms: Math.round(performance.now() - start),
    http_status: httpStatus,
  };
}
