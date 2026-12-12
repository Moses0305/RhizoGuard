import { useId } from 'react';
import type { AccountContacts, NotificationContact } from '../utils/accountContacts';
import { STATIONS, getStationId } from '../utils/stations';

const FIELDS = [
  { name: 'gmail', label: 'Gmail address', type: 'email', autoComplete: 'email', placeholder: 'ranger@gmail.com' },
  { name: 'phone', label: 'Mobile number', type: 'tel', autoComplete: 'tel', placeholder: '+639171234567' },
] as const;

const inputClass = 'w-full rounded-lg border border-[var(--field-line)] bg-[var(--surface)] px-3 py-2.5 text-sm text-[var(--ink)]';

export function DeliveryContactFields({ value, onChange, disabled }: {
  value: NotificationContact;
  onChange: (value: NotificationContact) => void;
  disabled?: boolean;
}) {
  const prefix = useId();
  return FIELDS.map((field) => (
    <div key={field.name}>
      <label htmlFor={prefix + field.name} className="mb-1 block text-xs font-semibold">{field.label}</label>
      <input id={prefix + field.name} name={field.name} type={field.type} required disabled={disabled}
        autoComplete={field.autoComplete} placeholder={field.placeholder} value={value[field.name]}
        onChange={(event) => onChange({ ...value, [field.name]: event.target.value })} className={inputClass} />
    </div>
  ));
}

export function AccountContactFields({ value, onChange, disabled, stationLocked }: {
  value: AccountContacts;
  onChange: (value: AccountContacts) => void;
  disabled?: boolean;
  stationLocked?: boolean;
}) {
  const stationField = useId();
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
      <div>
        <label htmlFor={stationField} className="mb-1 block text-xs font-semibold">Station</label>
        <select id={stationField} name="stationId" required disabled={disabled || stationLocked}
          value={getStationId(value.stationId) ?? ''} onChange={(event) => onChange({ ...value, stationId: event.target.value })} className={inputClass}>
          <option value="" disabled>Choose a station</option>
          {STATIONS.map((station) => <option key={station.id} value={station.id}>{station.label} ({station.id})</option>)}
        </select>
      </div>
      <DeliveryContactFields value={value} onChange={(contact) => onChange({ ...value, ...contact })} disabled={disabled} />
    </div>
  );
}
