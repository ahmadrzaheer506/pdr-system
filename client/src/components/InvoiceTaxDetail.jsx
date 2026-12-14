import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, Download } from 'lucide-react';
import { api, money } from '../lib/api';
import { leadPath } from '../lib/customerRoutes.js';
import { Modal, StatusBadge } from './ui.jsx';
import { canEditInvoiceTax, VAT_TREATMENT_OPTIONS, CIS_RATE_OPTIONS } from '../lib/invoiceTax';
import { downloadInvoicePdf } from '../lib/invoicePdf';
import InvoiceSendButtons from './InvoiceSendButtons.jsx';
import { invoiceOutstanding } from '../lib/invoicePayments';
import { InvoicePaymentLedger } from './InvoicePaymentForm.jsx';
import SelectMenu from './SelectMenu.jsx';

/**
 * Invoice VAT / CIS drawer (requirement 11.2) plus PDF / WhatsApp / email (requirement 11.3)
 * and payment ledger (requirement 11.4).
 */
function lineDescriptions(invoice) {
  return (invoice?.items || []).map((line) => line.description || '');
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
  const lines = String(text || '').split('\n').length;
  return Math.min(6, Math.max(2, lines));
}

export default function InvoiceTaxDetail({ invoice, onClose, onSaved, onError, onSent, onPaid, from = 'invoices' }) {
  const [vatTreatment, setVatTreatment] = useState('standard');
  const [cisApplies, setCisApplies] = useState(false);
  const [cisRate, setCisRate] = useState(20);
  const [descriptions, setDescriptions] = useState([]);
  const [saving, setSaving] = useState(false);
  const [savingLines, setSavingLines] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [sending, setSending] = useState(null);

  useEffect(() => {
    if (!invoice) return;
    setVatTreatment(invoice.vat_treatment || 'standard');
    setCisApplies(!!invoice.cis_applies);
    setCisRate(Number(invoice.cis_rate) || 20);
    setDescriptions(lineDescriptions(invoice));
  }, [invoice]);

  if (!invoice) return null;

  const editable = canEditInvoiceTax(invoice.status);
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
        items: (invoice.items || []).map((line, i) => ({
          description: descriptions[i] ?? line.description ?? '',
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
      size="2xl"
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
        <div className="flex items-center justify-between">
          <StatusBadge status={invoice.status} />
          {invoice.customer_name && <span className="text-sm text-slate-500">{invoice.customer_name}</span>}
        </div>

        {(invoice.items || []).length > 0 && (
          <form onSubmit={saveLines} className="space-y-2.5">
            <div>
              <p className="text-sm font-semibold text-slate-900">Items</p>
              <p className="mt-0.5 text-xs text-slate-400">
                {editable
                  ? 'Edit the wording that prints on the PDF. Prices stay as quoted.'
                  : 'Wording is frozen after the invoice is sent.'}
              </p>
            </div>
            <ul className="divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200">
              {(invoice.items || []).map((line, i) => (
                <li key={`${invoice.id}-line-${i}`} className="flex gap-3 bg-white px-3 py-2.5">
                  <span className="mt-2 w-5 shrink-0 text-center text-xs font-semibold tabular-nums text-slate-400">
                    {i + 1}
                  </span>
                  <div className="min-w-0 flex-1">
                    {editable ? (
                      <textarea
                        className="input !px-2.5 !py-1.5 !text-sm leading-snug"
                        rows={descriptionRows(descriptions[i])}
                        value={descriptions[i] ?? ''}
                        onChange={(e) => {
                          const next = [...descriptions];
                          next[i] = e.target.value;
                          setDescriptions(next);
                        }}
                        aria-label={`Invoice item ${i + 1} description`}
                        placeholder="What appears on the invoice"
                      />
                    ) : (
                      <p className="whitespace-pre-wrap text-sm leading-snug text-slate-800">{line.description}</p>
                    )}
                  </div>
                  <div className="w-[7.25rem] shrink-0 pt-1.5 text-right">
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
            {editable ? (
              <div className="flex justify-end">
                <button
                  type="submit"
                  className="btn-primary !px-3.5 !py-1.5 !text-xs"
                  disabled={savingLines || !descriptions.some((text, i) => text !== (invoice.items[i]?.description || ''))}
                >
                  {savingLines ? 'Saving…' : 'Save changes'}
                </button>
              </div>
            ) : null}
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
        ) : (
          <p className="text-xs text-slate-500 border-t border-slate-100 pt-3">
            VAT and CIS are frozen on sent and paid invoices.
          </p>
        )}
      </div>
    </Modal>
  );
}
