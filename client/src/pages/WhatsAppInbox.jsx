import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft, ArrowRight, CheckCircle2, Inbox, MessageCircle, Plug, Send, Trash2, UserMinus, Users,
} from 'lucide-react';
import { api, fmtDateTime, fmtTimeAgo } from '../lib/api';
import { CHANNEL_LABELS } from '../lib/timeline';
import { PageLoading, LoadError, Modal, useToast, Toast } from '../components/ui.jsx';
import MessageMedia, { shouldHideMediaCaption } from '../components/MessageMedia.jsx';
import MessageReactionBadge from '../components/MessageReactionBadge.jsx';
import { foldEditPlaceholders, isEditedMessage, reactionEmojis, friendlyWhatsAppBody } from '../lib/whatsappMessage.js';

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

/**
 * WhatsApp rules the office should know before typing a reply. Advice only:
 * the reply box stays usable, and WhatsApp still has the final say.
 *  - Opted out: the customer replied STOP, so only answer what they ask.
 *  - 24-hour window: WhatsApp delivers a typed reply only within 24 hours of
 *    the customer's last message.
 */
function ReplyNotice({ thread }) {
  if (!thread || thread.channel !== 'whatsapp') return null;
  const windowInfo = thread.service_window;
  const windowClosed = !!windowInfo && windowInfo.open === false;
  if (!thread.whatsapp_opted_out && !windowClosed) return null;
  return (
    <div role="status" className="shrink-0 space-y-1 border-t border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-900 sm:px-4">
      {thread.whatsapp_opted_out && (
        <p>
          <span className="font-semibold">This customer asked to stop WhatsApp messages.</span>{' '}
          Quotes, invoices and follow-ups will not be sent to this number by WhatsApp. Only reply here to answer something they have asked.
        </p>
      )}
      {windowClosed && (
        <p>
          <span className="font-semibold">
            {windowInfo.last_inbound_at
              ? `Their last WhatsApp message was ${fmtTimeAgo(windowInfo.last_inbound_at)}.`
              : 'This customer has not messaged on WhatsApp yet.'}
          </span>{' '}
          WhatsApp only delivers a typed reply within 24 hours of the customer&apos;s last message, so this one may be refused.
        </p>
      )}
    </div>
  );
}

