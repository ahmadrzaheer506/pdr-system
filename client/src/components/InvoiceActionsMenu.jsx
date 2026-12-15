import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, Loader2, MessageCircle, MoreVertical, Pencil, PoundSterling, Send } from 'lucide-react';
import { canEmailInvoice } from '../lib/invoicePdf';
import { canRecordPayment } from '../lib/invoicePayments';

const MENU_WIDTH = 208;

function MenuItem({ icon: Icon, children, onClick, disabled, title, busy }) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      title={title}
      className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left text-sm text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
      onClick={onClick}
    >
      {busy ? <Loader2 size={16} className="shrink-0 animate-spin text-slate-400" /> : <Icon size={16} className="shrink-0 text-slate-500" />}
      {children}
    </button>
  );
}

/**
 * Kebab menu for invoice list actions (edit, PDF, send, payment).
 */
export default function InvoiceActionsMenu({ invoice, sending = null, onEdit, onPdf, onSend, onPay }) {
  const [open, setOpen] = useState(false);
  const btnRef = useRef(null);
  const menuRef = useRef(null);
  const [pos, setPos] = useState({ top: 0, left: 0 });
  const canSend = canEmailInvoice(invoice.status);
  const canPay = canRecordPayment(invoice.status);
  const busy = Boolean(sending);

  const placeMenu = () => {
    const btn = btnRef.current;
    if (!btn) return;
    const r = btn.getBoundingClientRect();
    let left = r.right - MENU_WIDTH;
    left = Math.min(Math.max(8, left), window.innerWidth - MENU_WIDTH - 8);
    const menuH = menuRef.current?.offsetHeight || 220;
    let top = r.bottom + 6;
    if (top + menuH > window.innerHeight - 8) top = Math.max(8, r.top - menuH - 6);
    setPos({ top, left });
  };

  useLayoutEffect(() => {
    if (!open) return undefined;
    placeMenu();
    const onWin = () => placeMenu();
    window.addEventListener('resize', onWin);
    window.addEventListener('scroll', onWin, true);
    return () => {
      window.removeEventListener('resize', onWin);
      window.removeEventListener('scroll', onWin, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const onDoc = (e) => {
      if (btnRef.current?.contains(e.target) || menuRef.current?.contains(e.target)) return;
      setOpen(false);
    };
    const onEsc = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onEsc);
    };
  }, [open]);

  const run = (fn) => {
    setOpen(false);
    fn();
  };

  return (
    <div className="relative inline-flex">
      <button
        ref={btnRef}
        type="button"
        className={`inline-flex h-8 w-8 items-center justify-center rounded-full text-slate-500 hover:bg-slate-100 hover:text-slate-800 ${open ? 'bg-slate-100 text-slate-800' : ''}`}
        aria-label={`Actions for ${invoice.ref}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <MoreVertical size={18} />
      </button>
      {open && createPortal(
        <div
          ref={menuRef}
          role="menu"
          aria-label={`Actions for ${invoice.ref}`}
          style={{ top: pos.top, left: pos.left, width: MENU_WIDTH }}
          className="fixed z-[120] overflow-hidden rounded-2xl bg-white py-1 shadow-lg ring-1 ring-slate-200/80"
        >
          <MenuItem icon={Pencil} onClick={() => run(onEdit)}>Edit</MenuItem>
          <MenuItem icon={Download} onClick={() => run(onPdf)}>Download PDF</MenuItem>
          {canSend ? (
            <>
              <div className="my-1 border-t border-slate-100" />
              <MenuItem
                icon={MessageCircle}
                disabled={busy || invoice.can_whatsapp === false}
                title={invoice.can_whatsapp === false ? 'No phone on this customer' : undefined}
                busy={sending === 'whatsapp'}
                onClick={() => run(() => onSend(['whatsapp']))}
              >
                {sending === 'whatsapp' ? 'Sending…' : 'Send WhatsApp'}
              </MenuItem>
              <MenuItem
                icon={Send}
                disabled={busy || invoice.can_email === false}
                title={invoice.can_email === false ? 'No email on this customer' : undefined}
                busy={sending === 'email'}
                onClick={() => run(() => onSend(['email']))}
              >
                {sending === 'email' ? 'Sending…' : 'Send email'}
              </MenuItem>
            </>
          ) : null}
          {canPay ? (
            <>
              <div className="my-1 border-t border-slate-100" />
              <MenuItem icon={PoundSterling} onClick={() => run(onPay)}>Record payment</MenuItem>
            </>
          ) : null}
        </div>,
        document.body,
      )}
    </div>
  );
}
