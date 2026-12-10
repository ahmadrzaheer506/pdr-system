import React, { useState } from 'react';
import { MessageCircle } from 'lucide-react';
import { api } from '../lib/api';
import SelectMenu from './SelectMenu.jsx';

const CHOICES = [
  {
    value: 'unset',
    label: 'Not recorded',
    hint: 'Automatic follow-ups use WhatsApp only if they have messaged you there',
  },
  {
    value: 'opted_in',
    label: 'Agreed to WhatsApp',
    hint: 'They said you can message them on WhatsApp',
  },
  {
    value: 'opted_out',
    label: 'Do not WhatsApp',
    hint: 'Quotes, invoices and follow-ups are never sent by WhatsApp',
  },
];

const SOURCE_LABELS = {
  keyword: 'customer replied on WhatsApp',
  office: 'set by the office',
  website: 'website enquiry form',
};

function statusNote(row) {
  if (row.status === 'opted_out') {
    return row.source === 'keyword'
      ? 'They replied STOP on WhatsApp.'
      : 'Marked do not WhatsApp by the office.';
  }
  if (row.status === 'opted_in') {
    return `Agreed - ${SOURCE_LABELS[row.source] || 'recorded'}.`;
  }
  return row.has_chat
    ? 'Has messaged you on WhatsApp, so follow-ups can use it.'
    : 'Has not messaged you on WhatsApp. Follow-ups go by email instead.';
}

/**
 * WhatsApp permission per phone number on the customer record.
 *
 * WhatsApp restricts business numbers that message people who did not agree
 * to it, or who asked to stop. The office records here what the customer
 * said; a STOP reply on WhatsApp sets "Do not WhatsApp" automatically.
 *
 * @param {{ customerId: number, phones: Array<{ id: number, value: string }>, consent?: Array<object>, onChanged: () => void, onError: (message: string) => void }} props
 */
export default function WhatsAppConsent({ customerId, phones, consent, onChanged, onError }) {
  const [savingId, setSavingId] = useState(null);
  const list = Array.isArray(phones) ? phones : [];
  if (!list.length) return null;

  const byPhoneId = new Map((Array.isArray(consent) ? consent : []).map((row) => [Number(row.phone_id), row]));
  const rows = list.map((phone) => ({
    phone_id: phone.id,
    value: phone.value,
    status: null,
    source: null,
    has_chat: false,
    ...(byPhoneId.get(Number(phone.id)) || {}),
  }));

  const save = async (row, status) => {
    if (status === (row.status || 'unset')) return;
    setSavingId(row.phone_id);
    try {
      await api.put(`/customers/${customerId}/phones/${row.phone_id}/whatsapp-consent`, { status });
      onChanged();
    } catch (err) {
      onError(err.message || 'Could not save the WhatsApp permission');
    } finally {
      setSavingId(null);
    }
  };

  return (
    <div className="card !rounded-2xl p-5 sm:p-6">
      <div className="mb-4">
        <h3 className="font-semibold text-slate-900">WhatsApp permission</h3>
        <p className="text-xs text-slate-400 mt-0.5">
          WhatsApp can restrict the business number if customers who did not agree are messaged. Record what the customer told you.
        </p>
      </div>
      <ul className="space-y-2">
        {rows.map((row) => (
          <li
            key={row.phone_id}
            className="flex flex-col gap-2 rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white text-slate-400 shadow-sm ring-1 ring-slate-100">
                <MessageCircle size={14} />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-medium text-slate-700">{row.value}</div>
                <div className={`text-xs ${row.status === 'opted_out' ? 'text-rose-600' : 'text-slate-400'}`}>
                  {statusNote(row)}
                </div>
              </div>
            </div>
            <SelectMenu
              className="sm:w-56 sm:shrink-0"
              label={`WhatsApp permission for ${row.value}`}
              value={row.status || 'unset'}
              onChange={(status) => save(row, status)}
              options={CHOICES}
              disabled={savingId === row.phone_id}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}