/** Next chat in the current list after marking one Not a lead. */
function nextThreadId(threads, currentId) {
  const ids = (threads || [])
    .map((item) => Number(item.id))
    .filter((id) => Number.isInteger(id) && id > 0);
  const idx = ids.indexOf(Number(currentId));
  if (idx === -1) return ids[0] || null;
  return ids[idx + 1] || ids[idx - 1] || null;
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
  const [purgeOpen, setPurgeOpen] = useState(false);
  const endRef = useRef(null);
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;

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
      const openedId = Number(data.thread?.id) || id;
      const nextUnread = Number(data.thread?.unread_count) || 0;
      setList((prev) => ({
        ...prev,
        threads: prev.threads.map((item) => (
          Number(item.id) === openedId && item.unread_count !== nextUnread
            ? { ...item, unread_count: nextUnread }
            : item
        )),
      }));
      if (selectedIdRef.current !== id) return;
      setDetail(data);
      setError('');
    } catch (err) {
      if (selectedIdRef.current !== id) return;
      setDetail(null);
      setError(err.message || 'Could not open this chat');
    } finally {
      if (selectedIdRef.current === id) setDetailLoading(false);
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

  const closeThread = () => {
    const next = new URLSearchParams(params);
    next.delete('thread');
    setParams(next, { replace: true });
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
      const currentId = selectedId;
      const followId = nextThreadId(list.threads, currentId);
      await api.post(`/messages/threads/${currentId}/ignore`, {});
      show('Marked as not a lead');
      setStatus('pending');
      await loadList('pending');
      if (followId && followId !== currentId) {
        const next = new URLSearchParams(params);
        next.set('thread', String(followId));
        setParams(next, { replace: true });
      } else {
        closeThread();
      }
    } catch (err) {
      show(err.message || 'Could not update this chat', 'error');
    } finally {
      setBusy('');
    }
  };

  const purgeNotLeads = async () => {
    setBusy('purge');
    try {
      const result = await api.post('/messages/threads/purge-not-leads', { channel: 'whatsapp' });
      setPurgeOpen(false);
      const n = Number(result.deleted) || 0;
      show(n ? `Deleted ${n} WhatsApp chat${n === 1 ? '' : 's'} that were not leads` : 'No WhatsApp chats marked not a lead');
      if (selectedId) closeThread();
      await loadList(status);
    } catch (err) {
      show(err.message || 'Could not delete those chats', 'error');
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

  const showListPane = !selectedId;
  const showChatPane = !!selectedId;

  return (
    <div className="flex h-[calc(100svh-5.75rem)] min-h-0 flex-col gap-3 sm:h-[calc(100dvh-7rem)] sm:gap-4">
      <div className={`shrink-0 ${showChatPane ? 'hidden sm:block' : ''}`}>
        <h1 className="text-xl font-bold text-slate-900 sm:text-2xl">Messages</h1>
        <p className="mt-1 hidden max-w-3xl text-sm text-slate-500 sm:block">
          WhatsApp, Facebook, SMS and email land here first. Convert a roofing enquiry to a lead. Staff and supplier chats stay off Lead Inbox.
        </p>
      </div>

      <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <aside
          className={`${showListPane ? 'flex' : 'hidden'} min-h-0 min-w-0 w-full flex-col sm:flex sm:w-[22rem] sm:shrink-0 sm:border-r sm:border-slate-100`}
        >
          <div className="flex shrink-0 gap-1 overflow-x-auto border-b border-slate-100 p-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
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
                className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                  channel === item.id ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
          {channelConnected && (
            <div className="flex shrink-0 gap-1 overflow-x-auto border-b border-slate-100 p-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {TABS.map((tab) => {
                const count = list.counts[tab.id] || 0;
                const active = status === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      if (tab.id === status) return;
                      setStatus(tab.id);
                      setList((prev) => ({ ...prev, threads: [] }));
                      if (params.get('thread')) {
                        const next = new URLSearchParams(params);
                        next.delete('thread');
                        setParams(next, { replace: true });
                      }
                    }}
                    aria-pressed={active}
                    className={`min-w-0 flex-1 whitespace-nowrap rounded-lg px-2 py-2 text-[11px] font-semibold transition sm:text-[12px] ${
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
          {channelConnected && status === 'ignored' && (list.counts.ignored || 0) > 0 && (
            <div className="flex shrink-0 justify-end border-b border-slate-100 px-2 py-1.5">
              <button
                type="button"
                onClick={() => setPurgeOpen(true)}
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold text-slate-500 hover:bg-rose-50 hover:text-rose-700"
              >
                <Trash2 size={12} />
                Delete chats that are not leads
              </button>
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
                      {friendlyWhatsAppBody(item.last_preview) || item.phone}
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

        <section className={`${showChatPane ? 'flex' : 'hidden'} min-h-0 min-w-0 flex-1 flex-col bg-slate-50/60 sm:flex`}>
          {!selectedId && disconnectedPanel}
          {!selectedId && channelConnected && (
            <div className="hidden flex-1 flex-col items-center justify-center gap-2 px-6 text-center sm:flex">
              <MessageCircle className="text-slate-300" size={36} />
              <p className="text-sm font-medium text-slate-600">Select a chat</p>
              <p className="max-w-sm text-xs text-slate-400">Messages wait here until you convert an enquiry to a lead.</p>
            </div>
          )}
          {selectedId && detailLoading && !detail && <PageLoading />}
          {selectedId && thread && (
            <>
              <header className="flex shrink-0 flex-col gap-3 border-b border-slate-200 bg-white px-3 py-3 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between sm:px-4">
                <div className="flex min-w-0 items-start gap-2">
                  <button
                    type="button"
                    onClick={closeThread}
                    className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 sm:hidden"
                    aria-label="Back to chats"
                  >
                    <ArrowLeft size={18} />
                  </button>
                  <div className="min-w-0">
                  <h2 className="truncate text-base font-semibold text-slate-900">{thread.name}</h2>
                  <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                    <ChannelBadge channel={thread.channel} />
                    {thread.phone ? <span className="break-all">{thread.phone}</span> : null}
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
                </div>
                <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                  {thread.status === 'pending' && (
                    <>
                      <button
                        type="button"
                        className="inline-flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white shadow-sm hover:bg-emerald-700 sm:min-h-0 sm:flex-none"
                        onClick={() => setConvertOpen(true)}
                      >
                        <Inbox size={14} /> Convert to lead
                      </button>
                      <button
                        type="button"
                        className="inline-flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50 sm:min-h-0 sm:flex-none"
                        onClick={ignore}
                        disabled={busy === 'ignore'}
                        aria-label="Mark as not a lead"
                      >
                        <UserMinus size={14} /> Mark as not a lead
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

              <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-3 py-4 sm:px-4">
                {foldEditPlaceholders(messages).map((msg) => {
                  const out = msg.direction === 'out';
                  const edited = isEditedMessage(msg.meta);
                  const reacted = reactionEmojis(msg.meta).length > 0;
                  const body = friendlyWhatsAppBody(msg.body, msg.meta);
                  return (
                    <div key={msg.id} className={`flex ${out ? 'justify-end' : 'justify-start'} ${reacted ? 'mb-2' : ''}`}>
                      <div className={`relative max-w-[min(100%,20rem)] rounded-2xl px-3 py-2.5 text-sm shadow-sm sm:max-w-[85%] sm:px-3.5 ${
                        out ? 'bg-emerald-600 text-white' : 'bg-white text-slate-800 ring-1 ring-slate-100'
                      }`}>
                        <MessageMedia meta={msg.meta} summary={body} dark={out} />
                        {body && !shouldHideMediaCaption(body, msg.meta) && (
                          <p className="whitespace-pre-wrap break-words">{body}</p>
                        )}
                        <p className={`mt-1 text-[10px] ${out ? 'text-white/60' : 'text-slate-400'}`}>
                          {fmtDateTime(msg.created_at)}
                          {edited ? <span className="italic"> · Edited</span> : null}
                        </p>
                        <MessageReactionBadge meta={msg.meta} align={out ? 'out' : 'in'} />
                      </div>
                    </div>
                  );
                })}
                <div ref={endRef} />
              </div>

              {thread.status !== 'converted' && <ReplyNotice thread={thread} />}
              {thread.status !== 'converted' && (
                <form onSubmit={sendReply} className="flex shrink-0 gap-2 border-t border-slate-200 bg-white p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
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
                    className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-emerald-600 text-white disabled:opacity-50 sm:h-auto sm:w-auto sm:gap-1.5 sm:px-4 sm:py-2.5 sm:text-sm sm:font-semibold"
                    aria-label="Send"
                  >
                    <Send size={15} />
                    <span className="hidden sm:inline">Send</span>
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

      <Modal
        open={purgeOpen}
        onClose={() => setPurgeOpen(false)}
        title="Delete WhatsApp chats that are not leads?"
      >
        <p className="text-sm text-slate-600">
          This permanently removes WhatsApp chats marked Not a lead, including their messages.
          Converted leads and Needs review chats are not deleted.
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={() => setPurgeOpen(false)}>Cancel</button>
          <button
            type="button"
            className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
            onClick={purgeNotLeads}
            disabled={busy === 'purge'}
          >
            <Trash2 size={16} />
            {busy === 'purge' ? 'Deleting…' : 'Delete not-a-lead chats'}
          </button>
        </div>
      </Modal>

      <Toast toast={toast} />
    </div>
  );
}
