import React, { useCallback, useEffect, useState } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Mail, Phone, MapPin, Plus, Trash2, User } from 'lucide-react';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth.jsx';
import { ROLES } from '../lib/roles.js';
import { Avatar, PageLoading, LoadError, ConfirmModal, Modal, useToast, Toast } from '../components/ui.jsx';
import CustomerContacts from '../components/CustomerContacts.jsx';
import CustomerEditForm from '../components/CustomerEditForm.jsx';
import WhatsAppConsent from '../components/WhatsAppConsent.jsx';
import LeadCard from '../components/LeadCard.jsx';
import ContactPickers from '../components/ContactPickers.jsx';
import SelectMenu from '../components/SelectMenu.jsx';
import { formatSite, primaryContactIds, primaryOf } from '../lib/contacts.js';
import { leadPath } from '../lib/customerRoutes.js';

const LEAD_SOURCES = [
  { value: 'manual', label: 'Logged manually' },
  { value: 'phone', label: 'Phone' },
  { value: 'email', label: 'Email' },
  { value: 'sms', label: 'SMS' },
  { value: 'whatsapp', label: 'WhatsApp' },
  { value: 'facebook', label: 'Facebook' },
];

function contactId(value) {
  if (value === '' || value == null) return null;
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function CreateLeadModal({ open, customer, onClose, onSaved, onError, onContactsChanged }) {
  const [source, setSource] = useState('manual');
  const [message, setMessage] = useState('');
  const [picks, setPicks] = useState({ site_id: '', phone_id: '', email_id: '' });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setSource('manual');
    setMessage('');
    setPicks(primaryContactIds(customer));
    setSaving(false);
    setError('');
    // Reset only when the dialog opens so a contact reload does not wipe the form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const submit = async (e) => {
    e.preventDefault();
    if (!customer?.id || saving) return;
    setSaving(true);
    setError('');
    try {
      const result = await api.post('/leads', {
        source,
        customer_id: Number(customer.id),
        site_id: contactId(picks.site_id),
        phone_id: contactId(picks.phone_id),
        email_id: contactId(picks.email_id),
        message,
      });
      onSaved(result);
    } catch (err) {
      const text = err.message || 'Could not create this lead';
      setError(text);
      onError(text);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Create lead"
      subtitle={`A new opportunity on ${customer?.name || 'this customer'}. Other leads stay as they are.`}
    >
      <form onSubmit={submit} className="space-y-3" noValidate>
        {error ? <p className="text-sm text-rose-600" role="alert">{error}</p> : null}
        <div>
          <label className="label" htmlFor="create-lead-source">Came in via</label>
          <SelectMenu
            id="create-lead-source"
            label="Came in via"
            value={source}
            onChange={setSource}
            options={LEAD_SOURCES}
          />
        </div>
        <ContactPickers
          customer={customer}
          value={picks}
          onChange={setPicks}
          idPrefix="create-lead"
          emptyLabel="Select…"
          onError={onError}
          onCustomerChanged={onContactsChanged}
        />
        <div>
          <label className="label" htmlFor="create-lead-message">What do they need?</label>
          <textarea
            id="create-lead-message"
            className="input"
            rows={3}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="e.g. Re-roof at a different property"
          />
        </div>
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={saving}>
            {saving ? 'Saving…' : 'Create lead'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function MetaChip({ icon: Icon, children, href }) {
  const className = 'inline-flex max-w-full items-center gap-1.5 rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-600';
  const inner = (
    <>
      <Icon size={12} className="shrink-0 text-slate-400" />
      <span className="truncate">{children}</span>
    </>
  );
  if (href) {
    return <a href={href} className={`${className} hover:bg-slate-200`}>{inner}</a>;
  }
  return <span className={className}>{inner}</span>;
}

export default function CustomerRecord() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [data, setData] = useState(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteWarning, setDeleteWarning] = useState('');
  const { toast, show } = useToast();
  const { user } = useAuth();
  const canDeleteLead = user?.role === ROLES.ADMIN;
  const [leadToDelete, setLeadToDelete] = useState(null);
  const [leadDeleteWarning, setLeadDeleteWarning] = useState('');
  const [leadDeleteBusy, setLeadDeleteBusy] = useState(false);
  const [createLeadOpen, setCreateLeadOpen] = useState(false);

  const load = useCallback(() => api.get(`/customers/${id}`).then(setData).catch((err) => {
    show(err.message, 'error');
    setData((current) => (current && current.customer ? current : { error: err.message || 'Could not load this customer' }));
  }), [id, show]);

  useEffect(() => { load(); }, [load]);

  if (params.get('from') === 'inbox') {
    return <Navigate to={leadPath(id, 'inbox')} replace />;
  }

  if (!data) return <PageLoading />;
  if (!data.customer) return <LoadError message={data.error || 'Customer not found'} />;

  const { customer } = data;
  const leads = data.leads || [];
  const commercial = customer.customer_type === 'commercial';
  const site = primaryOf(customer.sites);
  const phone = primaryOf(customer.phones);
  const email = primaryOf(customer.emails);

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3">
        <Link to="/customers" className="inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-800">
          <ArrowLeft size={15} /> Back to customers
        </Link>
        <button
          type="button"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-rose-600 hover:text-rose-700"
          onClick={async () => {
            try {
              const preview = await api.get(`/customers/${id}/delete-preview`);
              setDeleteWarning(preview.warning || 'Are you sure you want to delete this customer?');
              setDeleteOpen(true);
            } catch (err) {
              show(err.message, 'error');
            }
          }}
        >
          <Trash2 size={15} /> Delete
        </button>
      </div>

      <div className="card !rounded-2xl p-5 sm:p-6">
        <div className="flex items-start gap-4">
          <Avatar name={customer.name} size={14} />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-xl font-bold tracking-tight text-slate-900">{customer.name}</h1>
              <span className={`badge ${commercial ? 'bg-indigo-100 text-indigo-700' : 'bg-slate-100 text-slate-700'}`}>
                {commercial ? 'Commercial' : 'Domestic'}
              </span>
            </div>
            {commercial && customer.company_name && (
              <p className="mt-1 text-sm text-slate-600">{customer.company_name}</p>
            )}
            <p className="text-sm text-slate-500 mt-1">Customer record - details, contacts, and every lead for this person.</p>
            <div className="mt-3 flex flex-wrap gap-1.5">
              <MetaChip icon={User}>{customer.owner_name || 'Unassigned'}</MetaChip>
              {phone && (
                <MetaChip icon={Phone} href={`tel:${phone.value}`}>{phone.value}</MetaChip>
              )}
              {email && (
                <MetaChip icon={Mail} href={`mailto:${email.value}`}>{email.value}</MetaChip>
              )}
              {site && (
                <MetaChip icon={MapPin}>{formatSite(site)}</MetaChip>
              )}
            </div>
          </div>
          <button
            type="button"
            className="btn-primary shrink-0"
            onClick={() => setCreateLeadOpen(true)}
          >
            <Plus size={15} /> Another lead
          </button>
        </div>
      </div>

      <div className="card !rounded-2xl p-5 sm:p-6">
        <div className="mb-4">
          <h2 className="font-semibold text-slate-900">Customer details</h2>
          <p className="text-xs text-slate-400 mt-0.5">Who they are, who owns the relationship, and anything the office should know.</p>
        </div>
        <CustomerEditForm
          customer={customer}
          idPrefix="record-customer"
          submitLabel="Update"
          onSaved={() => { load(); show('Customer updated'); }}
          onError={(msg) => show(msg, 'error')}
        />
      </div>

      <CustomerContacts
        customer={customer}
        onChanged={() => { load(); show('Contacts updated'); }}
        onError={(msg) => show(msg, 'error')}
      />

      <WhatsAppConsent
        customerId={customer.id}
        phones={customer.phones}
        consent={data.whatsapp_consent}
        onChanged={() => { load(); show('WhatsApp permission updated'); }}
        onError={(msg) => show(msg, 'error')}
      />

      <div className="card !rounded-2xl p-5 sm:p-6">
        <div className="flex items-center justify-between gap-2 mb-4">
          <div>
            <h2 className="font-semibold text-slate-900">Leads</h2>
            <p className="text-xs text-slate-400 mt-0.5">Each property or job is its own lead on this customer.</p>
          </div>
          <span className="text-xs font-medium text-slate-400">{leads.length === 1 ? '1 lead' : `${leads.length} leads`}</span>
        </div>
        {leads.length === 0 ? (
          <p className="text-sm text-slate-400">No leads yet. Create one for this customer, or new inbox enquiries will appear here.</p>
        ) : (
          <div className="space-y-3">
            {leads.map((lead) => (
              <LeadCard
                key={lead.id}
                lead={{ ...lead, customer_id: customer.id, customer_name: customer.name }}
                from="customer"
                onDelete={canDeleteLead ? (async (row) => {
                  try {
                    const preview = await api.get(`/leads/${row.id}/delete-preview`);
                    if (preview.blocked) {
                      show(preview.warning, 'error');
                      return;
                    }
                    setLeadDeleteWarning(preview.warning || 'Delete this lead? Other leads on this customer stay.');
                    setLeadToDelete(row);
                  } catch (err) {
                    show(err.message, 'error');
                  }
                }) : undefined}
              />
            ))}
          </div>
        )}
      </div>

      <CreateLeadModal
        open={createLeadOpen}
        customer={customer}
        onClose={() => setCreateLeadOpen(false)}
        onContactsChanged={load}
        onSaved={() => {
          setCreateLeadOpen(false);
          show('Lead created');
          load();
        }}
        onError={(msg) => show(msg, 'error')}
      />

      <ConfirmModal
        open={!!leadToDelete}
        title="Delete lead"
        message={leadDeleteWarning}
        confirmLabel="Delete this lead"
        danger
        busy={leadDeleteBusy}
        busyLabel="Deleting…"
        onCancel={() => { if (!leadDeleteBusy) setLeadToDelete(null); }}
        onConfirm={async () => {
          if (!leadToDelete) return;
          setLeadDeleteBusy(true);
          try {
            await api.del(`/leads/${leadToDelete.id}`);
            setLeadToDelete(null);
            show('Lead deleted');
            load();
          } catch (err) {
            show(err.message, 'error');
          } finally {
            setLeadDeleteBusy(false);
          }
        }}
      />

      <ConfirmModal
        open={deleteOpen}
        title="Delete customer"
        message={deleteWarning}
        confirmLabel="Delete customer"
        danger
        busy={deleteBusy}
        busyLabel="Deleting…"
        onCancel={() => { if (!deleteBusy) setDeleteOpen(false); }}
        onConfirm={async () => {
          setDeleteBusy(true);
          try {
            await api.del(`/customers/${id}`);
            setDeleteOpen(false);
            navigate('/customers');
          } catch (err) {
            show(err.message, 'error');
            setDeleteBusy(false);
          }
        }}
      />
      <Toast {...toast} />
    </div>
  );
}
