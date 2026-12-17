import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, Download, Info } from 'lucide-react';
import { api, money } from '../lib/api';
import { leadPath } from '../lib/customerRoutes.js';
import { Modal, StatusBadge } from './ui.jsx';
import { canEditInvoiceTax, VAT_TREATMENT_OPTIONS, CIS_RATE_OPTIONS } from '../lib/invoiceTax';
import { downloadInvoicePdf } from '../lib/invoicePdf';
import InvoiceSendButtons from './InvoiceSendButtons.jsx';
import { invoiceOutstanding } from '../lib/invoicePayments';
import { InvoicePaymentLedger } from './InvoicePaymentForm.jsx';
import SelectMenu from './SelectMenu.jsx';
import { coerceDecimal, decimalFieldValue, parseDecimalInput } from '../lib/numberInput.js';

/**
 * Invoice VAT / CIS drawer (requirement 11.2) plus PDF / WhatsApp / email (requirement 11.3)
 * and payment ledger (requirement 11.4).
 */
function normaliseInvoiceLine(line) {
  return {
    ...line,
    description: line?.description || '',
    qty: line?.qty === '' || line?.qty == null ? '' : line.qty,
    unit_price: line?.unit_price === '' || line?.unit_price == null ? '' : line.unit_price,
  };
}

function lineSnapshot(line) {
  return {
    description: String(line.description || '').trim(),
    qty: Number(line.qty) || 0,
    unit_price: Number(line.unit_price) || 0,
  };
}

function linesDirty(draftLines, invoice) {
  const saved = (invoice?.items || []).map(lineSnapshot);
  const next = (draftLines || []).map(lineSnapshot);
  return JSON.stringify(saved) !== JSON.stringify(next);
}

function lineNet(line) {
  if (line.net != null && line.net !== '') return Number(line.net);
  return (Number(line.qty) || 0) * (Number(line.unit_price) || 0);
}

function qtyLabel(line) {
  const qty = line.qty == null || line.qty === '' ? 1 : line.qty;
  const unit = String(line.unit || '').trim();
  if (!unit || /^(each|ea|item|items)$/i.test(unit)) return String(qty);
  return `${qty} ${unit}`;
}

function descriptionRows(text) {
  const count = String(text || '').split('\n').length;
  return Math.min(4, Math.max(2, count));
}

/** Banner copy when the invoice is no longer a draft (sent, paid, overdue). */
export function lockedInvoiceBanner(status) {
  if (status === 'sent') {
    return {
      title: 'Invoice sent',
      body: 'This invoice has already been sent to the customer. Line items, VAT and CIS are locked so the PDF still matches what they received. You can download it or send another copy.',
      wrap: 'border-sky-200 bg-sky-50',
      titleClass: 'text-sky-950',
      bodyClass: 'text-sky-800',
      iconClass: 'text-sky-600',
    };
  }
  if (status === 'part_paid') {
    return {
      title: 'Part paid',
      body: 'A payment has been recorded. Line items, VAT and CIS stay locked. Record further payments from the lead or the invoices list.',
      wrap: 'border-amber-200 bg-amber-50',
      titleClass: 'text-amber-950',
      bodyClass: 'text-amber-800',
      iconClass: 'text-amber-600',
    };
  }
  if (status === 'paid') {
    return {
      title: 'Invoice paid',
      body: 'This invoice is fully paid. Line items, VAT and CIS are locked.',
      wrap: 'border-emerald-200 bg-emerald-50',
      titleClass: 'text-emerald-950',
      bodyClass: 'text-emerald-800',
      iconClass: 'text-emerald-600',
    };
  }
  if (status === 'overdue') {
    return {
      title: 'Invoice overdue',
      body: 'This invoice is overdue. Line items, VAT and CIS stay locked. You can still download the PDF or send a reminder copy.',
      wrap: 'border-rose-200 bg-rose-50',
      titleClass: 'text-rose-950',
      bodyClass: 'text-rose-800',
      iconClass: 'text-rose-600',
    };
  }
  if (status && status !== 'draft') {
    return {
      title: 'Invoice locked',
      body: 'Line items, VAT and CIS cannot be changed on this invoice.',
      wrap: 'border-slate-200 bg-slate-50',
      titleClass: 'text-slate-900',
      bodyClass: 'text-slate-600',
      iconClass: 'text-slate-500',
    };
  }
  return null;
}

