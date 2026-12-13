interface Props {
  from: string;
  through: string;
  onFrom: (value: string) => void;
  onThrough: (value: string) => void;
}

export function RecordDateFilter({ from, through, onFrom, onThrough }: Props) {
  return (
    <fieldset className="flex flex-wrap items-end gap-2">
      <legend className="sr-only">Record dates in Philippine time</legend>
      <label className="grid gap-1 text-xs text-[var(--muted)]">From date
        <input className="secondary-action px-2 text-sm" type="date" value={from} max={through || undefined}
          onChange={(event) => onFrom(event.target.value)} />
      </label>
      <label className="grid gap-1 text-xs text-[var(--muted)]">Through date
        <input className="secondary-action px-2 text-sm" type="date" value={through} min={from || undefined}
          onChange={(event) => onThrough(event.target.value)} />
      </label>
      {(from || through) && <button className="secondary-action px-3 text-xs" type="button"
        onClick={() => { onFrom(''); onThrough(''); }}>Clear dates</button>}
    </fieldset>
  );
}
