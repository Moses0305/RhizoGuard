import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Plus, Users } from 'lucide-react';
import { stationNotificationContacts } from '../services/aiClient';
import type { StationContact } from '../utils/accountContacts';
import { STATIONS } from '../utils/stations';
import { DeliveryContactFields } from './AccountContactFields';

function StationContactList({ station }: { station: typeof STATIONS[number] }) {
  const prefix = useId();
  const nextKey = useRef(0);
  const [rows, setRows] = useState<Array<StationContact & { key: number }>>([]);
  const [revision, setRevision] = useState('');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const applyRoster = useCallback((contacts: StationContact[], revisionId: string) => {
    setRows(contacts.map((contact) => ({ ...contact, key: nextKey.current++ })));
    setRevision(revisionId);
  }, []);

  const load = useCallback(async () => {
    setBusy(true);
    setNotice('');
    setError('');
    const result = await stationNotificationContacts(station.id);
    if (result.ok && result.contacts && result.revision) applyRoster(result.contacts, result.revision);
    else setError(result.error ?? 'The contacts could not be loaded.');
    setBusy(false);
  }, [applyRoster, station.id]);

  useEffect(() => { void load(); }, [load]);

  function changeRow(key: number, changes: Partial<StationContact>) {
    setNotice('');
    setRows((previous) => previous.map((row) => row.key === key ? { ...row, ...changes } : row));
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!revision || busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    const contacts = rows.map(({ name, gmail, phone }) => ({ name, gmail, phone }));
    const result = await stationNotificationContacts(station.id, { contacts, revision });
    if (result.ok && result.contacts && result.revision) {
      applyRoster(result.contacts, result.revision);
      setNotice('Contacts saved.');
    } else {
      setError(result.error ?? 'The contacts could not be saved.');
    }
    setBusy(false);
  }

  return (
    <form onSubmit={(event) => void save(event)} className="space-y-3 rounded-lg border border-[var(--line)] p-3" aria-labelledby={prefix + '-title'}>
      <h4 id={prefix + '-title'} className="font-semibold">{station.label} <span className="font-mono text-xs text-[var(--muted)]">{station.id}</span></h4>
      {busy && !revision && <p className="text-sm text-[var(--muted)]">Loading contacts…</p>}
      {revision && !rows.length && <p className="text-sm text-[var(--muted)]">No alert contacts saved for this station.</p>}
      {rows.map((row, index) => (
        <fieldset key={row.key} disabled={busy} className="rounded-md border border-[var(--line)] p-3">
          <legend className="px-1 text-xs font-semibold">Contact {index + 1}</legend>
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor={prefix + row.key} className="mb-1 block text-xs font-semibold">Name</label>
              <input id={prefix + row.key} type="text" value={row.name} required maxLength={80}
                onChange={(event) => changeRow(row.key, { name: event.target.value })}
                className="w-full rounded-lg border border-[var(--field-line)] bg-[var(--surface)] px-3 py-2.5 text-sm" />
            </div>
            <DeliveryContactFields value={row} onChange={(contact) => changeRow(row.key, contact)} disabled={busy} />
          </div>
          <button type="button" className="secondary-action mt-2 px-2 text-xs" onClick={() => {
            setNotice('');
            setRows((current) => current.filter((item) => item.key !== row.key));
          }}>Remove contact</button>
        </fieldset>
      ))}
      {error && <p role="alert" className="text-sm text-[var(--critical)]">{error}</p>}
      {notice && <p role="status" className="text-sm text-[var(--accent-ink)]">{notice}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="secondary-action px-3 text-xs" disabled={busy || !revision} onClick={() => {
          const key = nextKey.current++;
          setNotice('');
          setRows((current) => [...current, { key, name: '', gmail: '', phone: '' }]);
        }}><Plus className="h-4 w-4" /> Add contact</button>
        <button type="submit" className="primary-action px-3 text-xs" disabled={busy || !revision}>Save contacts</button>
        {error && <button type="button" className="secondary-action px-3 text-xs" disabled={busy} onClick={() => void load()}>Reload contacts</button>}
      </div>
    </form>
  );
}

export function StationContactsPanel() {
  return (
    <section id="station-contacts" className="estuarine-glass space-y-4 p-4 sm:p-5" aria-labelledby="station-contacts-title" tabIndex={-1}>
      <div>
        <h3 id="station-contacts-title" className="section-heading flex items-center gap-2"><Users className="h-5 w-5" /> Station contacts</h3>
        <p className="mt-1 text-sm text-[var(--muted)]">Notify LGU sends alerts to the contact list for the station that reported the incident.</p>
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        {STATIONS.map((station) => <StationContactList key={station.id} station={station} />)}
      </div>
    </section>
  );
}
