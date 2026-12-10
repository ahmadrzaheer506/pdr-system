import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { PoundSterling, Download, Receipt } from 'lucide-react';
import { api, money, fmtDate } from '../lib/api';
import { PageLoading, StatusBadge, EmptyState, useToast, Toast } from '../components/ui.jsx';
import InvoiceTaxDetail from '../components/InvoiceTaxDetail.jsx';
import { InvoicePaymentModal } from '../components/InvoicePaymentForm.jsx';
import { canEmailInvoice, downloadInvoicePdf } from '../lib/invoicePdf';
import InvoiceSendButtons from '../components/InvoiceSendButtons.jsx';
import { invoiceSentMessage, isLiveQboId } from '../lib/quickbooks';
import { canRecordPayment } from '../lib/invoicePayments';
import { leadPath } from '../lib/customerRoutes.js';
import ListFilterBar from '../components/ListFilterBar.jsx';
import PageHeader from '../components/PageHeader.jsx';
import useWideList from '../lib/useWideList.js';

const FILTERS = [
  { value: 'ALL', label: 'All' },
  { value: 'draft', label: 'Draft' },
  { value: 'sent', label: 'Sent' },
  { value: 'part_paid', label: 'Part paid' },
  { value: 'paid', label: 'Paid' },
  { value: 'overdue', label: 'Overdue' },
];

