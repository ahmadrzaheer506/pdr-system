import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ArrowRight, CheckCircle2, Inbox, MessageCircle, Plug, Send, UserMinus, Users,
} from 'lucide-react';
import { api, fmtDateTime, fmtTimeAgo } from '../lib/api';
import { CHANNEL_LABELS } from '../lib/timeline';
import { PageLoading, LoadError, Modal, useToast, Toast } from '../components/ui.jsx';
import ImageLightbox from '../components/ImageLightbox.jsx';

const TABS = [
  { id: 'pending', label: 'Needs review' },
  { id: 'converted', label: 'Converted' },
  { id: 'ignored', label: 'Not a lead' },
];

function initials(name) {
  const parts = String(name || '').trim().split(/\s+/).slice(0, 2);
  const letters = parts.map((p) => p[0]).join('').toUpperCase();
  return letters || 'M';
}

const CHANNEL_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'whatsapp', label: 'WhatsApp' },
  { id: 'email', label: 'Email' },
  { id: 'facebook', label: 'Facebook' },
  { id: 'sms', label: 'SMS' },
];

const CHANNEL_BADGE = {
  whatsapp: 'bg-emerald-50 text-emerald-800 ring-emerald-200',
  email: 'bg-sky-50 text-sky-800 ring-sky-200',
  facebook: 'bg-indigo-50 text-indigo-800 ring-indigo-200',
  sms: 'bg-slate-100 text-slate-700 ring-slate-200',
};

function ChannelBadge({ channel }) {
  const label = CHANNEL_LABELS[channel] || 'Message';
  const tone = CHANNEL_BADGE[channel] || 'bg-slate-100 text-slate-700 ring-slate-200';
  return (
    <span className={`inline-flex shrink-0 items-center rounded-full px-1.5 py-0.5 text-[10px] font-semibold ring-1 ${tone}`}>
      {label}
    </span>
  );
}

const CHANNEL_CONNECT_COPY = {
  whatsapp: {
    title: 'WhatsApp is not connected yet',
    body: 'Connect WhatsApp Business in Settings → Integrations to receive chats here.',
  },
  facebook: {
    title: 'Facebook is not connected yet',
    body: 'Messenger is still simulated. Connect your Facebook Page in Settings → Integrations to receive real messages here.',
  },
  sms: {
    title: 'SMS is not connected yet',
    body: 'Twilio is not live yet. Connect Phone & SMS in Settings → Integrations to receive texts here.',
  },
  email: {
    title: 'Email is not connected yet',
    body: 'Mailgun inbound parse is not live yet. Connect Email in Settings → Integrations to receive enquiries here.',
  },
};

function isChannelConnected(connections, channelId) {
  if (!channelId || channelId === 'all') return true;
  const row = connections?.[channelId];
  if (!row) return !connections || Object.keys(connections).length === 0;
  return !!row.connected;
}

function isImageMeta(meta) {
  if (!meta) return false;
  if (meta.type === 'image' || meta.type === 'sticker') return true;
  return String(meta.mime || '').startsWith('image/');
}

function mediaSrc(meta) {
  if (meta?.stored_name) return `/api/files/${encodeURIComponent(meta.stored_name)}`;
  return null;
}

