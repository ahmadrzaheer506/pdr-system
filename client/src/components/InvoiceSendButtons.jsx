import React from 'react';
import { Loader2, Send } from 'lucide-react';
import { canEmailInvoice } from '../lib/invoicePdf';

/**
 * Draft/sent invoices can go by WhatsApp and/or email (requirement 11.3).
 */
export default function InvoiceSendButtons({
  status,
  canWhatsApp = true,
  canEmail = true,
  sending = null,
  onSend,
  className = '',
}) {
  if (!canEmailInvoice(status)) return null;
  const busy = Boolean(sending);
  const btn = `btn-secondary !py-1 !px-2 text-xs inline-flex items-center justify-center gap-1 ${className}`;
  return (
    <>
      <button
        type="button"
        aria-label="Send WhatsApp"
        aria-busy={sending === 'whatsapp' || undefined}
        disabled={busy || !canWhatsApp}
        title={!canWhatsApp ? 'No phone on this customer' : undefined}
        className={btn}
        onClick={() => onSend(['whatsapp'])}
      >
        {sending === 'whatsapp' ? <><Loader2 size={12} className="animate-spin" /> Sending…</> : 'Send WhatsApp'}
      </button>
      <button
        type="button"
        aria-label="Send email"
        aria-busy={sending === 'email' || undefined}
        disabled={busy || !canEmail}
        title={!canEmail ? 'No email on this customer' : undefined}
        className={btn}
        onClick={() => onSend(['email'])}
      >
        {sending === 'email'
          ? <><Loader2 size={12} className="animate-spin" /> Sending…</>
          : <><Send size={12} /> Send email</>}
      </button>
    </>
  );
}
