import React, { useEffect, useState, useCallback, useRef } from 'react';
import { useParams, useSearchParams, Link } from 'react-router-dom';
import { customerPath, leadBackLink } from '../lib/customerRoutes.js';
import { leadDisplayName, leadSourceLabel } from '../lib/leads.js';
import { enquiryWorkspaceStage, filesForLead, filterByLeadScope, filterTasksForLead, workspaceScopeForOpen } from '../lib/leadWorkspace.js';
import {
  ArrowLeft, MapPin, Send, Calendar, FileText, Briefcase, Receipt,
  Check, CheckCircle2, X, ChevronDown, Building2, Copy, Download, IdCard, Pencil, Trash2, Archive, Loader2, Users, CheckSquare,
} from 'lucide-react';
import { api, money, fmtDate, fmtDateTime } from '../lib/api';
import { PageLoading, LoadError, StageBadge, StatusBadge, PriorityBadge, Modal, useToast, Toast, HoverTooltip } from '../components/ui.jsx';
import ManualActionBadge from '../components/ManualActionBadge.jsx';
import QuoteBuilder from '../components/QuoteBuilder.jsx';
import BookVisit from '../components/BookVisit.jsx';
import JobModal from '../components/JobModal.jsx';
import CustomerTimeline from '../components/CustomerTimeline.jsx';
import WebsiteEnquiryDetails from '../components/WebsiteEnquiryDetails.jsx';
import CustomerInternalNotes from '../components/CustomerInternalNotes.jsx';
import CustomerAttachments from '../components/CustomerAttachments.jsx';
import InvoiceTaxDetail from '../components/InvoiceTaxDetail.jsx';
import InvoiceTaxSummary from '../components/InvoiceTaxSummary.jsx';
import LostReasonModal from '../components/LostReasonModal.jsx';
import StageGateModal from '../components/StageGateModal.jsx';
import { gateFromError, runStageGateAction } from '../lib/stageGate';
import LeadContacts from '../components/LeadContacts.jsx';
import TaskFormModal from '../components/TaskFormModal.jsx';
import TaskDoneModal from '../components/TaskDoneModal.jsx';
import { taskHref } from '../lib/taskList.js';
import { attachmentSource } from '../lib/noteSources.js';
import { ROLES } from '../lib/roles';
import { canChangeVisit, canCompleteVisit, visitTypeLabel } from '../lib/visitTypes';
import VisitCompleteTick, { VisitCompleteRemarks } from '../components/VisitCompleteTick.jsx';
import { downloadInvoicePdf } from '../lib/invoicePdf';
import InvoiceSendButtons from '../components/InvoiceSendButtons.jsx';
import { invoiceSentMessage } from '../lib/quickbooks';
import { canRecordPayment, invoiceOutstanding } from '../lib/invoicePayments';
import { InvoicePaymentModal } from '../components/InvoicePaymentForm.jsx';
import SelectMenu from '../components/SelectMenu.jsx';
import ScrollableLeadList from '../components/ScrollableLeadList.jsx';
import DatePicker from '../components/DatePicker.jsx';