export default function Invoices() {
  const [status, setStatus] = useState('ALL');
  const [q, setQ] = useState('');
  const [createdFrom, setCreatedFrom] = useState('');
  const [createdTo, setCreatedTo] = useState('');
  const [data, setData] = useState(null);
  const [ready, setReady] = useState([]);
  const [creatingId, setCreatingId] = useState(null);
  const [sending, setSending] = useState(null);
  const [payModal, setPayModal] = useState(null);
  const [openInvoice, setOpenInvoice] = useState(null);
  const [summary, setSummary] = useState(null);
  const { toast, show } = useToast();
  const wideList = useWideList();

  const load = () => {
    const params = new URLSearchParams();
    params.set('status', status);
    if (q.trim()) params.set('q', q.trim());
    if (createdFrom) params.set('created_from', createdFrom);
    if (createdTo) params.set('created_to', createdTo);
    api.get(`/invoices?${params.toString()}`).then((d) => setData(d.invoices)).catch((err) => {
      show(err.message, 'error');
      setData([]);
    });
    api.get('/invoices/ready').then((d) => setReady(d.jobs || [])).catch(() => setReady([]));
    api.get('/invoices/summary').then(setSummary).catch(() => setSummary(null));
  };
  useEffect(() => { const t = setTimeout(load, 200); return () => clearTimeout(t); }, [status, q, createdFrom, createdTo]);

  const createFromJob = async (job) => {
    setCreatingId(job.id);
    try {
      const created = await api.post('/invoices', { job_id: job.id });
      show(`Invoice ${created.ref} created`);
      load();
    } catch (err) {
      show(err.message, 'error');
    } finally {
      setCreatingId(null);
    }
  };

  const sendInvoice = async (inv, channels) => {
    const action = channels[0] === 'whatsapp' ? 'whatsapp' : 'email';
    setSending({ id: inv.id, action });
    try {
      const result = await api.post(`/invoices/${inv.id}/send`, { channels });
      show(invoiceSentMessage(result));
      load();
    } catch (err) {
      show(err.message, 'error');
    } finally {
      setSending(null);
    }
  };

  const downloadPdf = async (inv) => {
    try { await downloadInvoicePdf(inv); }
    catch (err) { show(err.message, 'error'); }
  };

  return (
    <div className="space-y-5">
      <PageHeader title="Invoices" detail="Raised from completed jobs, synced with QuickBooks." />

      {summary && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="card p-4">
            <div className="text-xs text-slate-500">Invoiced</div>
            <div className="text-lg font-semibold text-slate-900 mt-0.5">{money(summary.invoiced ?? 0)}</div>
            <div className="text-xs text-slate-400 mt-0.5">All invoices including paid</div>
          </div>
          <div className="card p-4">
            <div className="text-xs text-slate-500">Outstanding</div>
            <div className="text-lg font-semibold text-slate-900 mt-0.5">{money(summary.outstanding)}</div>
            <div className="text-xs text-slate-400 mt-0.5">Due now less paid, including drafts</div>
          </div>
          <div className="card p-4">
            <div className="text-xs text-slate-500">Overdue</div>
            <div className="text-lg font-semibold text-slate-900 mt-0.5">{money(summary.overdue)}</div>
            <div className="text-xs text-slate-400 mt-0.5">
              {summary.overdue_count} invoice{summary.overdue_count === 1 ? '' : 's'}
            </div>
          </div>
          <div className="card p-4">
            <div className="text-xs text-slate-500">Paid</div>
            <div className="text-lg font-semibold text-slate-900 mt-0.5">{money(summary.paid_total ?? 0)}</div>
            <div className="text-xs text-slate-400 mt-0.5">
              {summary.paid_count} invoice{summary.paid_count === 1 ? '' : 's'} in full
            </div>
          </div>
        </div>
      )}

      <div className="card overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-100">
          <h2 className="font-semibold text-slate-800">Completed jobs ready to invoice</h2>
          <p className="text-xs text-slate-500 mt-0.5">Jobs marked completed that do not yet have an invoice.</p>
        </div>
        {ready.length === 0 ? (
          <EmptyState
            className="!min-h-0 rounded-none py-8 shadow-none ring-0"
            icon={Receipt}
            title="None waiting"
            detail="Completed jobs without an invoice show up here."
          />
        ) : (
          <div className="overflow-x-auto">
          <table className="w-full min-w-[32rem] text-sm">
            <thead className="bg-slate-50 text-slate-500 text-xs uppercase">
              <tr>
                <th className="text-left px-4 py-2.5 font-medium">Job</th>
                <th className="text-left px-4 py-2.5 font-medium">Customer</th>
                <th className="text-right px-4 py-2.5 font-medium">Value</th>
                <th className="px-4 py-2.5"></th>
              </tr>
            </thead>
            <tbody>
              {ready.map((job) => (
                <tr key={job.id} className="border-t border-slate-100">
                  <td className="px-4 py-3 font-medium text-slate-800">{job.title}</td>
                  <td className="px-4 py-3">
                    <Link to={leadPath(job.customer_id, 'invoices')} className="hover:text-brand-600">{job.customer_name}</Link>
                  </td>
                  <td className="px-4 py-3 text-right font-medium">{money(job.value)}</td>
                  <td className="px-4 py-3 text-right">
                    <button
                      type="button"
                      className="btn-primary !py-1 !px-2 text-xs"
                      disabled={creatingId === job.id}
                      aria-label={`Create invoice for ${job.title}`}
                      onClick={() => createFromJob(job)}
                    >
                      {creatingId === job.id ? 'Creating…' : 'Create'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        )}
      </div>

      <ListFilterBar
        tabs={FILTERS}
        value={status}
        onChange={setStatus}
        searchValue={q}
        onSearchChange={setQ}
        searchLabel="Search invoices"
        from={createdFrom}
        to={createdTo}
        onFromChange={setCreatedFrom}
        onToChange={setCreatedTo}
      />

      {!data ? <PageLoading /> : data.length === 0 ? (
        <EmptyState icon={Receipt} title="No invoices found" detail="Invoices are created from completed jobs, or from the invoicing prompt in Tasks." />
      ) : !wideList ? (
        <div className="space-y-2">
          {data.map((inv) => (
            <article key={inv.id} className="card p-3.5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <Link to={leadPath(inv.customer_id, 'invoices', inv.lead_id)} className="font-semibold text-slate-900 hover:text-brand-600">
                    {inv.customer_name}
                  </Link>
                  <button type="button" className="mt-0.5 block text-left text-sm text-slate-500 hover:text-brand-600" onClick={() => setOpenInvoice(inv)}>
                    {inv.ref}
                  </button>
                </div>
                <div className="shrink-0 text-right">
                  <p className="text-sm font-semibold tabular-nums text-slate-900">{money(inv.total)}</p>
                  <p className="mt-0.5 text-xs text-slate-400">Due {money(inv.due_now)}</p>
                  <div className="mt-1"><StatusBadge status={inv.status} /></div>
                </div>
              </div>
              <p className="mt-2 text-sm text-slate-400">Due {fmtDate(inv.due_date)} · Paid {money(inv.amount_paid)}</p>
            </article>
          ))}
        </div>
      ) : (
        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
          <table className="w-full min-w-[52rem] text-sm">
            <thead className="bg-slate-50 text-slate-500 text-xs uppercase">
              <tr>
                <th className="text-left px-4 py-2.5 font-medium">Ref</th>
                <th className="text-left px-4 py-2.5 font-medium">Customer</th>
                <th className="text-right px-4 py-2.5 font-medium">Total</th>
                <th className="text-right px-4 py-2.5 font-medium">Due now</th>
                <th className="text-right px-4 py-2.5 font-medium">Paid</th>
                <th className="text-left px-4 py-2.5 font-medium">Due</th>
                <th className="text-left px-4 py-2.5 font-medium">Status</th>
                <th className="px-4 py-2.5"></th>
              </tr>
            </thead>
            <tbody>
              {data.map((inv) => (
                <tr key={inv.id} className="border-t border-slate-100 hover:bg-slate-50">
                  <td className="px-4 py-3 font-medium text-slate-800">
                    <button type="button" className="hover:text-brand-600" onClick={() => setOpenInvoice(inv)}>
                      {inv.ref}
                    </button>
                  </td>
                  <td className="px-4 py-3"><Link to={leadPath(inv.customer_id, 'invoices', inv.lead_id)} className="hover:text-brand-600">{inv.customer_name}</Link></td>
                  <td className="px-4 py-3 text-right font-medium">{money(inv.total)}</td>
                  <td className="px-4 py-3 text-right text-slate-600">{money(inv.due_now)}</td>
                  <td className="px-4 py-3 text-right text-slate-500">{money(inv.amount_paid)}</td>
                  <td className="px-4 py-3 text-slate-500">{fmtDate(inv.due_date)}</td>
                  <td className="px-4 py-3">
                    <div className="flex flex-col items-start gap-0.5">
                      <StatusBadge status={inv.status} />
                      {isLiveQboId(inv.qbo_id) && (
                        <span className="text-[10px] uppercase tracking-wide text-emerald-700">QuickBooks</span>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-right whitespace-nowrap">
                    <button type="button" onClick={() => downloadPdf(inv)} className="btn-ghost !py-1 !px-2 text-xs mr-1" aria-label={`Download PDF for ${inv.ref}`}>
                      <Download size={12} /> PDF
                    </button>
                    {canEmailInvoice(inv.status) && (
                      <span className="inline-flex flex-wrap justify-end gap-1 mr-1">
                        <InvoiceSendButtons
                          status={inv.status}
                          canWhatsApp={inv.can_whatsapp !== false}
                          canEmail={inv.can_email !== false}
                          sending={sending?.id === inv.id ? sending.action : null}
                          onSend={(channels) => sendInvoice(inv, channels)}
                        />
                      </span>
                    )}
                    {canRecordPayment(inv.status) && (
                      <button type="button" onClick={() => setPayModal(inv)} className="btn-secondary !py-1 !px-2 text-xs">
                        <PoundSterling size={12} /> Record payment
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </div>
      )}

      <InvoiceTaxDetail
        invoice={openInvoice}
        from="invoices"
        onClose={() => setOpenInvoice(null)}
        onSaved={(updated) => {
          setOpenInvoice(updated);
          load();
          show('VAT and CIS saved');
        }}
        onSent={(result) => {
          load();
          show(invoiceSentMessage(result));
          setOpenInvoice((inv) => (inv ? { ...inv, status: 'sent' } : null));
        }}
        onPaid={(updated) => {
          setOpenInvoice(updated);
          load();
          show('Payment recorded');
        }}
        onError={(msg) => show(msg, 'error')}
      />
      <InvoicePaymentModal
        invoice={payModal}
        onClose={() => setPayModal(null)}
        onRecorded={() => { setPayModal(null); load(); show('Payment recorded'); }}
        onError={(msg) => show(msg, 'error')}
      />
      <Toast {...toast} />
    </div>
  );
}