export default function InvoiceTaxDetail({ invoice, onClose, onSaved, onError, onSent, onPaid, from = 'invoices' }) {
  const [vatTreatment, setVatTreatment] = useState('standard');
  const [cisApplies, setCisApplies] = useState(false);
  const [cisRate, setCisRate] = useState(20);
  const [lines, setLines] = useState([]);
  const [saving, setSaving] = useState(false);
  const [savingLines, setSavingLines] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [sending, setSending] = useState(null);

  useEffect(() => {
    if (!invoice) return;
    setVatTreatment(invoice.vat_treatment || 'standard');
    setCisApplies(!!invoice.cis_applies);
    setCisRate(Number(invoice.cis_rate) || 20);
    setLines((invoice.items || []).map(normaliseInvoiceLine));
  }, [invoice]);

  if (!invoice) return null;

  const editable = canEditInvoiceTax(invoice.status);
  const lockBanner = lockedInvoiceBanner(invoice.status);
  const notice = invoice.reverse_charge_notice
    || (invoice.vat_treatment === 'reverse_charge'
      ? `Reverse charge: VAT Act 1994 Section 55A applies. Customer to pay the VAT to HMRC. VAT to be accounted for by the customer: ${money(invoice.reverse_charge_vat || 0)}.`
      : null);

  const save = async (e) => {
    e.preventDefault();
    if (!editable) return;
    setSaving(true);
    try {
      const result = await api.put(`/invoices/${invoice.id}/tax`, {
        vat_treatment: vatTreatment,
        cis_applies: cisApplies,
        cis_rate: Number(cisRate),
      });
      onSaved(result.invoice, { kind: 'tax' });
    } catch (err) {
      onError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const saveLines = async (e) => {
    e.preventDefault();
    if (!editable) return;
    setSavingLines(true);
    try {
      const result = await api.put(`/invoices/${invoice.id}/lines`, {
        items: lines.map((line) => ({
          description: String(line.description || '').trim(),
          qty: coerceDecimal(line.qty),
          unit_price: coerceDecimal(line.unit_price),
        })),
      });
      onSaved(result.invoice, { kind: 'lines', synced: result.synced });
    } catch (err) {
      onError(err.message);
    } finally {
      setSavingLines(false);
    }
  };

  const download = async () => {
    setDownloading(true);
    try { await downloadInvoicePdf(invoice); }
    catch (err) { onError(err.message); }
    finally { setDownloading(false); }
  };

  const sendInvoice = async (channels) => {
    const action = channels[0] === 'whatsapp' ? 'whatsapp' : 'email';
    setSending(action);
    try {
      const result = await api.post(`/invoices/${invoice.id}/send`, { channels });
      onSent?.(result);
    } catch (err) { onError(err.message); }
    finally { setSending(null); }
  };

  const leadHref = invoice.customer_id
    ? leadPath(invoice.customer_id, from, invoice.lead_id)
    : null;

  return (
    <Modal
      open={!!invoice}
      onClose={onClose}
      title={`Invoice ${invoice.ref}`}
      size="4xl"
      tall
      headerActions={leadHref ? (
        <Link
          to={leadHref}
          onClick={onClose}
          className="btn-secondary !py-1.5 !px-2.5 text-xs inline-flex items-center gap-1"
        >
          Open lead
          <ArrowUpRight size={13} />
        </Link>
      ) : null}
    >
      <div className="space-y-4">
        {lockBanner ? (
          <div
            role="status"
            className={`flex gap-2.5 rounded-xl border px-3.5 py-3 ${lockBanner.wrap}`}
          >
            <Info size={16} className={`mt-0.5 shrink-0 ${lockBanner.iconClass}`} aria-hidden />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                <p className={`text-sm font-semibold ${lockBanner.titleClass}`}>{lockBanner.title}</p>
                {invoice.customer_name ? (
                  <span className={`text-xs ${lockBanner.bodyClass}`}>{invoice.customer_name}</span>
                ) : null}
              </div>
              <p className={`mt-0.5 text-xs leading-relaxed ${lockBanner.bodyClass}`}>{lockBanner.body}</p>
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-between">
            <StatusBadge status={invoice.status} />
            {invoice.customer_name && <span className="text-sm text-slate-500">{invoice.customer_name}</span>}
          </div>
        )}

        {(editable || (invoice.items || []).length > 0) && (
          <form onSubmit={saveLines} className="space-y-2.5">
            <div>
              <p className="text-sm font-semibold text-slate-900">Items</p>
              {editable ? (
                <p className="mt-0.5 text-xs text-slate-400">
                  Update description, quantity and cost on each line. Saving updates totals and the linked quote.
                </p>
              ) : null}
            </div>
            {editable ? (
              <div className="space-y-2">
                <ul className="overflow-hidden rounded-xl border border-slate-200 divide-y divide-slate-100">
                  <li className="flex items-center gap-2 bg-slate-50 px-3 py-1.5 text-[10px] font-medium uppercase tracking-wide text-slate-400">
                    <span className="w-5 shrink-0" />
                    <span className="min-w-0 flex-1">Description</span>
                    <span className="w-[4.5rem] shrink-0 text-right">Qty</span>
                    <span className="w-[5.5rem] shrink-0 text-right">Cost</span>
                    <span className="w-[4.75rem] shrink-0 text-right">Total</span>
                  </li>
                  {lines.map((line, i) => (
                    <li
                      key={`${invoice.id}-line-${i}`}
                      className="flex items-start gap-2 bg-white px-3 py-2"
                    >
                      <span className="mt-1.5 w-5 shrink-0 text-center text-xs font-semibold tabular-nums text-slate-400">
                        {i + 1}
                      </span>
                      <label className="min-w-0 flex-1">
                        <span className="sr-only">Invoice item {i + 1} description</span>
                        <textarea
                          className="input !min-h-[2.5rem] !px-2.5 !py-1.5 !text-sm leading-snug"
                          rows={descriptionRows(line.description)}
                          value={line.description}
                          onChange={(e) => {
                            const next = [...lines];
                            next[i] = { ...next[i], description: e.target.value };
                            setLines(next);
                          }}
                          aria-label={`Invoice item ${i + 1} description`}
                          placeholder="Description"
                        />
                      </label>
                      <label className="w-[4.5rem] shrink-0">
                        <span className="sr-only">Quantity {i + 1}</span>
                        <input
                          className="input !px-2 !py-1 !text-sm text-right tabular-nums"
                          type="text"
                          inputMode="decimal"
                          value={decimalFieldValue(line.qty)}
                          onChange={(e) => {
                            const next = [...lines];
                            next[i] = { ...next[i], qty: parseDecimalInput(e.target.value, { maxDecimals: 4 }) };
                            setLines(next);
                          }}
                          aria-label={`Quantity ${i + 1}`}
                        />
                      </label>
                      <label className="w-[5.5rem] shrink-0">
                        <span className="sr-only">Unit price {i + 1}</span>
                        <input
                          className="input !px-2 !py-1 !text-sm text-right tabular-nums"
                          type="text"
                          inputMode="decimal"
                          value={decimalFieldValue(line.unit_price)}
                          onChange={(e) => {
                            const next = [...lines];
                            next[i] = { ...next[i], unit_price: parseDecimalInput(e.target.value, { maxDecimals: 2 }) };
                            setLines(next);
                          }}
                          aria-label={`Unit price ${i + 1}`}
                        />
                      </label>
                      <p className="w-[4.75rem] shrink-0 text-right text-sm font-semibold tabular-nums text-slate-900">
                        {money(lineNet(line))}
                      </p>
                    </li>
                  ))}
                </ul>
                <div className="flex justify-end">
                  <button
                    type="submit"
                    className="btn-primary !px-3.5 !py-1.5 !text-xs"
                    disabled={savingLines || !linesDirty(lines, invoice) || lines.some((line) => !String(line.description || '').trim())}
                  >
                    {savingLines ? 'Saving…' : 'Save changes'}
                  </button>
                </div>
              </div>
            ) : (
              <ul className="divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200">
                {(invoice.items || []).map((line, i) => (
                  <li key={`${invoice.id}-line-${i}`} className="flex gap-3 bg-white px-3 py-2.5">
                    <span className="mt-0.5 w-5 shrink-0 text-center text-xs font-semibold tabular-nums text-slate-400">
                      {i + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="whitespace-pre-wrap text-sm leading-snug text-slate-800">{line.description}</p>
                    </div>
                    <div className="w-[7.25rem] shrink-0 text-right">
                      <p className="text-[11px] tabular-nums text-slate-400">
                        {qtyLabel(line)} × {money(line.unit_price)}
                      </p>
                      <p className="mt-0.5 text-sm font-semibold tabular-nums text-slate-900">
                        {money(lineNet(line))}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </form>
        )}

        <p className="text-sm text-slate-600">
          Paid {money(invoice.amount_paid || 0)} · Outstanding {money(invoice.outstanding ?? invoiceOutstanding(invoice))}
        </p>

        {invoice.vat_treatment === 'reverse_charge' && notice && (
          <p className="text-xs text-amber-800 bg-amber-50 rounded-lg px-3 py-2" role="note">
            {notice}
          </p>
        )}

        <div className="flex flex-wrap gap-1.5">
          <button type="button" className="btn-ghost !py-1.5 !px-2 text-xs inline-flex items-center gap-1" disabled={downloading} onClick={download}>
            <Download size={12} /> {downloading ? 'Preparing PDF…' : 'Download PDF'}
          </button>
          <InvoiceSendButtons
            status={invoice.status}
            canWhatsApp={invoice.can_whatsapp !== false}
            canEmail={invoice.can_email !== false}
            sending={sending}
            onSend={sendInvoice}
          />
        </div>

        <div className="border-t border-slate-100 pt-3 space-y-2">
          <p className="text-xs font-medium text-slate-500 uppercase">Payments</p>
          <InvoicePaymentLedger payments={invoice.payments} />
        </div>

        {editable ? (
          <form onSubmit={save} className="space-y-3 border-t border-slate-100 pt-3">
            <p className="text-xs text-slate-500">Draft only - VAT and CIS freeze after the invoice is sent.</p>
            <div>
              <label className="label" htmlFor="invoice-vat-treatment">VAT treatment</label>
              <SelectMenu
                id="invoice-vat-treatment"
                label="VAT treatment"
                value={vatTreatment}
                onChange={setVatTreatment}
                options={VAT_TREATMENT_OPTIONS}
              />
            </div>
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" className="h-4 w-4 shrink-0 accent-brand-500" checked={cisApplies} onChange={(e) => setCisApplies(e.target.checked)} />
              Apply CIS deduction
            </label>
            {cisApplies && (
              <div>
                <label className="label" htmlFor="invoice-cis-rate">CIS rate</label>
                <SelectMenu
                  id="invoice-cis-rate"
                  label="CIS rate"
                  value={cisRate}
                  onChange={(next) => setCisRate(Number(next))}
                  options={CIS_RATE_OPTIONS}
                />
              </div>
            )}
            <button type="submit" className="btn-primary w-full" disabled={saving}>
              {saving ? 'Saving…' : 'Save VAT & CIS'}
            </button>
          </form>
        ) : null}
      </div>
    </Modal>
  );
}
