import { useState } from 'react';
import { Mail, MessageSquare, X } from 'lucide-react';
import type { IncidentAlert } from '../types/telemetry';
import { buildAlertMessage, type AlertDraftRecipient } from '../utils/alertMessage';
import { DashboardDialog } from './DashboardDialog';

export function AlertDraftDialog({ alert, recipients, accountStationId, onClose }: {
  alert: IncidentAlert;
  recipients: AlertDraftRecipient[];
  accountStationId?: string;
  onClose: () => void;
}) {
  const [feedback, setFeedback] = useState('');
  const message = buildAlertMessage(alert, accountStationId);

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setFeedback('Alert message copied.');
    } catch {
      setFeedback('Select the message below and copy it.');
    }
  }

  return (
    <DashboardDialog titleId="alert-draft-title" onClose={onClose}>
      <div className="space-y-4 p-5">
        <div className="flex items-center justify-between gap-3">
          <h2 id="alert-draft-title" className="section-heading">Send station alert manually</h2>
          <button type="button" className="icon-control" data-dialog-focus aria-label="Close alert drafts" onClick={onClose}><X className="h-4 w-4" /></button>
        </div>
        <p className="text-sm text-[var(--muted)]">Automatic delivery was unavailable for the contacts below. Open a draft, review the recipient, then send it from your app.</p>
        <ul className="divide-y divide-[var(--line)]">
          {recipients.map(({ channel, address, name }) => (
            <li key={channel + ':' + address} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <div className="min-w-0 break-words text-sm"><strong>{name}</strong><p>{address}</p></div>
              {channel === 'Email' ? (
                <a className="secondary-action px-3 text-sm"
                  href={'mailto:' + encodeURIComponent(address).replace('%40', '@') + '?subject=' + encodeURIComponent(message.subject) + '&body=' + encodeURIComponent(message.body)}>
                  <Mail className="h-4 w-4" /> Email draft
                </a>
              ) : (
                <a className="secondary-action px-3 text-sm" href={'sms:' + address + '?body=' + encodeURIComponent(message.smsBody)}>
                  <MessageSquare className="h-4 w-4" /> SMS draft
                </a>
              )}
            </li>
          ))}
        </ul>
        <label className="block text-sm font-semibold">Message
          <textarea readOnly rows={5} value={message.body}
            className="mt-1 block w-full rounded-lg border border-[var(--field-line)] bg-[var(--surface)] p-3 text-sm font-normal" />
        </label>
        <button type="button" className="secondary-action px-3 text-sm" onClick={() => void copy(message.body)}>Copy message</button>
        {feedback && <p role="status" className="text-sm">{feedback}</p>}
      </div>
    </DashboardDialog>
  );
}