const STAGE_FLOW = ['ENQUIRY', 'SITE_VISIT_BOOKED', 'QUOTE_PENDING', 'QUOTED', 'FOLLOW_UP', 'WON', 'UNSCHEDULED', 'SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'INVOICED', 'PAID', 'LOST'];

export default function CustomerDetail() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const back = leadBackLink(params.get('from'), id);
  const [data, setData] = useState(null);
  const [quoteModal, setQuoteModal] = useState(null); // null | true | quote object
  const [visitModal, setVisitModal] = useState(null);
  const [cancelVisit, setCancelVisit] = useState(null);
  const [completingVisitId, setCompletingVisitId] = useState(null);
  const [lostOpen, setLostOpen] = useState(false);
  const [lostSaving, setLostSaving] = useState(false);
  const [stageGate, setStageGate] = useState(null);
  const [stageGateBusy, setStageGateBusy] = useState(false);
  const [pendingStage, setPendingStage] = useState(null);
  const [openJob, setOpenJob] = useState(null);
  const [openInvoice, setOpenInvoice] = useState(null);
  const [payInvoice, setPayInvoice] = useState(null);
  const [staff, setStaff] = useState([]);
  const [taskForm, setTaskForm] = useState(null);
  const [pendingDoneTask, setPendingDoneTask] = useState(null);
  const [pendingDeleteTask, setPendingDeleteTask] = useState(null);
  const [taskBusy, setTaskBusy] = useState(false);
  const { toast, show } = useToast();

  const load = useCallback(() => api.get(`/customers/${id}`).then(setData).catch((err) => {
    show(err.message, 'error');
    setData((current) => (current && current.customer ? current : { error: err.message || 'Could not load this customer' }));
  }), [id, show]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    api.get('/settings/users').then((d) => setStaff((d.users || []).filter((u) => u.role === ROLES.STAFF))).catch(() => setStaff([]));
  }, []);

  if (!data) return <PageLoading />;
  if (!data.customer) return <LoadError message={data.error || 'Customer not found'} />;
  const { customer } = data;
  const leads = data.leads || [];
  const scope = workspaceScopeForOpen(leads, params.get('lead'));
  const quotes = filterByLeadScope(data.quotes, scope);
  const jobs = filterByLeadScope(data.jobs, scope);
  const tasks = filterTasksForLead(data.tasks, scope, { quotes: data.quotes, jobs: data.jobs });
  const invoices = filterByLeadScope(data.invoices, scope);
  const appointments = filterByLeadScope(data.appointments, scope);
  const followups = filterByLeadScope(data.followups, scope);
  const timeline = filterByLeadScope(data.timeline, scope);
  const internalNotes = filterByLeadScope(data.internal_notes, scope);
  const stageHistory = filterByLeadScope(data.stageHistory, scope);
  const displayStage = enquiryWorkspaceStage(customer.stage, scope);
  const activeLead = scope?.lead || null;
  const files = filesForLead(data.files, scope, activeLead).map((file) => ({
    ...file,
    source: attachmentSource(file, activeLead),
  }));
  const lostReason = activeLead?.lost_reason || (!activeLead ? customer.lost_reason : null);

  const changeStage = async (stage, extra = {}) => {
    try {
      await api.put(`/customers/${id}/stage`, {
        stage,
        ...extra,
        ...(activeLead?.id ? { lead_id: activeLead.id } : {}),
      });
      show(`Moved to ${data.labels?.[stage] || stage.replace(/_/g, ' ')}`);
      load();
      return true;
    } catch (err) {
      const gate = gateFromError(err);
      if (gate) {
        setPendingStage(stage);
        setStageGate(gate);
        return false;
      }
      show(err.message, 'error');
      return false;
    }
  };

  const requestStage = (stage) => {
    if (stage === displayStage) return;
    if (stage === 'LOST') {
      setLostOpen(true);
      return;
    }
    changeStage(stage);
  };

  const closeStageGate = () => {
    if (stageGateBusy) return;
    setStageGate(null);
    setPendingStage(null);
  };

  const runStageGate = async () => {
    if (!stageGate) return;
    setStageGateBusy(true);
    try {
      const result = await runStageGateAction(api, stageGate, {
        confirmStage: () => changeStage(pendingStage, { confirm_stage: true }),
      });
      if (result.keepOpen) return;
      const stageToRetry = pendingStage;
      setStageGate(null);
      setPendingStage(null);
      if (result.open === 'visit') setVisitModal('new');
      if (result.open === 'quote') setQuoteModal(true);
      if (result.open === 'job') setOpenJob(result.jobId);
      if (result.toast) show(result.toast);
      if (result.retryStage && stageToRetry) {
        await changeStage(stageToRetry);
      } else if (result.toast) {
        load();
      }
    } catch (err) {
      show(err.message, 'error');
    } finally {
      setStageGateBusy(false);
    }
  };

  const confirmLost = async (payload) => {
    setLostSaving(true);
    try {
      const ok = await changeStage('LOST', payload);
      if (ok) setLostOpen(false);
    } finally {
      setLostSaving(false);
    }
  };

  const completeVisitTick = async (appointment) => {
    if (!appointment?.id) return;
    setCompletingVisitId(appointment.id);
    try {
      await api.post(`/appointments/${appointment.id}/complete`);
      show('Visit completed');
      load();
    } catch (err) {
      show(err.message, 'error');
    } finally {
      setCompletingVisitId(null);
    }
  };

  return (
    <div className="space-y-3">
      <div>
        <Link to={back.to} className="inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-800">
          <ArrowLeft size={15} /> {back.label}
        </Link>
      </div>

      <div className="card p-4">
        <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-start">
          <div className="min-w-0 max-w-full flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-xl font-bold text-slate-900">
                {leadDisplayName({ ...activeLead, customer_name: customer.name, name: customer.name })}
              </h1>
              <span className={`badge ${customer.customer_type === 'commercial' ? 'bg-indigo-100 text-indigo-700' : 'bg-slate-100 text-slate-700'}`}>
                {customer.customer_type === 'commercial' ? 'Commercial' : 'Domestic'}
              </span>
              <StageDropdown stage={displayStage} onChange={requestStage} labels={data.labels} />
            </div>
            {customer.customer_type === 'commercial' && customer.company_name && (
              <div className="flex items-center gap-1.5 mt-1.5 text-sm text-slate-700">
                <Building2 size={13} className="text-slate-400" /> {customer.company_name}
              </div>
            )}
          </div>
          <div className="grid w-full min-w-0 grid-cols-2 gap-2 sm:ml-auto sm:flex sm:w-auto sm:flex-wrap sm:justify-end">
            <Link
              to={customerPath(id)}
              title="Open the master customer record"
              className="btn-secondary min-w-0 justify-center whitespace-nowrap"
            >
              <IdCard size={15} />
              Customer record
            </Link>
            <button className="btn-secondary min-w-0 justify-center whitespace-nowrap" onClick={() => setVisitModal('new')}><Calendar size={15} /> Book visit</button>
            <button type="button" className="btn-secondary min-w-0 justify-center whitespace-nowrap" onClick={() => setTaskForm('new')}><CheckSquare size={15} /> Add task</button>
            <button className="btn-primary col-span-2 min-w-0 justify-center whitespace-nowrap sm:col-span-1" onClick={() => setQuoteModal(true)}><FileText size={15} /> New quote</button>
          </div>
        </div>
        <div className="mt-2 space-y-1 text-sm text-slate-500">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span className="inline-flex items-center gap-1.5">
              Owner {customer.owner_name || 'Unassigned'}
            </span>
            {customer.customer_type === 'commercial' && customer.vat_number && (
              <span>VAT {customer.vat_number}</span>
            )}
          </div>
          <LeadContacts
            customer={customer}
            lead={activeLead}
            onSaved={() => { load(); show('Lead contacts updated'); }}
            onError={(msg) => show(msg, 'error')}
          />
        </div>
        {lostReason && displayStage === 'LOST' && (
          <div className="mt-3 text-sm bg-rose-50 text-rose-700 rounded-lg px-3 py-2">Lost: {lostReason}</div>
        )}
        {activeLead && (
          <div className="mt-3 rounded-xl bg-slate-50 px-3 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge status={activeLead.status} className="capitalize" />
              <ManualActionBadge lead={activeLead} />
              <span className="text-xs font-medium text-slate-600">{leadSourceLabel(activeLead.source)}</span>
              {activeLead.needs_manual_action ? (
                <button type="button" className="text-xs font-medium text-brand-700" onClick={async () => {
                  try { await api.post(`/ai/leads/${activeLead.id}/clear-manual-action`); load(); show('Marked as handled'); }
                  catch (err) { show(err.message, 'error'); }
                }}>Mark as handled</button>
              ) : null}
              {activeLead.ai_created && activeLead.status === 'NEW' ? (
                <button type="button" className="text-xs font-medium text-rose-700" onClick={async () => {
                  try { await api.post(`/ai/leads/${activeLead.id}/discard`); load(); show('AI record discarded'); }
                  catch (err) { show(err.message, 'error'); }
                }}>Discard AI record</button>
              ) : null}
              {activeLead.next_action ? (
                <span className="text-[11px] font-medium text-amber-800">Next: {activeLead.next_action}</span>
              ) : null}
            </div>
            <WebsiteEnquiryDetails className="mt-2" lead={activeLead} hidePlace />
          </div>
        )}
      </div>

      <div className="grid lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 space-y-3">
          <CustomerInternalNotes
            customer={customer}
            notes={internalNotes}
            leadId={activeLead?.id}
            onChanged={() => { load(); show('Note saved'); }}
            onError={(msg) => show(msg, 'error')}
          />
          <CustomerAttachments
            customerId={id}
            leadId={activeLead?.id}
            files={files}
            onChanged={() => { load(); show('Attachments updated'); }}
            onError={(msg) => show(msg, 'error')}
          />
          <div className="card p-4">
            <h3 className="font-semibold text-slate-800 mb-4">Activity timeline</h3>
            <CustomerTimeline
              customerId={id}
              items={(timeline || []).filter((item) => item.type !== 'note')}
            />
            <Composer
              customerId={id}
              leadId={activeLead?.id}
              onSent={(result) => {
                load();
                if (!result || result.status === 'failed') return;
                if (result.status === 'simulated') {
                  show('Saved in the CRM only — this was not sent on WhatsApp or email.', 'error');
                  return;
                }
                if (result.warning) {
                  show(result.warning, 'error');
                  return;
                }
                show(result.channel === 'email' ? 'Email sent' : 'WhatsApp sent');
              }}
              onError={(e) => show(e, 'error')}
            />
          </div>
        </div>

        <div className="space-y-3">
          <StageHistoryCard rows={stageHistory} labels={data.labels} />
          <TasksCard
            tasks={tasks}
            onEdit={(t) => setTaskForm(t)}
            onDone={(t) => setPendingDoneTask(t)}
            onDelete={(t) => setPendingDeleteTask(t)}
          />
          <AppointmentsCard
            appts={appointments}
            onReschedule={setVisitModal}
            onCancel={setCancelVisit}
            onComplete={completeVisitTick}
            completingId={completingVisitId}
          />
          <QuotesCard
            quotes={quotes}
            customer={customer}
            lead={activeLead}
            onEdit={(q) => { if (!quoteLockedForEdit(q.status)) setQuoteModal(q); }}
            onChanged={load}
            show={show}
          />
          <JobsCard jobs={jobs} onOpen={setOpenJob} />
          <InvoicesCard
            invoices={invoices}
            customer={customer}
            lead={activeLead}
            onOpen={(inv) => setOpenInvoice({
              ...inv,
              can_whatsapp: invoiceCanSendWhatsApp(customer, activeLead),
              can_email: invoiceCanSendEmail(customer, activeLead),
            })}
            onPay={setPayInvoice}
            onChanged={load}
            show={show}
          />
          {followups.length > 0 && (
            <FollowupsCard followups={followups} onChanged={load} show={show} />
          )}
        </div>
      </div>

      <QuoteBuilder
        open={!!quoteModal}
        onClose={() => setQuoteModal(null)}
        customerId={id}
        customer={customer}
        leadId={activeLead?.id || null}
        lead={activeLead}
        existingQuote={quoteModal && quoteModal !== true ? quoteModal : null}
        onSaved={() => { setQuoteModal(null); load(); show('Quote saved'); }}
      />
      <BookVisit
        open={!!visitModal}
        onClose={() => setVisitModal(null)}
        customer={customer}
        leadId={activeLead?.id || null}
        lead={activeLead}
        existing={visitModal && visitModal !== 'new' ? visitModal : null}
        onSaved={() => {
          const edited = visitModal && visitModal !== 'new';
          setVisitModal(null);
          load();
          show(edited ? 'Visit updated' : 'Visit booked');
        }}
      />
      <CancelVisitModal
        appointment={cancelVisit}
        onClose={() => setCancelVisit(null)}
        onCancelled={() => { setCancelVisit(null); load(); show('Visit cancelled'); }}
        onError={(msg) => show(msg, 'error')}
      />
      <LostReasonModal
        open={lostOpen}
        onClose={() => setLostOpen(false)}
        onConfirm={confirmLost}
        saving={lostSaving}
      />
      <StageGateModal
        gate={stageGate}
        busy={stageGateBusy}
        onClose={closeStageGate}
        onAction={runStageGate}
      />
      <JobModal jobId={openJob} onClose={() => setOpenJob(null)} onChanged={load} staff={staff} from={params.get('from') || 'customer'} />
      <InvoiceTaxDetail
        invoice={openInvoice}
        from={params.get('from') || 'customer'}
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
        invoice={payInvoice}
        onClose={() => setPayInvoice(null)}
        onRecorded={() => { setPayInvoice(null); load(); show('Payment recorded'); }}
        onError={(msg) => show(msg, 'error')}
      />
      <TaskFormModal
        open={taskForm != null}
        task={taskForm && taskForm !== 'new' ? taskForm : null}
        lockedCustomer={activeLead ? {
          id: customer.id,
          name: customer.name,
          enquiryId: activeLead.id,
          label: leadDisplayName({ ...activeLead, customer_name: customer.name, name: customer.name }),
          hint: activeLead.ref || '',
        } : {
          id: customer.id,
          name: customer.name,
        }}
        onClose={() => setTaskForm(null)}
        onSaved={(wasEdit) => {
          setTaskForm(null);
          load();
          show(wasEdit ? 'Task updated' : 'Task added');
        }}
        onError={(msg) => show(msg, 'error')}
      />
      <TaskDoneModal
        open={!!pendingDoneTask}
        task={pendingDoneTask}
        saving={taskBusy}
        onClose={() => setPendingDoneTask(null)}
        onConfirm={async (note) => {
          if (!pendingDoneTask?.id) return;
          setTaskBusy(true);
          try {
            await api.put(`/tasks/${pendingDoneTask.id}`, { status: 'done', complete_note: note || null });
            setPendingDoneTask(null);
            load();
            show('Task completed');
          } catch (err) {
            show(err.message, 'error');
          } finally {
            setTaskBusy(false);
          }
        }}
      />
      <Modal open={!!pendingDeleteTask} onClose={() => !taskBusy && setPendingDeleteTask(null)} title="Delete task">
        <p className="text-sm text-slate-600">
          Are you sure you want to delete “{pendingDeleteTask?.title}”? This cannot be undone.
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="btn-secondary" disabled={taskBusy} onClick={() => setPendingDeleteTask(null)}>
            Cancel
          </button>
          <button
            type="button"
            className="btn-danger"
            disabled={taskBusy}
            onClick={async () => {
              if (!pendingDeleteTask?.id) return;
              setTaskBusy(true);
              try {
                await api.del(`/tasks/${pendingDeleteTask.id}`);
                setPendingDeleteTask(null);
                load();
                show('Task deleted');
              } catch (err) {
                show(err.message, 'error');
              } finally {
                setTaskBusy(false);
              }
            }}
          >
            {taskBusy ? 'Deleting…' : 'Delete'}
          </button>
        </div>
      </Modal>
      <Toast {...toast} />
    </div>
  );
}

