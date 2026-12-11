import React, { useEffect, useState } from 'react';
import { Camera, Lock, Mail, Shield, Trash2, Calendar } from 'lucide-react';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth.jsx';
import { ROLES } from '../lib/roles';
import { Avatar, PageLoading, useToast, Toast, ConfirmModal, avatarUrl, DEFAULT_USER_AVATAR } from '../components/ui.jsx';
import ChangePasswordForm from '../components/ChangePasswordForm.jsx';
import NotificationPrefsForm from '../components/NotificationPrefsForm.jsx';
import PhotoUploadButton from '../components/PhotoUploadButton.jsx';

function roleLabel(role) {
  if (role === ROLES.ADMIN) return 'Owner / Admin';
  if (role === ROLES.OFFICE) return 'Office';
  return 'Field operative';
}

function GoogleCalendarCard({ show }) {
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);

  const load = () => {
    api.get('/integrations/google/status')
      .then(setStatus)
      .catch((err) => show(err.message || 'Could not load Google Calendar status', 'error'));
  };

  useEffect(() => { load(); }, []);

  const connect = async () => {
    setBusy(true);
    try {
      const { url } = await api.get('/integrations/google/connect');
      window.open(url, '_blank');
      show('Finish connecting in the Google window, then refresh this page.');
    } catch (err) {
      show(err.message || 'Could not start Google Calendar connect', 'error');
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    setBusy(true);
    try {
      await api.post('/integrations/google/disconnect');
      show('Google Calendar disconnected');
      setConfirmDisconnect(false);
      load();
    } catch (err) {
      show(err.message || 'Could not disconnect', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h2 className="font-semibold text-slate-900 flex items-center gap-2">
            <Calendar size={16} className="text-slate-400" />
            Google Calendar
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            When connected, site visits, jobs, holidays and tasks you can see in the CRM are pushed to your calendar. Create and edit in the CRM updates Google; nothing is sent until you connect.
          </p>
          {status && (
            <p className="text-sm text-slate-600 mt-2">{status.detail}</p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {status && !status.connected && (
            <button type="button" className="btn-primary text-sm" disabled={busy || !status.configured} onClick={connect}>
              {busy ? 'Opening…' : 'Connect'}
            </button>
          )}
          {status?.connected && (
            <button type="button" className="btn-secondary text-sm" disabled={busy} onClick={() => setConfirmDisconnect(true)}>
              Disconnect
            </button>
          )}
        </div>
      </div>
      <ConfirmModal
        open={confirmDisconnect}
        title="Disconnect Google Calendar?"
        message="Site visits, jobs, holidays and tasks will stop syncing to Google Calendar. Nothing already on the calendar is deleted, and you can reconnect any time from here."
        confirmLabel="Yes, disconnect"
        busyLabel="Disconnecting…"
        danger
        busy={busy}
        onConfirm={disconnect}
        onCancel={() => setConfirmDisconnect(false)}
      />
    </section>
  );
}

function AssistantCard({ show, refresh }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const disconnect = async () => {
    setBusy(true);
    try {
      await api.post('/auth/disconnect-assistant');
      show('ChatGPT disconnected. Sign in again to use the CRM.');
      setOpen(false);
      await refresh();
    } catch (err) {
      show(err.message || 'Could not disconnect ChatGPT', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
      <h2 className="font-semibold text-slate-900">ChatGPT</h2>
      <p className="text-xs text-slate-400 mt-1">
        Disconnects this CRM login from ChatGPT. You will need to sign in to the CRM again, and sign in again inside ChatGPT before it can read the CRM.
      </p>
      <button type="button" className="btn-secondary text-sm mt-4" disabled={busy} onClick={() => setOpen(true)}>
        Disconnect ChatGPT
      </button>
      <ConfirmModal
        open={open}
        title="Disconnect ChatGPT?"
        message="This signs you out of the CRM as well. ChatGPT will stop being able to read the CRM until you sign in there again."
        confirmLabel="Yes, disconnect"
        busyLabel="Disconnecting…"
        danger
        busy={busy}
        onConfirm={disconnect}
        onCancel={() => setOpen(false)}
      />
    </section>
  );
}

/**
 * Signed-in profile: name, photo, locked email, and password change.
 * Staff also manage notification preferences here (office has Settings).
 */
export default function Profile() {
  const { user, refresh } = useAuth();
  const { toast, show } = useToast();
  const [name, setName] = useState(user?.name || '');
  const [saving, setSaving] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);

  useEffect(() => {
    setName(user?.name || '');
  }, [user?.name]);

  if (!user) return <PageLoading />;

  const dirty = name.trim() !== (user.name || '').trim();

  const saveName = async (e) => {
    e.preventDefault();
    const next = name.trim();
    if (!next) {
      show('Name is required', 'error');
      return;
    }
    setSaving(true);
    try {
      await api.put('/auth/profile', { name: next });
      await refresh();
      show('Profile updated');
    } catch (err) {
      show(err.message || 'Could not update profile', 'error');
    } finally {
      setSaving(false);
    }
  };

  const uploadPhoto = async (file) => {
    if (!file) return;
    const fd = new FormData();
    fd.append('file', file);
    setPhotoBusy(true);
    try {
      await api.upload('/auth/avatar', fd);
      await refresh();
      show('Photo updated');
    } catch (err) {
      show(err.message || 'Could not update photo', 'error');
    } finally {
      setPhotoBusy(false);
    }
  };

  const removePhoto = async () => {
    setPhotoBusy(true);
    try {
      await api.del('/auth/avatar');
      await refresh();
      show('Photo removed');
    } catch (err) {
      show(err.message || 'Could not remove photo', 'error');
    } finally {
      setPhotoBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-6 pb-10">
      <div>
        <h1 className="text-[1.65rem] font-semibold tracking-tight text-slate-900">Profile</h1>
        <p className="text-sm text-slate-500 mt-1">Your name, photo, sign-in email, password, ChatGPT connection, and Google Calendar.</p>
      </div>

      <section className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
        <div className="flex flex-col sm:flex-row sm:items-center gap-5">
          <PhotoUploadButton
            accept="image/png,image/jpeg"
            disabled={photoBusy}
            ariaLabel="profile photo"
            onFile={uploadPhoto}
            wrapperClassName="contents"
          >
            {({ openSheet, disabled }) => (
              <>
                <div className="relative w-fit">
                  <Avatar name={name || user.name} color={user.color} src={avatarUrl(user) || DEFAULT_USER_AVATAR} size={20} />
                  <button
                    type="button"
                    onClick={openSheet}
                    disabled={disabled}
                    className="absolute -bottom-0.5 -right-0.5 z-10 flex h-8 w-8 items-center justify-center rounded-full border-2 border-white bg-navy-900 text-white shadow-sm hover:bg-slate-800 disabled:opacity-50"
                    aria-label="Change profile photo"
                    title="Change photo"
                  >
                    <Camera size={14} />
                  </button>
                </div>
                <div className="min-w-0">
                  <div className="text-lg font-semibold text-slate-900 truncate">{user.name}</div>
                  <div className="text-sm text-slate-500 truncate">{user.email}</div>
                  <div className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-slate-600">
                    <Shield size={12} />
                    {roleLabel(user.role)}
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      className="btn-secondary text-xs"
                      disabled={disabled}
                      onClick={openSheet}
                    >
                      {photoBusy ? 'Updating…' : user.avatar_file ? 'Change photo' : 'Upload photo'}
                    </button>
                    {user.avatar_file && (
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 text-xs font-medium text-rose-600 hover:text-rose-700 disabled:opacity-50"
                        disabled={photoBusy}
                        onClick={removePhoto}
                      >
                        <Trash2 size={12} />
                        Remove
                      </button>
                    )}
                  </div>
                  <p className="text-xs text-slate-400 mt-2">PNG or JPEG, up to 2MB.</p>
                </div>
              </>
            )}
          </PhotoUploadButton>
        </div>
      </section>

      <form
        onSubmit={saveName}
        className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-[0_1px_2px_rgba(15,23,42,0.04)] space-y-5"
      >
        <div>
          <h2 className="font-semibold text-slate-900">Personal details</h2>
          <p className="text-xs text-slate-400 mt-0.5">Shown across jobs, quotes, and the team.</p>
        </div>
        <div>
          <label className="label" htmlFor="profile-name">Full name</label>
          <input
            id="profile-name"
            className="input max-w-lg"
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoComplete="name"
            required
            maxLength={120}
          />
        </div>
        <div>
          <label className="label" htmlFor="profile-email">Email</label>
          <div className="relative max-w-lg">
            <Mail size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              id="profile-email"
              className="input pl-9 bg-slate-50 text-slate-500 cursor-not-allowed"
              value={user.email || ''}
              disabled
              readOnly
              autoComplete="email"
            />
            <Lock size={14} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-slate-400" />
          </div>
          <p className="text-xs text-slate-400 mt-1.5">Email can only be changed by an owner in Settings.</p>
        </div>
        <button className="btn-primary" disabled={saving || !dirty}>
          {saving ? 'Saving…' : 'Save name'}
        </button>
      </form>

      <section className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
        <ChangePasswordForm bare />
      </section>

      {user.role === ROLES.STAFF && <NotificationPrefsForm compact />}

      {user.role !== ROLES.STAFF && <AssistantCard show={show} refresh={refresh} />}

      <GoogleCalendarCard show={show} />

      <Toast {...toast} />
    </div>
  );
}
