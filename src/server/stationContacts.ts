import { createHash } from 'node:crypto';
import { validateNotificationContact, type StationContact } from '../utils/accountContacts.ts';

export function stationContactRevision(contacts: StationContact[]): string {
  return createHash('sha256').update(JSON.stringify(contacts)).digest('hex');
}

export function validateStationContacts(input: unknown):
  { ok: true; contacts: StationContact[] } | { ok: false; error: string } {
  if (!Array.isArray(input)) return { ok: false, error: 'Provide a contact list for this station.' };
  const contacts: StationContact[] = [];
  const emails = new Set<string>();
  const phones = new Set<string>();
  for (const row of input) {
    const name = typeof row?.name === 'string' ? row.name.trim() : '';
    if (!name || name.length > 80) return { ok: false, error: 'Enter a name for each contact (up to 80 characters).' };
    const result = validateNotificationContact(row);
    if (!result.ok) return result;
    const { gmail, phone } = result.contact;
    if (emails.has(gmail) || phones.has(phone)) {
      return { ok: false, error: 'Each contact at a station must have a different Gmail address and mobile number.' };
    }
    emails.add(gmail);
    phones.add(phone);
    contacts.push({ name, ...result.contact });
  }
  return { ok: true, contacts };
}
