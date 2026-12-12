import { useEffect, useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import { AccountContactFields } from './AccountContactFields';
import { DashboardDialog } from './DashboardDialog';
import { accountNotificationProfile } from '../services/aiClient';
import { EMPTY_ACCOUNT_CONTACTS, validateAccountContacts } from '../utils/accountContacts';
import type { RegisteredAccountSummary } from '../types/telemetry';
import { getStationId } from '../utils/stations';

export function NotificationContactsDialog({ account, onClose, onSaved }: {
  account?: RegisteredAccountSummary;
  onClose: () => void;
  onSaved: (stationId: string) => void;
}) {
  const [contacts, setContacts] = useState(EMPTY_ACCOUNT_CONTACTS);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [loaded, setLoaded] = useState(false);
  const [stationLocked, setStationLocked] = useState(false);
  const accountId = account?.id;
  useEffect(() => {
    let active = true;
    void accountNotificationProfile(undefined, accountId).then((result) => {
      if (!active) return;
      if (result.ok) {
        setContacts(result.contacts ?? EMPTY_ACCOUNT_CONTACTS);
        setStationLocked(!accountId && Boolean(getStationId(result.contacts?.stationId)));
      }
      else setError(result.error);
      setLoaded(result.ok);
      setLoading(false);
    });
    return () => { active = false; };
  }, [accountId]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!loaded || saving) return;
    const checked = validateAccountContacts(contacts);
    if (!checked.ok) {
      setError(checked.error);
      return;
    }
    setError(undefined);
    setSaving(true);
    const result = await accountNotificationProfile(checked.contacts, accountId);
    setSaving(false);
    if (result.ok && result.contacts) onSaved(result.contacts.stationId);
    else setError(result.error ?? 'The contacts could not be saved.');
  }

  return (
    <DashboardDialog titleId="notification-contacts-title" onClose={onClose}>
      <form onSubmit={(event) => void save(event)} className="space-y-4 p-5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="section-heading" id="notification-contacts-title">{account ? 'Edit notification contacts' : 'Notification contacts'}</h2>
          <button type="button" className="icon-control" data-dialog-focus aria-label="Close notification contacts" onClick={onClose}><X className="h-4 w-4" /></button>
        </div>
        {account && <p className="text-sm font-semibold">{account.displayName} · {account.username}</p>}
        <p className="text-sm text-[var(--muted)]">{account
          ? 'Update this staff member’s station assignment and contact details.'
          : 'Manage your staff contact details. Ask an Admin if you need to change your assigned station.'}</p>
        <AccountContactFields value={contacts} onChange={setContacts} stationLocked={stationLocked} disabled={loading || saving || !loaded} />
        {error && <p role="alert" className="text-sm text-[var(--critical)]">{error}</p>}
        <button type="submit" className="primary-action px-4 text-sm font-semibold" disabled={loading || saving || !loaded}>
          {saving ? 'Saving…' : 'Save contacts'}
        </button>
      </form>
    </DashboardDialog>
  );
}