export default function WhatsAppInbox() {
  const { toast, show } = useToast();
  const [params, setParams] = useSearchParams();
  const selectedId = Number(params.get('thread')) || null;
  const [status, setStatus] = useState('pending');
  const [channel, setChannel] = useState('all');
  const [list, setList] = useState({
    threads: [],
    counts: { pending: 0, converted: 0, ignored: 0 },
    connections: {},
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [reply, setReply] = useState('');
  const [sending, setSending] = useState(false);
  const [busy, setBusy] = useState('');
  const [convertOpen, setConvertOpen] = useState(false);
  const [viewer, setViewer] = useState(null);
  const endRef = useRef(null);

  const loadList = useCallback(async (tab = status) => {
    const data = await api.get(`/messages/threads?status=${tab}&channel=${channel}`);
    setList({
      threads: Array.isArray(data.threads) ? data.threads : [],
      counts: data.counts || { pending: 0, converted: 0, ignored: 0 },
      connections: data.connections && typeof data.connections === 'object' ? data.connections : {},
    });
  }, [status, channel]);

  const loadDetail = useCallback(async (id) => {
    if (!id) {
      setDetail(null);
      return;
    }
    setDetailLoading(true);
    try {
      const data = await api.get(`/messages/threads/${id}`);
      setDetail(data);
      setError('');
    } catch (err) {
      setDetail(null);
      setError(err.message || 'Could not open this chat');
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    loadList(status)
      .catch((err) => { if (!cancelled) setError(err.message || 'Could not load messages'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [status, loadList]);

  useEffect(() => {
    loadDetail(selectedId);
  }, [selectedId, loadDetail]);

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: 'end' });
  }, [detail?.messages?.length]);

  const openThread = (id) => {
    const next = new URLSearchParams(params);
    next.set('thread', String(id));
    setParams(next, { replace: false });
  };

  const refresh = async () => {
    await loadList(status);
    if (selectedId) await loadDetail(selectedId);
  };

  const sendReply = async (e) => {
    e.preventDefault();
    if (!selectedId || !reply.trim()) return;
    setSending(true);
    try {
      await api.post(`/messages/threads/${selectedId}/reply`, { body: reply.trim() });
      setReply('');
      await refresh();
    } catch (err) {
      show(err.message || 'Could not send message', 'error');
    } finally {
      setSending(false);
    }
  };

  const convert = async () => {
    if (!selectedId) return;
    setBusy('convert');
    try {
      const result = await api.post(`/messages/threads/${selectedId}/convert`, {});
      setConvertOpen(false);
      show('Lead created — it is in Lead Inbox');
      if (result.leadId && result.customerId) {
        window.location.assign(`/leads/${result.customerId}?from=messages&lead=${result.leadId}`);
        return;
      }
      setStatus('converted');
      await refresh();
    } catch (err) {
      show(err.message || 'Could not convert to a lead', 'error');
    } finally {
      setBusy('');
    }
  };

  const ignore = async () => {
    if (!selectedId) return;
    setBusy('ignore');
    try {
      await api.post(`/messages/threads/${selectedId}/ignore`, {});
      show('Marked as not a lead');
      setStatus('ignored');
      await loadList('ignored');
      await loadDetail(selectedId);
    } catch (err) {
      show(err.message || 'Could not update this chat', 'error');
    } finally {
      setBusy('');
    }
  };

  const restore = async () => {
    if (!selectedId) return;
    setBusy('restore');
    try {
      await api.post(`/messages/threads/${selectedId}/restore`, {});
      show('Moved back to Needs review');
      setStatus('pending');
      await loadList('pending');
      await loadDetail(selectedId);
    } catch (err) {
      show(err.message || 'Could not restore this chat', 'error');
    } finally {
      setBusy('');
    }
  };

  const thread = detail?.thread;
  const messages = detail?.messages || [];
  const channelConnected = isChannelConnected(list.connections, channel);
  const connectCopy = CHANNEL_CONNECT_COPY[channel];
  const visibleThreads = !channelConnected
    ? []
    : (channel === 'all'
      ? list.threads.filter((item) => isChannelConnected(list.connections, item.channel))
      : list.threads);

  const disconnectedPanel = !channelConnected && connectCopy ? (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-10 text-center">
      <Plug className="text-slate-300" size={36} />
      <p className="text-sm font-semibold text-slate-800">{connectCopy.title}</p>
      <p className="max-w-sm text-xs leading-relaxed text-slate-500">{connectCopy.body}</p>
      <Link
        to="/settings?tab=integrations"
        className="mt-1 inline-flex items-center gap-1.5 rounded-lg bg-navy-900 px-3.5 py-2 text-xs font-semibold text-white shadow-sm hover:bg-slate-800"
      >
        Open Integrations
      </Link>
    </div>
  ) : null;

  if (loading && !list.threads.length && !Object.keys(list.connections).length) return <PageLoading />;
  if (error && !list.threads.length && !selectedId) return <LoadError message={error} />;

  return (
    <div className="flex h-[calc(100dvh-7rem)] min-h-0 flex-col gap-4">
      <div className="shrink-0">
        <h1 className="text-2xl font-bold text-slate-900">Messages</h1>
        <p className="mt-1 max-w-3xl text-sm text-slate-500">
          WhatsApp, Facebook, SMS and email land here first. Convert a roofing enquiry to a lead. Staff and supplier chats stay off Lead Inbox.
        </p>
      </div>

      <div className="flex min-h-0 flex-1 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <aside className="flex max-h-[45vh] min-h-0 w-full max-w-full flex-col border-b border-slate-100 sm:max-h-none sm:w-[22rem] sm:border-b-0 sm:border-r">
          <div className="flex flex-wrap gap-1 border-b border-slate-100 p-2">
            {CHANNEL_FILTERS.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setChannel(item.id);
                  setList((prev) => ({ ...prev, threads: [] }));
                  if (params.get('thread')) {
                    const next = new URLSearchParams(params);
                    next.delete('thread');
                    setParams(next, { replace: true });
                  }
                }}
                aria-pressed={channel === item.id}
                className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                  channel === item.id ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
          {channelConnected && (
            <div className="flex gap-1 border-b border-slate-100 p-2">
              {TABS.map((tab) => {
                const count = list.counts[tab.id] || 0;
                const active = status === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setStatus(tab.id)}
                    aria-pressed={active}
                    className={`flex-1 rounded-lg px-2 py-2 text-[12px] font-semibold transition ${
                      active ? 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200' : 'text-slate-500 hover:bg-slate-50'
                    }`}
                  >
                    {tab.label}
                    <span className={`ml-1 tabular-nums ${active ? 'text-emerald-700' : 'text-slate-400'}`}>{count}</span>
                  </button>
                );
              })}
            </div>
          )}
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            {visibleThreads.length === 0 && channelConnected && (
              <p className="px-4 py-10 text-center text-sm text-slate-400">No chats in this list.</p>
            )}
            {visibleThreads.length === 0 && !channelConnected && connectCopy && (
              <div className="px-4 py-8 text-center">
                <p className="text-sm font-medium text-slate-700">{connectCopy.title}</p>
                <p className="mt-1 text-xs text-slate-500">{connectCopy.body}</p>
                <Link
                  to="/settings?tab=integrations"
                  className="mt-3 inline-flex items-center justify-center rounded-lg bg-navy-900 px-3 py-2 text-xs font-semibold text-white"
                >
                  Open Integrations
                </Link>
              </div>
            )}
            {visibleThreads.map((item) => {
              const active = item.id === selectedId;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => openThread(item.id)}
                  className={`flex w-full items-start gap-3 border-b border-slate-50 px-4 py-3 text-left transition ${
                    active ? 'bg-emerald-50/80' : 'hover:bg-slate-50'
                  }`}
                >
                  <span className={`mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                    active ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-600'
                  }`}>
                    {initials(item.name)}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate text-sm font-semibold text-slate-800">{item.name}</span>
                        <ChannelBadge channel={item.channel} />
                      </span>
                      <span className="shrink-0 text-[11px] text-slate-400">{item.last_message_at ? fmtTimeAgo(item.last_message_at) : ''}</span>
                    </span>
                    <span className="mt-0.5 block truncate text-xs text-slate-500">
                      {item.last_preview || item.phone}
                    </span>
                    {item.unread_count > 0 && (
                      <span className="mt-1 inline-flex rounded-full bg-emerald-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
                        {item.unread_count} new
                      </span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        </aside>

        <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-slate-50/60">
          {!selectedId && disconnectedPanel}
          {!selectedId && channelConnected && (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
              <MessageCircle className="text-slate-300" size={36} />
              <p className="text-sm font-medium text-slate-600">Select a chat</p>
              <p className="max-w-sm text-xs text-slate-400">Messages wait here until you convert an enquiry to a lead.</p>
            </div>
          )}
          {selectedId && detailLoading && !detail && <PageLoading />}
          {selectedId && thread && (
            <>
              <header className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 bg-white px-4 py-3">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">{thread.name}</h2>
                  <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                    <ChannelBadge channel={thread.channel} />
                    {thread.phone ? <span>{thread.phone}</span> : null}
                  </p>
                  {thread.matched_customer_name && (
                    <p className="mt-1 text-xs text-emerald-700">
                      Already on customer {thread.matched_customer_name}
                      {thread.customer_id ? (
                        <> · <Link className="underline" to={`/customers/${thread.customer_id}`}>Open record</Link></>
                      ) : null}
                    </p>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {thread.status === 'pending' && (
                    <>
                      <button
                        type="button"
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white shadow-sm hover:bg-emerald-700"
                        onClick={() => setConvertOpen(true)}
                      >
                        <Inbox size={14} /> Convert to lead
                      </button>
                      <button
                        type="button"
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
                        onClick={ignore}
                        disabled={busy === 'ignore'}
                        aria-label="Mark as not a lead"
                      >
                        <UserMinus size={14} /> Not a lead
                      </button>
                    </>
                  )}
                  {thread.status === 'converted' && thread.customer_id && (
                    <Link
                      className="inline-flex items-center gap-1.5 rounded-lg bg-navy-900 px-3 py-2 text-xs font-semibold text-white"
                      to={`/leads/${thread.customer_id}?from=messages${thread.lead_id ? `&lead=${thread.lead_id}` : ''}`}
                    >
                      Open lead <ArrowRight size={14} />
                    </Link>
                  )}
                  {thread.status === 'ignored' && (
                    <button
                      type="button"
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
                      onClick={restore}
                      disabled={busy === 'restore'}
                    >
                      <Users size={14} /> Move to review
                    </button>
                  )}
                </div>
              </header>

              <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4">
                {messages.map((msg) => {
                  const out = msg.direction === 'out';
                  const src = mediaSrc(msg.meta);
                  const photo = src && isImageMeta(msg.meta);
                  return (
                    <div key={msg.id} className={`flex ${out ? 'justify-end' : 'justify-start'}`}>
                      <div className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-sm shadow-sm ${
                        out ? 'bg-navy-900 text-white' : 'bg-white text-slate-800 ring-1 ring-slate-100'
                      }`}>
                        {photo && (
                          <button
                            type="button"
                            className="mb-1.5 block overflow-hidden rounded-xl"
                            onClick={() => setViewer(src)}
                            aria-label="Open photo"
                          >
                            <img src={src} alt="" className="max-h-52 w-auto max-w-full object-contain" />
                          </button>
                        )}
                        {msg.body && !(photo && /^(Photo|Sticker)$/i.test(msg.body)) && (
                          <p className="whitespace-pre-wrap break-words">{msg.body}</p>
                        )}
                        <p className={`mt-1 text-[10px] ${out ? 'text-white/60' : 'text-slate-400'}`}>
                          {fmtDateTime(msg.created_at)}
                        </p>
                      </div>
                    </div>
                  );
                })}
                <div ref={endRef} />
              </div>

              {thread.status !== 'converted' && (
                <form onSubmit={sendReply} className="flex gap-2 border-t border-slate-200 bg-white p-3">
                  <label className="sr-only" htmlFor="wa-reply">Reply</label>
                  <input
                    id="wa-reply"
                    className="min-w-0 flex-1 rounded-xl border border-slate-200 px-3 py-2.5 text-sm"
                    value={reply}
                    onChange={(e) => setReply(e.target.value)}
                    placeholder="Reply…"
                  />
                  <button
                    type="submit"
                    disabled={sending || !reply.trim()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
                  >
                    <Send size={15} /> Send
                  </button>
                </form>
              )}
            </>
          )}
        </section>
      </div>

      <Modal
        open={convertOpen}
        onClose={() => setConvertOpen(false)}
        title="Convert this chat to a lead?"
      >
        <p className="text-sm text-slate-600">
          Use this for a roofing enquiry. The chat becomes a Lead Inbox item. Do not convert staff, suppliers, or personal chats.
        </p>
        {thread?.matched_customer_name && (
          <p className="mt-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
            This contact already belongs to {thread.matched_customer_name}. Convert will open a new lead on their customer record.
          </p>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={() => setConvertOpen(false)}>Cancel</button>
          <button
            type="button"
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white"
            onClick={convert}
            disabled={busy === 'convert'}
          >
            <CheckCircle2 size={16} /> Convert to lead
          </button>
        </div>
      </Modal>

      <ImageLightbox open={!!viewer} src={viewer || ''} alt="Photo" onClose={() => setViewer(null)} />
      <Toast toast={toast} />
    </div>
  );
}