function StageHistoryCard({ rows, labels = {} }) {
  const label = (stage) => labels[stage] || (stage ? String(stage).replace(/_/g, ' ') : '-');
  return (
    <div className="card p-4">
      <h3 id="stage-history-heading" className="font-semibold text-slate-800 mb-3">Stage history</h3>
      {!rows?.length ? (
        <p className="text-sm text-slate-400">No stage changes yet.</p>
      ) : (
        <ol
          aria-labelledby="stage-history-heading"
          className="min-h-[3.75rem] max-h-[16.5rem] space-y-2 overflow-y-auto overscroll-contain pr-1"
        >
          {rows.map((row) => (
            <li key={row.id} className="text-sm border border-slate-100 rounded-lg px-3 py-2">
              <div className="text-slate-800">
                {label(row.from_stage)} → {label(row.to_stage)}
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                {fmtDateTime(row.created_at)}
                {row.user_name ? ` · ${row.user_name}` : ' · System'}
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function StageDropdown({ stage, onChange, labels = {} }) {
  const stageLabel = (code) => labels[code] || String(code || '').replace(/_/g, ' ');
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const onDoc = (e) => {
      if (rootRef.current?.contains(e.target)) return;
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

  return (
    <div className="relative" ref={rootRef}>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="flex items-center gap-1"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label="Pipeline stage"
      >
        <StageBadge stage={stage} label={stageLabel(stage)} />
        <ChevronDown size={13} className={`text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="absolute z-10 mt-1 w-48 max-h-72 overflow-y-auto overflow-hidden rounded-lg border border-slate-200 bg-white py-1 shadow-lg">
          {STAGE_FLOW.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => { onChange(s); setOpen(false); }}
              className={`flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm ${
                s === stage ? 'bg-slate-50 font-medium text-slate-900' : 'text-slate-600 hover:bg-slate-50'
              }`}
            >
              <span>{stageLabel(s)}</span>
              {s === stage ? <Check size={14} className="shrink-0 text-brand-500" /> : <span className="w-3.5 shrink-0" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Composer({ customerId, leadId, onSent, onError }) {
  const [channel, setChannel] = useState('whatsapp');
  const [body, setBody] = useState('');
  const [sending, setSending] = useState(false);
  const [named, setNamed] = useState([]);

  useEffect(() => {
    api.get('/settings').then((d) => {
      setNamed(Array.isArray(d.settings?.templates?.custom) ? d.settings.templates.custom : []);
    }).catch(() => setNamed([]));
  }, []);

  const send = async () => {
    if (!body.trim()) return;
    setSending(true);
    try {
      const result = await api.post(`/customers/${customerId}/messages`, {
        channel,
        body,
        ...(leadId ? { lead_id: leadId } : {}),
      });
      setBody('');
      onSent({ ...result, channel });
    } catch (err) {
      onError(err.message);
      onSent({ status: 'failed', channel, error: err.message });
    } finally { setSending(false); }
  };

  return (
    <div className="mt-4 pt-3 border-t border-slate-100">
      <div className="flex gap-1 mb-2">
        {['whatsapp', 'email'].map((c) => (
          <button key={c} onClick={() => setChannel(c)} className={`px-2.5 py-1 rounded-md text-xs font-medium capitalize ${channel === c ? 'bg-navy-900 text-white' : 'bg-slate-100 text-slate-500'}`}>{c}</button>
        ))}
      </div>
      {named.length > 0 && (
        <div className="mb-2">
          <label className="label" htmlFor="named-template">Insert template</label>
          <SelectMenu
            id="named-template"
            label="Insert template"
            value=""
            onChange={(key) => {
              const row = named.find((t) => t.key === key);
              if (row) setBody(row.body);
            }}
            options={[
              { value: '', label: 'Insert template…' },
              ...named.map((t) => ({ value: t.key, label: t.key })),
            ]}
          />
        </div>
      )}
      <div className="flex gap-2">
        <textarea className="input flex-1 !py-2" rows={2} value={body} onChange={(e) => setBody(e.target.value)} placeholder={`Write a ${channel} message…`} />
        <button type="button" onClick={send} disabled={sending || !body.trim()} className="btn-primary self-end" aria-label="Send message"><Send size={15} /></button>
      </div>
    </div>
  );
}

function sentViaLabel(via) {
  if (!via) return '';
  return String(via).split('+').map((part) => {
    if (part === 'whatsapp') return 'WhatsApp';
    if (part === 'email') return 'Email';
    return part;
  }).join(' + ');
}

function quoteLockedForEdit(status) {
  return status === 'accepted' || status === 'declined' || status === 'superseded';
}

function quoteEditLockedHint(status) {
  if (status === 'accepted') return 'Accepted quote cannot be edited.';
  if (status === 'declined') return 'Declined quote cannot be edited.';
  if (status === 'superseded') return 'This quote was replaced by a later version.';
  return '';
}

function QuoteSendButton({ label, busyLabel, busy, disabled, blocked, blockedHint, onClick }) {
  const button = (
    <button
      type="button"
      aria-label={label}
      aria-busy={busy || undefined}
      disabled={disabled || blocked}
      onClick={blocked ? undefined : onClick}
      className={`btn-secondary !py-1 !px-2 text-xs w-full inline-flex items-center justify-center gap-1 ${blocked ? 'pointer-events-none opacity-50' : ''}`}
    >
      {busy ? <><Loader2 size={12} className="animate-spin" /> {busyLabel}</> : label}
    </button>
  );
  const wrapClass = 'block min-w-0 flex-1 basis-0';
  if (!blocked) return <span className={wrapClass}>{button}</span>;
  return (
    <HoverTooltip text={blockedHint} className={wrapClass}>
      {button}
    </HoverTooltip>
  );
}

function QuoteDecisionPanel({
  canWhatsApp,
  canEmail,
  busy,
  actionBusy,
  onSendWhatsApp,
  onSendEmail,
  onAccept,
  onDecline,
}) {
  return (
    <div className="mt-2 space-y-2">
      <div>
        <p className="mb-1 text-[11px] font-medium text-slate-500">Send to customer</p>
        <div className="flex gap-1.5">
          <QuoteSendButton
            label="Send WhatsApp"
            busyLabel="Sending…"
            busy={actionBusy('whatsapp')}
            disabled={busy}
            blocked={!canWhatsApp}
            blockedHint="No phone on this lead"
            onClick={onSendWhatsApp}
          />
          <QuoteSendButton
            label="Send Email"
            busyLabel="Sending…"
            busy={actionBusy('email')}
            disabled={busy}
            blocked={!canEmail}
            blockedHint="No email on this lead"
            onClick={onSendEmail}
          />
        </div>
      </div>
      <div>
        <p className="mb-1 text-[11px] font-medium text-slate-500">Submit decision</p>
        {!canWhatsApp && !canEmail && (
          <p className="mb-1.5 text-[11px] leading-relaxed text-slate-500">
            No WhatsApp or email on this lead. Record the decision if they agreed in person or by phone.
          </p>
        )}
        <div className="flex gap-1.5">
          <button
            type="button"
            aria-label="Accepted"
            aria-busy={actionBusy('accepted') || undefined}
            disabled={busy}
            onClick={onAccept}
            className="btn-secondary !py-1 !px-2 text-xs flex-1 inline-flex items-center justify-center gap-1 !text-emerald-700"
          >
            {actionBusy('accepted') ? <><Loader2 size={12} className="animate-spin" /> Saving…</> : <><Check size={12} /> Accepted</>}
          </button>
          <button
            type="button"
            aria-label="Declined"
            aria-busy={actionBusy('declined') || undefined}
            disabled={busy}
            onClick={onDecline}
            className="btn-secondary !py-1 !px-2 text-xs flex-1 inline-flex items-center justify-center gap-1 !text-rose-600"
          >
            {actionBusy('declined') ? <><Loader2 size={12} className="animate-spin" /> Saving…</> : <><X size={12} /> Declined</>}
          </button>
        </div>
      </div>
    </div>
  );
}

function contactHasValue(list, id) {
  const rows = Array.isArray(list) ? list : [];
  if (id != null && id !== '') {
    const row = rows.find((item) => Number(item.id) === Number(id));
    return Boolean(String(row?.value || '').trim());
  }
  return rows.some((item) => String(item?.value || '').trim());
}

function quoteCanSendWhatsApp(quote, customer, lead) {
  return contactHasValue(customer?.phones, quote?.phone_id || lead?.phone_id);
}

function quoteCanSendEmail(quote, customer, lead) {
  return contactHasValue(customer?.emails, quote?.email_id || lead?.email_id);
}

function invoiceCanSendWhatsApp(customer, lead) {
  return contactHasValue(customer?.phones, lead?.phone_id);
}

function invoiceCanSendEmail(customer, lead) {
  return contactHasValue(customer?.emails, lead?.email_id);
}

function QuotesCard({ quotes, customer, lead, onEdit, onChanged, show }) {
  const [acceptQuote, setAcceptQuote] = useState(null);
  const [jobPrompt, setJobPrompt] = useState(null);
  const [pickedExtras, setPickedExtras] = useState([]);
  const [busy, setBusy] = useState(null);
  const [cloneQuote, setCloneQuote] = useState(null);
  const [cloneTitle, setCloneTitle] = useState('');
  const [cloning, setCloning] = useState(false);
  const [deleteQuote, setDeleteQuote] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [archiveQuote, setArchiveQuote] = useState(null);
  const [archiving, setArchiving] = useState(false);

  const quoteBusy = (id) => busy?.quoteId === id;
  const actionBusy = (id, action) => busy?.quoteId === id && busy.action === action;

  const send = async (q, channels) => {
    const action = channels[0] === 'whatsapp' ? 'whatsapp' : 'email';
    setBusy({ quoteId: q.id, action });
    try {
      await api.post(`/quotes/${q.id}/send`, { channels });
      show('Quote sent');
      await onChanged();
    } catch (err) { show(err.message, 'error'); }
    finally { setBusy(null); }
  };
  const decide = async (q, decision, { accepted_extra_indexes, create_job } = {}) => {
    setBusy({ quoteId: q.id, action: decision });
    try {
      const result = await api.post(`/quotes/${q.id}/decision`, { decision, accepted_extra_indexes, create_job });
      setAcceptQuote(null);
      if (decision === 'accepted' && !result?.job_id) {
        show('Quote accepted');
        await onChanged();
        setJobPrompt({ quote: { ...q, status: 'accepted' }, extras: accepted_extra_indexes });
        return;
      }
      if (decision === 'accepted' && result?.job_id) show(q.status === 'accepted' ? 'Job created' : 'Quote accepted and job created');
      else show(`Quote marked ${decision}`);
      setJobPrompt(null);
      await onChanged();
    } catch (err) { show(err.message, 'error'); }
    finally { setBusy(null); }
  };
  const requestAccept = (q) => {
    const extras = Array.isArray(q.optional_extras) ? q.optional_extras : [];
    if (!extras.length) {
      decide(q, 'accepted', { create_job: false });
      return;
    }
    setPickedExtras([]);
    setAcceptQuote(q);
  };
  const confirmExtrasThenAccept = () => {
    if (!acceptQuote) return;
    decide(acceptQuote, 'accepted', { accepted_extra_indexes: pickedExtras, create_job: false });
  };
  const openClone = (q) => {
    setCloneQuote(q);
    setCloneTitle(q.title || '');
  };
  const clone = async (e) => {
    e.preventDefault();
    if (!cloneQuote) return;
    const title = cloneTitle.trim();
    if (!title) return;
    setCloning(true);
    try {
      const created = await api.post(`/quotes/${cloneQuote.id}/clone`, { title });
      show(`Quote ${created.ref} cloned${['sent', 'expired', 'declined'].includes(cloneQuote.status) ? ` — ${cloneQuote.ref} archived` : ''}`);
      setCloneQuote(null);
      onChanged();
      if (created.quote) onEdit(created.quote);
    } catch (err) { show(err.message, 'error'); }
    finally { setCloning(false); }
  };
  const remove = async () => {
    if (!deleteQuote) return;
    setDeleting(true);
    try {
      await api.del(`/quotes/${deleteQuote.id}`);
      show(`Quote ${deleteQuote.ref} deleted`);
      setDeleteQuote(null);
      onChanged();
    } catch (err) { show(err.message, 'error'); }
    finally { setDeleting(false); }
  };
  const archive = async () => {
    if (!archiveQuote) return;
    setArchiving(true);
    try {
      await api.post(`/quotes/${archiveQuote.id}/archive`);
      show(`Quote ${archiveQuote.ref} archived`);
      setArchiveQuote(null);
      onChanged();
    } catch (err) { show(err.message, 'error'); }
    finally { setArchiving(false); }
  };
  const downloadPdf = async (q) => {
    try {
      const { pdf } = await api.post(`/quotes/${q.id}/pdf`);
      await api.download(`/files/${encodeURIComponent(pdf)}?download=1`, `${q.ref}.pdf`);
    } catch (err) { show(err.message, 'error'); }
  };
  const extras = Array.isArray(acceptQuote?.optional_extras) ? acceptQuote.optional_extras : [];
  const toggleExtra = (i) => {
    setPickedExtras((cur) => (cur.includes(i) ? cur.filter((x) => x !== i) : [...cur, i]));
  };

  return (
    <div className="card p-4">
      <h3 id="quotes-heading" className="font-semibold text-slate-800 mb-3 flex items-center gap-2"><FileText size={16} /> Quotes</h3>
      {quotes.length === 0 && <p className="text-sm text-slate-400">No quotes yet.</p>}
      {quotes.length > 0 && (
      <ScrollableLeadList labelledBy="quotes-heading" count={quotes.length} fallbackClass="max-h-[24rem]">
        {quotes.map((q) => (
          <div key={q.id} role="listitem" className="border border-slate-100 rounded-lg p-3">
            <div className="flex items-center justify-between">
              {quoteLockedForEdit(q.status) ? (
                <span className="font-medium text-sm text-slate-800">{q.ref}</span>
              ) : (
                <button type="button" onClick={() => onEdit(q)} className="font-medium text-sm text-slate-800 hover:text-brand-600 text-left">{q.ref}</button>
              )}
              <StatusBadge status={q.status} />
            </div>
            <div className="text-xs text-slate-500 mt-0.5">{q.title}</div>
            <div className="text-sm font-semibold text-slate-900 mt-1">{money(q.total)}</div>
            {q.sent_at && (
              <div className="text-xs text-slate-400 mt-1">
                {q.sent_via ? `Sent via ${sentViaLabel(q.sent_via)} · ${fmtDateTime(q.sent_at)}` : `Sent · ${fmtDateTime(q.sent_at)}`}
              </div>
            )}
            {['draft', 'sent'].includes(q.status) && (
              <QuoteDecisionPanel
                quote={q}
                canWhatsApp={quoteCanSendWhatsApp(q, customer, lead)}
                canEmail={quoteCanSendEmail(q, customer, lead)}
                busy={quoteBusy(q.id)}
                actionBusy={(action) => actionBusy(q.id, action)}
                onSendWhatsApp={() => send(q, ['whatsapp'])}
                onSendEmail={() => send(q, ['email'])}
                onAccept={() => requestAccept(q)}
                onDecline={() => decide(q, 'declined')}
              />
            )}
            <div className="flex flex-wrap gap-1.5 mt-1.5">
              <button type="button" onClick={() => downloadPdf(q)} className="btn-ghost !py-1 !px-2 text-xs inline-flex items-center gap-1">
                <Download size={12} /> Download PDF
              </button>
              {quoteLockedForEdit(q.status) ? (
                <HoverTooltip text={quoteEditLockedHint(q.status)}>
                  <button
                    type="button"
                    disabled
                    className="btn-ghost !py-1 !px-2 text-xs inline-flex items-center gap-1 pointer-events-none"
                  >
                    <Pencil size={12} /> Edit
                  </button>
                </HoverTooltip>
              ) : (
                <button type="button" onClick={() => onEdit(q)} className="btn-ghost !py-1 !px-2 text-xs inline-flex items-center gap-1">
                  <Pencil size={12} /> Edit
                </button>
              )}
              <button type="button" onClick={() => openClone(q)} className="btn-ghost !py-1 !px-2 text-xs inline-flex items-center gap-1">
                <Copy size={12} /> Clone
              </button>
              {['draft', 'sent', 'expired', 'declined'].includes(q.status) && (
                <button type="button" onClick={() => setArchiveQuote(q)} className="btn-ghost !py-1 !px-2 text-xs inline-flex items-center gap-1">
                  <Archive size={12} /> Archive
                </button>
              )}
              <button type="button" onClick={() => setDeleteQuote(q)} className="btn-ghost !py-1 !px-2 text-xs inline-flex items-center gap-1 !text-rose-600 hover:!text-rose-700">
                <Trash2 size={12} /> Delete
              </button>
            </div>
            {q.status === 'accepted' && !q.job_id && (
              <div className="mt-2 rounded-lg bg-amber-50 px-3 py-2 ring-1 ring-amber-200/80">
                <p className="text-xs font-semibold text-amber-950">Next step: create a job</p>
                <p className="mt-0.5 text-[11px] leading-relaxed text-amber-800">
                  The quote is won. A job is needed before you can put dates and crew on the diary.
                </p>
                <button
                  type="button"
                  className="btn-primary mt-2 !py-1 !px-2 text-xs inline-flex items-center gap-1"
                  disabled={quoteBusy(q.id)}
                  aria-busy={actionBusy(q.id, 'accepted') || undefined}
                  onClick={() => decide(q, 'accepted', { create_job: true })}
                >
                  {actionBusy(q.id, 'accepted') ? <><Loader2 size={12} className="animate-spin" /> Creating…</> : <><Briefcase size={12} /> Create job</>}
                </button>
              </div>
            )}
          </div>
        ))}
      </ScrollableLeadList>
      )}

      <Modal
        open={!!cloneQuote}
        onClose={() => !cloning && setCloneQuote(null)}
        title="Clone quote"
        subtitle={cloneQuote ? `Copies ${cloneQuote.ref} as a new draft${['sent', 'expired', 'declined'].includes(cloneQuote.status) ? `. ${cloneQuote.ref} will be archived.` : '.'}` : null}
      >
        {cloneQuote && (
          <form onSubmit={clone} className="space-y-3">
            <div>
              <label className="label" htmlFor="clone-quote-title">Quote title</label>
              <input
                id="clone-quote-title"
                className="input"
                value={cloneTitle}
                onChange={(e) => setCloneTitle(e.target.value)}
                placeholder="e.g. Full re-roof - rear slope"
                required
                autoFocus
              />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" className="btn-secondary" disabled={cloning} onClick={() => setCloneQuote(null)}>Cancel</button>
              <button type="submit" className="btn-primary" disabled={cloning || !cloneTitle.trim()}>
                {cloning ? 'Cloning…' : 'Clone quote'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      <Modal
        open={!!deleteQuote}
        onClose={() => !deleting && setDeleteQuote(null)}
        title="Delete quote"
      >
        <p className="text-sm text-slate-600">
          Delete {deleteQuote?.ref}{deleteQuote?.title ? ` - ${deleteQuote.title}` : ''}? This cannot be undone.
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="btn-secondary" disabled={deleting} onClick={() => setDeleteQuote(null)}>Cancel</button>
          <button type="button" className="btn-danger" disabled={deleting} onClick={remove}>
            {deleting ? 'Deleting…' : 'Delete quote'}
          </button>
        </div>
      </Modal>

      <Modal
        open={!!archiveQuote}
        onClose={() => !archiving && setArchiveQuote(null)}
        title="Archive quote"
      >
        <p className="text-sm text-slate-600">
          Archive {archiveQuote?.ref}{archiveQuote?.title ? ` - ${archiveQuote.title}` : ''}? It stays on this customer for history, but will not be sent or accepted. Clone it first if you still need a live version.
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="btn-secondary" disabled={archiving} onClick={() => setArchiveQuote(null)}>Cancel</button>
          <button type="button" className="btn-primary" disabled={archiving} onClick={archive}>
            {archiving ? 'Archiving…' : 'Archive quote'}
          </button>
        </div>
      </Modal>

      <Modal open={!!acceptQuote} onClose={() => !busy && setAcceptQuote(null)} title="Accept quote">
        {acceptQuote && (
          <div className="space-y-3">
            <p className="text-sm text-slate-600">Tick the optional extras that were accepted. They are not in the quoted total; ticked amounts are added to the job.</p>
            <div className="space-y-2">
              {extras.map((ex, i) => (
                <label key={i} className="flex items-center gap-2 text-sm text-slate-800">
                  <input
                    type="checkbox"
                    className="h-4 w-4 shrink-0 accent-brand-500"
                    checked={pickedExtras.includes(i)}
                    onChange={() => toggleExtra(i)}
                  />
                  <span className="flex-1">{ex.description}</span>
                  <span className="font-medium">{money(ex.amount)}</span>
                </label>
              ))}
            </div>
            <div className="flex gap-2 justify-end">
              <button type="button" className="btn-secondary" disabled={quoteBusy(acceptQuote.id)} onClick={() => setAcceptQuote(null)}>Cancel</button>
              <button type="button" className="btn-primary inline-flex items-center gap-1.5" disabled={quoteBusy(acceptQuote.id)} onClick={confirmExtrasThenAccept}>
                {actionBusy(acceptQuote.id, 'accepted') ? <><Loader2 size={14} className="animate-spin" /> Saving…</> : 'Accept quote'}
              </button>
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={!!jobPrompt}
        onClose={() => !busy && setJobPrompt(null)}
        title="Next step: create a job"
        subtitle={jobPrompt?.quote ? `${jobPrompt.quote.ref}${jobPrompt.quote.title ? ` · ${jobPrompt.quote.title}` : ''}` : null}
        footer={jobPrompt ? (
          <>
            <button
              type="button"
              className="btn-secondary"
              disabled={quoteBusy(jobPrompt.quote.id)}
              onClick={() => setJobPrompt(null)}
            >
              Not now
            </button>
            <button
              type="button"
              className="btn-primary inline-flex items-center gap-1.5"
              disabled={quoteBusy(jobPrompt.quote.id)}
              onClick={() => decide(jobPrompt.quote, 'accepted', {
                accepted_extra_indexes: jobPrompt.extras,
                create_job: true,
              })}
            >
              {actionBusy(jobPrompt.quote.id, 'accepted')
                ? <><Loader2 size={14} className="animate-spin" /> Creating…</>
                : <><Briefcase size={14} /> Create job</>}
            </button>
          </>
        ) : null}
      >
        {jobPrompt && (
          <div className="space-y-3 text-sm leading-relaxed text-slate-600">
            <p>
              <span className="font-medium text-slate-800">{jobPrompt.quote.ref}</span> is accepted and the customer is Won.
            </p>
            <p>
              A job is what you put on the diary - dates, lads, and the work itself. Create it now, or come back to this quote when you are ready.
            </p>
          </div>
        )}
      </Modal>
    </div>
  );
}

const TASK_ICON_BTN = 'inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 transition hover:bg-white hover:shadow-sm';

function TasksCard({ tasks, onEdit, onDone, onDelete }) {
  const rows = tasks || [];
  return (
    <div className="card p-4">
      <h3 id="lead-tasks-heading" className="mb-3 font-semibold text-slate-800 flex items-center gap-2">
        <CheckSquare size={16} /> Tasks
      </h3>
      {rows.length === 0 && <p className="text-sm text-slate-400">No tasks on this enquiry yet.</p>}
      {rows.length > 0 && (
        <ScrollableLeadList labelledBy="lead-tasks-heading" count={rows.length} fallbackClass="max-h-[16rem]">
          {rows.map((t) => (
            <div key={t.id} role="listitem" className="rounded-xl border border-slate-100 bg-slate-50/40 p-3 text-sm">
              <div className="flex items-center gap-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium text-slate-800" title={t.title}>{t.title}</p>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                    <PriorityBadge priority={t.priority} />
                    <span>
                      {t.due_date ? `Due ${fmtDate(t.due_date)}` : 'No due date'}
                      {t.assignee_name ? ` · ${t.assignee_name}` : ''}
                    </span>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <StatusBadge status={t.status} />
                  <div className="flex items-center rounded-xl bg-white p-0.5 ring-1 ring-slate-200/80">
                    {t.status === 'open' ? (
                      <HoverTooltip text="Mark done">
                        <button
                          type="button"
                          className={`${TASK_ICON_BTN} hover:text-emerald-700`}
                          aria-label={`Mark ${t.title} done`}
                          onClick={() => onDone(t)}
                        >
                          <CheckCircle2 size={16} />
                        </button>
                      </HoverTooltip>
                    ) : null}
                    <HoverTooltip text="Edit">
                      <button
                        type="button"
                        className={`${TASK_ICON_BTN} hover:text-slate-900`}
                        aria-label={`Edit ${t.title}`}
                        onClick={() => onEdit(t)}
                      >
                        <Pencil size={14} />
                      </button>
                    </HoverTooltip>
                    <HoverTooltip text="Delete">
                      <button
                        type="button"
                        className={`${TASK_ICON_BTN} hover:text-rose-600`}
                        aria-label={`Delete ${t.title}`}
                        onClick={() => onDelete(t)}
                      >
                        <Trash2 size={14} />
                      </button>
                    </HoverTooltip>
                  </div>
                </div>
              </div>
              {t.status === 'done' ? (
                <VisitCompleteRemarks note={t.complete_note} className="mt-2" />
              ) : null}
            </div>
          ))}
        </ScrollableLeadList>
      )}
    </div>
  );
}

function AppointmentsCard({ appts, onReschedule, onCancel, onComplete, completingId }) {
  return (
    <div className="card p-4">
      <h3 id="site-visits-heading" className="font-semibold text-slate-800 mb-3 flex items-center gap-2"><Calendar size={16} /> Site visits</h3>
      {appts.length === 0 && <p className="text-sm text-slate-400">None booked.</p>}
      {appts.length > 0 && (
      <ScrollableLeadList labelledBy="site-visits-heading" count={appts.length} fallbackClass="max-h-[21rem]">
        {appts.map((a) => (
          <div key={a.id} role="listitem" className="border border-slate-100 rounded-lg p-3 text-sm">
            <div className="flex justify-between items-start gap-2">
              <div>
                <span className="font-medium text-slate-800">{fmtDateTime(a.start)}</span>
                <div className="text-xs text-slate-500 mt-0.5">{visitTypeLabel(a.visit_type)}</div>
              </div>
              <StatusBadge status={a.status} />
            </div>
            {a.address && (
              <div className="mt-1 flex items-center gap-1.5 text-sm text-slate-500">
                <MapPin size={13} className="shrink-0 text-slate-400" />
                {a.address}
              </div>
            )}
            {a.assignee_name && (
              <div className="mt-0.5 flex items-center gap-1.5 text-xs text-slate-500">
                <Users size={12} className="shrink-0 text-slate-400" />
                Assigned to {a.assignee_name}
              </div>
            )}
            {a.gcal_status === 'synced' && <div className="text-xs text-emerald-600 mt-1">✓ Synced to Google Calendar</div>}
            {a.status === 'done' && (
              <VisitCompleteRemarks note={a.complete_note} className="mt-2" />
            )}
            {(canChangeVisit(a) || canCompleteVisit(a) || a.status === 'done') && (
              <div className="flex flex-wrap items-center gap-3 mt-2">
                {canChangeVisit(a) && (
                  <>
                    <button type="button" className="btn-secondary text-xs py-1 px-2" onClick={() => onReschedule(a)}>Reschedule</button>
                    <button type="button" className="btn-secondary text-xs py-1 px-2" onClick={() => onCancel(a)}>Cancel</button>
                  </>
                )}
                {(canCompleteVisit(a) || a.status === 'done') && (
                  <VisitCompleteTick
                    done={a.status === 'done'}
                    saving={completingId === a.id}
                    onComplete={() => onComplete(a)}
                  />
                )}
              </div>
            )}
          </div>
        ))}
      </ScrollableLeadList>
      )}
    </div>
  );
}

function CancelVisitModal({ appointment, onClose, onCancelled, onError }) {
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (appointment) setNote('');
  }, [appointment]);

  const submit = async (e) => {
    e.preventDefault();
    if (!appointment?.id) return;
    setSaving(true);
    try {
      await api.put(`/appointments/${appointment.id}`, {
        status: 'cancelled',
        cancel_note: note.trim(),
      });
      onCancelled();
    } catch (err) {
      onError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={!!appointment} onClose={onClose} title="Cancel visit">
      <form onSubmit={submit} className="space-y-3">
        <p className="text-sm text-slate-500">
          This visit will be marked cancelled. The customer stays in their current pipeline stage.
        </p>
        <div>
          <label className="label" htmlFor="cancel-visit-note">Note (optional)</label>
          <textarea
            id="cancel-visit-note"
            className="input"
            rows={2}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Why it was cancelled"
          />
        </div>
        <div className="flex gap-2 justify-end">
          <button type="button" className="btn-secondary" onClick={onClose}>Keep visit</button>
          <button type="submit" className="btn-primary" disabled={saving}>{saving ? 'Cancelling…' : 'Cancel visit'}</button>
        </div>
      </form>
    </Modal>
  );
}

function JobsCard({ jobs, onOpen }) {
  return (
    <div className="card p-4">
      <h3 id="jobs-heading" className="font-semibold text-slate-800 mb-3 flex items-center gap-2"><Briefcase size={16} /> Jobs</h3>
      {jobs.length === 0 && <p className="text-sm text-slate-400">No jobs yet.</p>}
      {jobs.length > 0 && (
      <ScrollableLeadList labelledBy="jobs-heading" count={jobs.length} fallbackClass="max-h-[13rem]">
        {jobs.map((j) => (
          <div key={j.id} role="listitem" className="border border-slate-100 rounded-lg p-3 text-sm">
            <div className="flex justify-between items-start">
              <button type="button" onClick={() => onOpen(j.id)} className="font-medium text-slate-800 hover:text-brand-600 text-left">{j.title}</button>
              <StatusBadge status={j.status} />
            </div>
            {j.quote_ref && <div className="text-xs text-slate-500 mt-0.5">From {j.quote_ref}</div>}
            {j.value != null && j.value !== '' && (
              <div className="text-sm font-semibold text-slate-900 mt-1">{money(j.value)}</div>
            )}
            {j.start_date && <div className="text-xs text-slate-500 mt-0.5">{fmtDate(j.start_date)}{j.end_date && j.end_date !== j.start_date ? ` – ${fmtDate(j.end_date)}` : ''}</div>}
            {j.crew && <div className="text-xs text-slate-400 mt-0.5">Crew: {j.crew}</div>}
          </div>
        ))}
      </ScrollableLeadList>
      )}
    </div>
  );
}

function InvoicesCard({ invoices, customer, lead, onOpen, onPay, onChanged, show }) {
  const [sending, setSending] = useState(null);

  const send = async (inv, channels) => {
    const action = channels[0] === 'whatsapp' ? 'whatsapp' : 'email';
    setSending({ id: inv.id, action });
    try {
      const result = await api.post(`/invoices/${inv.id}/send`, { channels });
      show(invoiceSentMessage(result));
      onChanged();
    } catch (err) { show(err.message, 'error'); }
    finally { setSending(null); }
  };
  const downloadPdf = async (inv) => {
    try { await downloadInvoicePdf(inv); }
    catch (err) { show(err.message, 'error'); }
  };

  return (
    <div className="card p-4">
      <h3 id="invoices-heading" className="font-semibold text-slate-800 mb-3 flex items-center gap-2"><Receipt size={16} /> Invoices</h3>
      {invoices.length === 0 && <p className="text-sm text-slate-400">No invoices yet.</p>}
      {invoices.length > 0 && (
      <ScrollableLeadList labelledBy="invoices-heading" count={invoices.length} fallbackClass="max-h-[18rem]">
        {invoices.map((i) => (
          <div key={i.id} role="listitem" className="border border-slate-100 rounded-lg p-3 text-sm">
            <div className="flex justify-between items-start">
              <button type="button" onClick={() => onOpen(i)} className="font-medium text-slate-800 hover:text-brand-600 text-left">{i.ref}</button>
              <StatusBadge status={i.status} />
            </div>
            <div className="text-sm font-semibold text-slate-900 mt-1">{money(i.total)}</div>
            <InvoiceTaxSummary invoice={i} compact />
            <div className="text-xs text-slate-600 mt-1">
              Paid {money(i.amount_paid || 0)} · Outstanding {money(i.outstanding ?? invoiceOutstanding(i))}
            </div>
            {i.vat_treatment === 'reverse_charge' && i.reverse_charge_notice && (
              <p className="text-xs text-amber-800 bg-amber-50 rounded px-2 py-1 mt-1.5">{i.reverse_charge_notice}</p>
            )}
            {i.status !== 'paid' && i.due_date && <div className="text-xs text-slate-500 mt-0.5">Due {fmtDate(i.due_date)}</div>}
            <div className="flex flex-wrap gap-1.5 mt-2">
              <InvoiceSendButtons
                status={i.status}
                canWhatsApp={invoiceCanSendWhatsApp(customer, lead)}
                canEmail={invoiceCanSendEmail(customer, lead)}
                sending={sending?.id === i.id ? sending.action : null}
                onSend={(channels) => send(i, channels)}
              />
              {canRecordPayment(i.status) && (
                <button type="button" onClick={() => onPay(i)} className="btn-secondary !py-1 !px-2 text-xs">Record payment</button>
              )}
              <button type="button" onClick={() => downloadPdf(i)} className="btn-ghost !py-1 !px-2 text-xs inline-flex items-center gap-1">
                <Download size={12} /> Download PDF
              </button>
            </div>
          </div>
        ))}
      </ScrollableLeadList>
      )}
    </div>
  );
}

function groupFollowupsByQuote(followups) {
  const map = new Map();
  for (const f of followups) {
    const key = f.quote_id != null ? String(f.quote_id) : (f.quote_ref || 'unknown');
    if (!map.has(key)) map.set(key, { quote_id: f.quote_id, quote_ref: f.quote_ref, followup_task: f.followup_task || null, steps: [] });
    const g = map.get(key);
    if (!g.followup_task && f.followup_task) g.followup_task = f.followup_task;
    g.steps.push(f);
  }
  return [...map.values()];
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function localDateFromIso(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function localTimeFromIso(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '09:00';
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function isoFromLocal(date, time) {
  if (!date || !time) return null;
  const d = new Date(`${date}T${time}`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function FollowupsCard({ followups, onChanged, show }) {
  const [cancelling, setCancelling] = useState(null);
  const [cancellingStep, setCancellingStep] = useState(null);
  const [editing, setEditing] = useState(null);
  const [editDate, setEditDate] = useState('');
  const [editTime, setEditTime] = useState('09:00');
  const [savingWhen, setSavingWhen] = useState(false);
  const groups = groupFollowupsByQuote(followups);

  function openSchedule(step) {
    setEditing(step);
    setEditDate(localDateFromIso(step.scheduled_at));
    setEditTime(localTimeFromIso(step.scheduled_at));
  }

  async function cancelRemaining(quoteId) {
    setCancelling(quoteId);
    try {
      await api.post(`/quotes/${quoteId}/followups/cancel`);
      show('Remaining follow-ups cancelled');
      onChanged();
    } catch (err) {
      show(err.message, 'error');
    } finally {
      setCancelling(null);
    }
  }

  async function cancelStep(step) {
    if (!step?.quote_id) return;
    setCancellingStep(step.id);
    try {
      await api.post(`/quotes/${step.quote_id}/followups/${step.id}/cancel`);
      show('Follow-up cancelled');
      onChanged();
    } catch (err) {
      show(err.message, 'error');
    } finally {
      setCancellingStep(null);
    }
  }

  async function saveSchedule(e) {
    e.preventDefault();
    if (!editing?.quote_id) return;
    const scheduledAt = isoFromLocal(editDate, editTime);
    if (!scheduledAt) {
      show('Enter a valid date and time', 'error');
      return;
    }
    setSavingWhen(true);
    try {
      await api.put(`/quotes/${editing.quote_id}/followups/${editing.id}`, { scheduled_at: scheduledAt });
      show('Follow-up time updated');
      setEditing(null);
      onChanged();
    } catch (err) {
      show(err.message, 'error');
    } finally {
      setSavingWhen(false);
    }
  }

  return (
    <div className="card p-4">
      <h3 className="font-semibold text-slate-800 mb-3">Automatic follow-ups</h3>
      <div className="space-y-4">
        {groups.map((g) => {
          const pending = g.steps.some((s) => s.status === 'pending');
          return (
            <div key={g.quote_id || g.quote_ref} className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-2 min-w-0">
                  <span className="text-xs font-medium text-slate-500">{g.quote_ref || 'Quote'}</span>
                  {g.followup_task?.id && (
                    <Link
                      to={taskHref(g.followup_task)}
                      className="badge bg-sky-50 text-sky-700 hover:bg-sky-100"
                    >
                      Follow-up task
                    </Link>
                  )}
                </span>
                {pending && g.quote_id != null && (
                  <button
                    type="button"
                    disabled={cancelling === g.quote_id}
                    onClick={() => cancelRemaining(g.quote_id)}
                    className="btn-ghost !py-1 !px-2 text-xs"
                  >
                    {cancelling === g.quote_id ? 'Cancelling…' : 'Cancel remaining'}
                  </button>
                )}
              </div>
              {g.steps.map((f) => (
                <div key={f.id} className="flex items-center justify-between text-sm gap-2">
                  <span className="text-slate-600">
                    Step {f.step} · {f.channel}
                    {f.scheduled_at ? ` · ${fmtDateTime(f.scheduled_at)}` : ''}
                  </span>
                  <span className="flex items-center gap-1.5 shrink-0">
                    <StatusBadge status={f.status} />
                    {f.status === 'pending' && g.quote_id != null && (
                      <>
                        <HoverTooltip text="Change date">
                          <button
                            type="button"
                            className="btn-ghost !p-1.5"
                            aria-label="Change date"
                            onClick={() => openSchedule(f)}
                          >
                            <Pencil size={14} />
                          </button>
                        </HoverTooltip>
                        <HoverTooltip text="Cancel this follow-up">
                          <button
                            type="button"
                            className="btn-ghost !p-1.5 !text-rose-600 hover:!text-rose-700"
                            aria-label="Cancel this follow-up"
                            disabled={cancellingStep === f.id}
                            onClick={() => cancelStep(f)}
                          >
                            {cancellingStep === f.id ? <Loader2 size={14} className="animate-spin" /> : <X size={14} />}
                          </button>
                        </HoverTooltip>
                      </>
                    )}
                  </span>
                </div>
              ))}
            </div>
          );
        })}
      </div>
      <Modal
        open={!!editing}
        onClose={() => !savingWhen && setEditing(null)}
        title="Change follow-up time"
        subtitle={editing ? `Step ${editing.step} · ${editing.channel}` : null}
      >
        {editing && (
          <form onSubmit={saveSchedule} className="space-y-3">
            <DatePicker
              id="followup-edit-date"
              label="Date"
              value={editDate}
              onChange={setEditDate}
              required
            />
            <div>
              <label className="label" htmlFor="followup-edit-time">Time</label>
              <input
                id="followup-edit-time"
                className="input"
                type="time"
                value={editTime}
                onChange={(e) => setEditTime(e.target.value)}
                required
              />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" className="btn-secondary" disabled={savingWhen} onClick={() => setEditing(null)}>Cancel</button>
              <button type="submit" className="btn-primary" disabled={savingWhen || !editDate || !editTime}>
                {savingWhen ? 'Saving…' : 'Save time'}
              </button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
