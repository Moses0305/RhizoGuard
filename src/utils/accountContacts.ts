import { getStationId } from './stations';

export interface NotificationContact {
  gmail: string;
  phone: string;
}

export interface StationContact extends NotificationContact {
  name: string;
}

export interface AccountContacts extends NotificationContact {
  stationId: string;
}

export const EMPTY_ACCOUNT_CONTACTS: AccountContacts = { stationId: '', gmail: '', phone: '' };

export function validateNotificationContact(input: { gmail?: unknown; phone?: unknown }):
  { ok: true; contact: NotificationContact } | { ok: false; error: string } {
  const gmail = typeof input.gmail === 'string' ? input.gmail.trim().toLowerCase() : '';
  let phone = typeof input.phone === 'string' ? input.phone.trim().replace(/[ ()-]/g, '') : '';
  if (/^09\d{9}$/.test(phone)) phone = '+63' + phone.slice(1);
  if (!/^[a-z0-9]+(?:\.[a-z0-9]+)*(?:\+[a-z0-9._-]+)?@gmail\.com$/.test(gmail) || gmail.length > 254) {
    return { ok: false, error: 'Enter a valid Gmail address ending in @gmail.com.' };
  }
  if (!/^\+[1-9]\d{7,14}$/.test(phone)) {
    return { ok: false, error: 'Enter a mobile number with its country code, or a Philippine number beginning with 09.' };
  }
  return { ok: true, contact: { gmail, phone } };
}

export function validateAccountContacts(input: Partial<Record<keyof AccountContacts, unknown>>):
  { ok: true; contacts: AccountContacts } | { ok: false; error: string } {
  const stationId = getStationId(input.stationId);
  if (!stationId) return { ok: false, error: 'Choose Station 01 or Station 02.' };
  const recipient = validateNotificationContact(input);
  if (!recipient.ok) return recipient;
  return { ok: true, contacts: { stationId, ...recipient.contact } };
}
