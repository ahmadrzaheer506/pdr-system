import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, Mic, Plus, RotateCcw, Send, Sparkles, Square, ThumbsDown, ThumbsUp, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth.jsx';
import { PageLoading } from '../components/ui.jsx';
import {
  createDictationSession, isIosSpeechEnvironment, isMobileSpeechEnvironment,
  releaseMicrophone, speechRecognitionCtor,
} from '../lib/speechDictation';

const CONFIRM_TOOL = {
  prepare_create_customer: 'confirm_create_customer',
  prepare_create_lead: 'confirm_create_lead',
  prepare_create_draft_quote: 'confirm_create_draft_quote',
};
const LAST_KEY = 'ai-test-chat-session';
const FOOTER = /\n\n(?=Based on:|Not verified against)/;

function remember(id) {
  try {
    if (id) window.localStorage.setItem(LAST_KEY, id);
    else window.localStorage.removeItem(LAST_KEY);
  } catch { /* storage can be blocked */ }
}

function recall() {
  try { return window.localStorage.getItem(LAST_KEY) || ''; } catch { return ''; }
}

function when(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function fromRow(row) {
  return {
    id: row.id,
    role: row.role,
    content: row.content,
    details: row.details || null,
    previews: row.previews || [],
    tools: (row.details?.calls || []).map((call) => call.tool),
    feedback: row.feedback || 0,
    feedbackNote: row.feedback_note || '',
    at: row.created_at,
  };
}

function initials(title) {
  const letters = String(title || 'Chat').trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join('');
  return (letters || 'C').toUpperCase();
}

function Json({ value }) {
  return (
    <pre className="mt-1 max-h-48 overflow-auto rounded-lg bg-navy-900 p-2 text-[11px] leading-snug text-slate-100">
      {JSON.stringify(value, null, 2)}
    </pre>
  );
}

function CallDetail({ call, index }) {
  return (
    <li className="rounded-xl border border-slate-200 bg-white p-2.5 shadow-sm">
      <div className="flex flex-wrap items-center gap-x-2 text-xs">
        <span className="font-semibold text-slate-800">{index + 1}. {call.tool}</span>
        {call.ms != null ? <span className="text-slate-400">{call.ms} ms</span> : null}
        {call.row_count != null ? <span className="text-slate-500">{call.row_count} rows returned</span> : null}
        {call.total_matching != null ? <span className="text-slate-500">{call.total_matching} match in total</span> : null}
        {call.truncated ? <span className="rounded bg-amber-100 px-1 text-amber-800">capped</span> : null}
        {call.verified === false ? <span className="rounded bg-rose-100 px-1 text-rose-800">not verified</span> : null}
        {call.error ? <span className="rounded bg-rose-100 px-1 text-rose-800">error</span> : null}
      </div>
      {call.plain ? <p className="mt-1 text-xs text-slate-700">{call.plain}</p> : null}
      {call.error ? <p className="mt-1 text-xs text-rose-700">{call.error}</p> : null}
      {(call.warnings || []).map((note) => <p key={note} className="mt-1 text-xs text-amber-800">{note}</p>)}
      <details className="mt-1">
        <summary className="cursor-pointer text-xs text-slate-500">Arguments sent to the tool</summary>
        <Json value={call.args} />
      </details>
      {call.sample?.length ? (
        <details className="mt-1">
          <summary className="cursor-pointer text-xs text-slate-500">First rows the model saw</summary>
          <Json value={call.sample} />
        </details>
      ) : null}
      {call.definition_used ? <p className="mt-1 text-[11px] text-slate-400">definition_used: {call.definition_used}</p> : null}
    </li>
  );
}

function DetailsPanel({ message, question }) {
  const details = message.details;
  const [copied, setCopied] = useState(false);
  if (!details) return null;
  const tokens = (details.usage?.prompt_tokens || 0) + (details.usage?.completion_tokens || 0);
  const copy = async () => {
    const text = JSON.stringify({ question: question || details.question, reply: message.content, details }, null, 2);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch { /* clipboard can be blocked */ }
  };
  return (
    <details className="mt-2 border-t border-slate-100 pt-2">
      <summary className="cursor-pointer text-xs font-semibold text-slate-500">Details</summary>
      <div className="mt-2 space-y-2">
        <p className="text-xs text-slate-500">
          {details.model || 'model'} · {details.rounds ?? '-'} model round(s) · {details.elapsed_ms ?? '-'} ms · {tokens} tokens
        </p>
        {details.timing ? (
          <p className="text-xs text-slate-500">
            Waiting on OpenAI {details.timing.model_ms} ms
            {(details.timing.rounds || []).length ? ` (${details.timing.rounds.map((r) => `${r.ms}`).join(' + ')})` : ''}
            {' · '}CRM data {details.timing.tools_ms} ms · other {details.timing.other_ms} ms
          </p>
        ) : null}
        <p className={`text-xs ${details.verification?.ok === false ? 'text-rose-700' : 'text-emerald-700'}`}>
          {details.verification?.ok === false
            ? `Numbers not found in tool results: ${(details.verification.missing || []).join(', ')}`
            : 'Every number in the answer was found in a tool result.'}
        </p>
        {(details.events || []).map((event) => <p key={event} className="text-xs text-amber-800">Checked: {event}</p>)}
        {details.error ? <p className="text-xs text-rose-700">{details.error}</p> : null}
        <ol className="space-y-2">
          {(details.calls || []).map((call, index) => <CallDetail key={`${call.call_id || call.tool}-${index}`} call={call} index={index} />)}
        </ol>
        {!(details.calls || []).length ? <p className="text-xs text-slate-500">No tools were called for this answer.</p> : null}
        <button type="button" className="inline-flex items-center gap-1 text-xs font-semibold text-brand-600" onClick={copy}>
          <Copy size={12} /> {copied ? 'Copied' : 'Copy question, answer and details'}
        </button>
      </div>
    </details>
  );
}

function IconButton({ label, disabled, onClick, active, tone, children }) {
  const lit = tone === 'bad' ? 'text-rose-600' : 'text-emerald-600';
  return (
    <button type="button" aria-label={label} title={label} disabled={disabled} onClick={onClick} className={`inline-flex h-7 w-7 items-center justify-center transition disabled:opacity-40 ${active ? lit : 'text-slate-400 hover:text-slate-700'}`}>
      {children}
    </button>
  );
}

function CopyButton({ text, label = 'Copy message' }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label={copied ? 'Copied' : label}
      title={copied ? 'Copied' : label}
      className="inline-flex h-7 w-7 shrink-0 items-center justify-center text-slate-400 transition hover:text-slate-700"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1200);
        } catch { /* clipboard can be blocked */ }
      }}
    >
      {copied ? <Check size={13} /> : <Copy size={13} />}
    </button>
  );
}

function Feedback({ message, onSave, disabled }) {
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState(message.feedbackNote || '');
  if (!message.id) return null;
  return (
    <>
      <IconButton label="Good answer" disabled={disabled} tone="good" active={message.feedback === 1} onClick={() => { setAsking(false); onSave(message, message.feedback === 1 ? 0 : 1, ''); }}>
        <ThumbsUp size={14} />
      </IconButton>
      <IconButton label="Wrong answer" disabled={disabled} tone="bad" active={message.feedback === -1} onClick={() => setAsking(true)}>
        <ThumbsDown size={14} />
      </IconButton>
      {message.feedback === -1 && message.feedbackNote && !asking ? <span className="text-xs text-slate-500">“{message.feedbackNote}”</span> : null}
      {asking ? (
        <span className="flex min-w-0 flex-1 items-center gap-1">
          <input aria-label="What was wrong" className="input min-w-0 flex-1 py-1" placeholder="What was wrong? (optional)" value={note} onChange={(event) => setNote(event.target.value)} />
          <button type="button" className="btn-primary px-2.5 py-1 text-xs" onClick={() => { setAsking(false); onSave(message, -1, note); }}>Save</button>
        </span>
      ) : null}
    </>
  );
}

function Bubble({ item, previousQuestion, busy, readOnly, onConfirm, onFeedback, onRetry }) {
  const [body, ...rest] = String(item.content || '').split(FOOTER);
  const footer = rest.join('\n\n');
  const assistant = item.role === 'assistant';
  return (
    <div className={`flex ${item.role === 'user' ? 'justify-end' : 'justify-start'}`}>
      <div className={`flex items-end gap-1.5 ${item.role === 'user' ? 'max-w-[min(100%,36rem)]' : 'w-full max-w-[min(100%,36rem)]'}`}>
      {item.role === 'user' ? <CopyButton text={String(item.content || '')} /> : null}
      <div className={`flex min-w-0 flex-col ${item.role === 'user' ? '' : 'w-full'}`}>
      <div className={`rounded-2xl px-3.5 py-2.5 text-sm shadow-sm ${item.role === 'user' ? 'rounded-br-md bg-navy-900 text-white' : 'w-full rounded-bl-md border border-slate-200 bg-white text-slate-800'}`}>
        <div className={`whitespace-pre-wrap ${item.stopped ? 'text-slate-500' : ''}`}>{body}</div>
        {footer ? <div className={`mt-2 whitespace-pre-wrap border-t pt-1.5 text-xs ${item.role === 'user' ? 'border-white/15 text-white/70' : 'border-slate-100 text-slate-500'}`}>{footer}</div> : null}
        {item.tools?.length ? <div className="mt-1.5 text-[11px] text-slate-400">Tools: {item.tools.join(', ')}</div> : null}
        {assistant ? <DetailsPanel message={item} question={previousQuestion} /> : null}
      </div>
      {assistant && (item.id || previousQuestion) ? (
        <div className="mt-1 flex flex-wrap items-center gap-0.5 px-1">
          <Feedback message={item} onSave={onFeedback} disabled={busy || readOnly} />
          {previousQuestion ? (
            <IconButton label="Retry" disabled={busy || readOnly} onClick={() => onRetry(previousQuestion)}>
              <RotateCcw size={14} />
            </IconButton>
          ) : null}
        </div>
      ) : null}
      {(item.previews || []).filter((preview) => preview.status === 'ready' && preview.confirmation_token).map((preview) => (
        <div key={preview.confirmation_token} className="mt-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-950 shadow-sm">
          <p>{preview.preview}</p>
          <button type="button" className="btn-primary mt-2 px-3 py-1.5 text-xs" disabled={busy || readOnly} onClick={() => onConfirm(preview)}>
            Confirm
          </button>
        </div>
      ))}
      </div>
      </div>
    </div>
  );
}

function ConnectorCalls() {
  const [client, setClient] = useState('');
  const [calls, setCalls] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    setCalls(null);
    api.get(`/ai/test-console/tool-calls${client ? `?client=${client}` : ''}`)
      .then((body) => setCalls(body.calls || []))
      .catch((err) => setError(err.message));
  }, [client]);
  return (
    <div className="card flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-4 py-3 text-sm">
        <label htmlFor="client-filter" className="label mb-0">Client</label>
        <select id="client-filter" className="input w-auto py-1.5" value={client} onChange={(event) => setClient(event.target.value)}>
          <option value="">All</option>
          <option value="mcp">ChatGPT / Claude (connector)</option>
          <option value="test-chat">Test chat</option>
        </select>
        <span className="text-xs text-slate-400">Every tool call and what came back. The question text stays in ChatGPT.</span>
      </div>
      {error ? <p className="text-sm text-rose-700">{error}</p> : null}
      {!calls && !error ? <p className="text-sm text-slate-500">Loading</p> : null}
      {calls && !calls.length ? <p className="text-sm text-slate-500">No tool calls yet.</p> : null}
      <ul className="min-h-0 flex-1 space-y-2 overflow-y-auto p-4">
        {(calls || []).map((call) => (
          <li key={call.id} className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs">
            <div className="flex flex-wrap gap-x-3 text-slate-700">
              <span className="font-semibold">{call.tool}</span>
              <span>{call.client}</span>
              <span>{call.user_name}</span>
              <span>{when(call.created_at)}</span>
              <span>{call.row_count} rows</span>
              {call.result_meta?.total_matching != null ? <span>{call.result_meta.total_matching} match</span> : null}
              {call.result_meta?.error ? <span className="text-rose-700">error</span> : null}
            </div>
            {call.result_meta?.error ? <p className="mt-1 text-rose-700">{call.result_meta.error}</p> : null}
            {(call.result_meta?.warnings || []).map((note) => <p key={note} className="mt-1 text-amber-800">{note}</p>)}
            {call.result_meta?.definition_used ? <p className="mt-1 text-slate-500">{call.result_meta.definition_used}</p> : null}
            <details className="mt-1">
              <summary className="cursor-pointer text-slate-500">Arguments</summary>
              <Json value={call.params} />
            </details>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function AiTestChat() {
  const { user } = useAuth() || {};
  const isAdmin = user?.role === 'ADMIN';
  const [flags, setFlags] = useState(null);
  const [sessions, setSessions] = useState([]);
  const [retention, setRetention] = useState(90);
  const [scope, setScope] = useState('mine');
  const [activeId, setActiveId] = useState('');
  const [owner, setOwner] = useState(null);
  const [messages, setMessages] = useState([]);
  const [draft, setDraft] = useState('');
  const [phase, setPhase] = useState('');
  const [listening, setListening] = useState(false);
  const [error, setError] = useState('');
  const [tab, setTab] = useState('chat');
  const bottom = useRef(null);
  const abortRef = useRef(null);
  const ticketRef = useRef(0);
  const voiceRef = useRef(null);
  const draftRef = useRef('');
  const voiceStarting = useRef(false);
  draftRef.current = draft;
  const busy = phase !== '';

  const refreshSessions = useCallback(async (wanted) => {
    try {
      const body = await api.get(`/ai/test-console/sessions?scope=${wanted}`);
      setSessions(body.sessions || []);
      if (body.retention_days) setRetention(body.retention_days);
    } catch (err) {
      setError(err.message);
    }
  }, []);

  const open = useCallback(async (id) => {
    ticketRef.current += 1;
    abortRef.current?.abort();
    setPhase('');
    setError('');
    try {
      const body = await api.get(`/ai/test-console/sessions/${id}`);
      setActiveId(id);
      remember(id);
      setOwner(body.own ? null : body.session);
      setMessages((body.messages || []).map(fromRow));
    } catch (err) {
      if (err.status === 404) {
        setActiveId('');
        remember('');
        setMessages([]);
      } else {
        setError(err.message);
      }
    }
  }, []);

  useEffect(() => () => voiceRef.current?.dispose(), []);

  useEffect(() => {
    let alive = true;
    api.get('/ai/test-console').then(async (body) => {
      if (!alive) return;
      setFlags(body);
      if (body.chat) {
        await refreshSessions('mine');
        const last = recall();
        if (last && alive) await open(last);
      }
    }).catch((err) => setError(err.message));
    return () => { alive = false; };
  }, [open, refreshSessions]);

  useEffect(() => {
    if (bottom.current?.scrollIntoView) bottom.current.scrollIntoView({ block: 'end' });
  }, [messages.length]);

  const newChat = () => {
    ticketRef.current += 1;
    abortRef.current?.abort();
    voiceRef.current?.stop();
    setPhase('');
    setActiveId('');
    setOwner(null);
    setMessages([]);
    setError('');
    remember('');
  };

  const changeScope = async (wanted) => {
    setScope(wanted);
    await refreshSessions(wanted);
  };

  const claimSession = async (text) => {
    try {
      const body = await api.get(`/ai/test-console/sessions?scope=${scope}`);
      const list = body.sessions || [];
      setSessions(list);
      if (body.retention_days) setRetention(body.retention_days);
      const title = text.trim().slice(0, 60);
      const match = list.find((item) => item.own !== false && String(item.title || '') === title);
      if (match) {
        setActiveId(match.id);
        remember(match.id);
      }
    } catch { /* the next message can start a new chat */ }
  };

  const [live, setLive] = useState(null);

  const sendText = async (text) => {
    const trimmed = String(text || '').trim();
    if (!trimmed || busy || owner) return;
    voiceRef.current?.stop();
    const ticket = ticketRef.current + 1;
    ticketRef.current = ticket;
    const controller = new AbortController();
    abortRef.current = controller;
    const knownSession = activeId;
    setMessages((current) => [...current, { role: 'user', content: trimmed }]);
    setDraft('');
    setPhase('chat');
    setError('');
    setLive({ text: '', steps: [] });
    const stopped = () => controller.signal.aborted || ticket !== ticketRef.current;
    const onEvent = (event) => {
      if (stopped()) return;
      if (event.type === 'start' && event.session_id) {
        setActiveId(event.session_id);
        remember(event.session_id);
      } else if (event.type === 'step') {
        setLive((current) => (current ? { ...current, steps: [...current.steps, event.text] } : current));
      } else if (event.type === 'delta') {
        setLive((current) => (current ? { ...current, text: current.text + event.text } : current));
      } else if (event.type === 'reset') {
        setLive((current) => (current ? { ...current, text: '' } : current));
      }
    };
    try {
      const body = await api.stream('/ai/test-console/chat-stream', { message: trimmed, session_id: knownSession || undefined }, { signal: controller.signal, onEvent });
      if (stopped()) return;
      if (body.stopped) {
        setMessages((current) => [...current, { role: 'assistant', content: 'Stopped.', stopped: true }]);
        if (body.session_id) {
          setActiveId(body.session_id);
          remember(body.session_id);
          refreshSessions(scope);
        } else if (knownSession) refreshSessions(scope);
        else await claimSession(trimmed);
        return;
      }
      if (body.error) setError(body.error);
      if (body.session_id) {
        setActiveId(body.session_id);
        remember(body.session_id);
      }
      setMessages((current) => [...current, {
        id: body.message_id || null,
        role: 'assistant',
        content: body.reply || body.error || 'No reply',
        previews: body.previews || [],
        tools: body.tools || [],
        details: body.details || (body.error ? { error: body.error, calls: [] } : null),
        feedback: 0,
      }]);
      refreshSessions(scope);
    } catch (err) {
      if (stopped() || err.name === 'AbortError') {
        if (ticket === ticketRef.current) {
          setMessages((current) => [...current, { role: 'assistant', content: 'Stopped.', stopped: true }]);
          if (knownSession) await refreshSessions(scope);
          else await claimSession(trimmed);
        }
        return;
      }
      if (err.status === 404 && knownSession) {
        setActiveId('');
        remember('');
        setError('That chat is no longer saved. Start a new chat.');
      } else {
        setError(err.message);
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      if (ticket === ticketRef.current) {
        setPhase('');
        setLive(null);
      }
    }
  };

  const send = (event) => {
    event.preventDefault();
    sendText(draft);
  };

  const toggleVoice = async () => {
    if (owner || phase === 'chat') return;
    if (listening) {
      voiceRef.current?.stop();
      return;
    }
    if (voiceStarting.current) return;
    const Recognition = speechRecognitionCtor();
    if (!Recognition) {
      setError('Voice input is not supported in this browser. Type the message instead.');
      return;
    }
    voiceStarting.current = true;
    setError('');
    try {
      if (isMobileSpeechEnvironment() && !isIosSpeechEnvironment()) await releaseMicrophone();
      if (!voiceRef.current) {
        voiceRef.current = createDictationSession({
          Recognition,
          getPrefix: () => draftRef.current,
          onUpdate: setDraft,
          onListeningChange: (on) => setListening(on),
          onError: (message) => setError(message),
          mobile: isMobileSpeechEnvironment(),
        });
      }
      voiceRef.current.start();
    } catch (err) {
      setListening(false);
      setError(err?.message || 'Could not start the microphone.');
    } finally {
      voiceStarting.current = false;
    }
  };

  const confirm = async (preview) => {
    setPhase('confirm');
    setError('');
    try {
      const body = await api.post('/ai/test-console/confirm', {
        tool: CONFIRM_TOOL[preview.tool],
        confirmation_token: preview.confirmation_token,
        session_id: activeId || undefined,
      });
      const line = body.error
        ? body.error
        : `Created. Customer ${body.customer_id || '—'}, lead ${body.lead_id || '—'}, quote ${body.quote_id || '—'}. Attributed to user ${body.attributed_to || '—'}.`;
      setMessages((current) => [...current, { role: 'assistant', content: line, previews: [] }]);
    } catch (err) {
      setError(err.message);
    } finally {
      setPhase('');
    }
  };

  const saveFeedback = async (message, value, note) => {
    try {
      await api.post(`/ai/test-console/messages/${message.id}/feedback`, { value, note });
      setMessages((current) => current.map((item) => (item.id === message.id ? { ...item, feedback: value, feedbackNote: note } : item)));
      refreshSessions(scope);
    } catch (err) {
      setError(err.message);
    }
  };

  const removeChat = async (id) => {
    if (typeof window !== 'undefined' && window.confirm && !window.confirm('Delete this chat and its details?')) return;
    try {
      await api.del(`/ai/test-console/sessions/${id}`);
      if (id === activeId) newChat();
      refreshSessions(scope);
    } catch (err) {
      setError(err.message);
    }
  };

  if (!flags && !error) return <PageLoading />;
  if (!flags?.chat) {
    return <p className="text-sm text-slate-600">AI test chat is off. Set AI_TEST_CHAT=1 in the CRM environment and restart the API.</p>;
  }

  const questionBefore = (index) => {
    for (let i = index - 1; i >= 0; i -= 1) if (messages[i].role === 'user') return messages[i].content;
    return '';
  };

  const active = sessions.find((item) => item.id === activeId);

  return (
    <div className="flex h-[calc(100dvh-7.25rem)] min-h-[36rem] flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-500 text-white shadow-sm shadow-brand-500/30">
            <Sparkles size={18} />
          </span>
          <div className="min-w-0">
            <h1 className="text-xl font-bold tracking-tight text-navy-900">AI test chat</h1>
            <p className="mt-0.5 max-w-2xl text-xs leading-relaxed text-slate-500">
              This uses your CRM login and the same tools as the connector. It is not ChatGPT. A write stays a preview until you press Confirm. Nothing is sent to a customer. Costs follow your role. Chats are kept for {retention} days.
            </p>
          </div>
        </div>
        {isAdmin ? (
          <div className="flex rounded-xl bg-white p-1 text-sm shadow-sm ring-1 ring-slate-200" role="tablist">
            <button type="button" role="tab" aria-selected={tab === 'chat'} className={`rounded-lg px-3 py-1.5 font-medium ${tab === 'chat' ? 'bg-brand-500 text-white shadow-sm' : 'text-slate-600 hover:bg-slate-50'}`} onClick={() => setTab('chat')}>Chat</button>
            <button type="button" role="tab" aria-selected={tab === 'connector'} className={`rounded-lg px-3 py-1.5 font-medium ${tab === 'connector' ? 'bg-brand-500 text-white shadow-sm' : 'text-slate-600 hover:bg-slate-50'}`} onClick={() => setTab('connector')}>Connector tool calls</button>
          </div>
        ) : null}
      </div>
      {error ? <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700 ring-1 ring-rose-100">{error}</p> : null}
      {tab === 'connector' && isAdmin ? <ConnectorCalls /> : (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm md:flex-row">
          <aside className="flex max-h-52 w-full shrink-0 flex-col border-b border-slate-200 bg-slate-50/80 md:max-h-none md:w-72 md:border-b-0 md:border-r" aria-label="Saved chats">
            <div className="space-y-2 border-b border-slate-200 p-3">
              <button type="button" className="btn-primary w-full" onClick={newChat}><Plus size={15} /> New chat</button>
              {isAdmin ? (
                <label className="flex items-center gap-2 text-xs text-slate-600">
                  <input type="checkbox" checked={scope === 'all'} onChange={(event) => changeScope(event.target.checked ? 'all' : 'mine')} />
                  Show everyone's chats
                </label>
              ) : null}
            </div>
            <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
              {sessions.length === 0 ? <li className="px-2 py-6 text-center text-xs text-slate-400">No saved chats yet.</li> : null}
              {sessions.map((item) => (
                <li key={item.id} className={`flex items-center gap-1 rounded-xl px-1.5 py-1.5 ${item.id === activeId ? 'bg-white shadow-sm ring-1 ring-brand-500/30' : 'hover:bg-white'}`}>
                  <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => open(item.id)}>
                    <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold ${item.id === activeId ? 'bg-brand-500 text-white' : 'bg-navy-900 text-white'}`}>{initials(item.title)}</span>
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium text-slate-800">{item.title || 'New chat'}</span>
                      <span className="block truncate text-[11px] text-slate-500">
                        {when(item.updated_at)}{!item.own ? ` · ${item.user_name}` : ''}{item.thumbs_down ? ` · ${item.thumbs_down} marked wrong` : ''}
                      </span>
                    </span>
                  </button>
                  <button type="button" aria-label={`Delete chat ${item.title || ''}`} className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-700" onClick={() => removeChat(item.id)}>
                    <Trash2 size={13} />
                  </button>
                </li>
              ))}
            </ul>
          </aside>
          <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-slate-50/70">
            <header className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-3">
              <div className="min-w-0">
                <h2 className="truncate text-sm font-semibold text-navy-900">{active?.title || 'New chat'}</h2>
                <p className="text-[11px] text-slate-400">{owner ? 'Viewing someone else’s chat' : 'Ask about the CRM. Answers come only from the tools.'}</p>
              </div>
              <span className="badge bg-brand-50 text-brand-600">Kept {retention} days</span>
            </header>
            {owner ? <p className="mx-4 mt-3 rounded-lg bg-amber-50 px-3 py-1.5 text-xs text-amber-900 ring-1 ring-amber-200">Read only: this is {owner.title ? `“${owner.title}”` : 'a chat'} from user {owner.user_id}.</p> : null}
            <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-4">
              {messages.length === 0 ? (
                <div className="m-auto max-w-sm text-center">
                  <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-white text-brand-500 shadow-sm ring-1 ring-slate-200"><Sparkles size={20} /></span>
                  <p className="mt-3 text-sm font-medium text-slate-700">Ask the CRM</p>
                  <p className="mt-1 text-xs text-slate-400">Ask about enquiries, jobs, invoices, or dictate a new enquiry.</p>
                </div>
              ) : null}
              {messages.map((item, index) => (
                <Bubble key={`${item.id || 'new'}-${item.role}-${index}`} item={item} previousQuestion={questionBefore(index)} busy={busy} readOnly={!!owner} onConfirm={confirm} onFeedback={saveFeedback} onRetry={sendText} />
              ))}
              {live ? (
                <div className="flex justify-start" aria-live="polite">
                  <div className="w-full max-w-[min(100%,36rem)] rounded-2xl rounded-bl-md border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-800 shadow-sm">
                    {live.text ? <div className="whitespace-pre-wrap">{live.text}</div> : null}
                    <ul className={`space-y-0.5 text-xs text-slate-400 ${live.text ? 'mt-2' : ''}`}>
                      {live.steps.slice(-4).map((step, index, shown) => (
                        <li key={`${step}-${index}`} className={index === shown.length - 1 ? 'animate-pulse' : ''}>{step}{index === shown.length - 1 ? '…' : ''}</li>
                      ))}
                      {!live.steps.length ? <li className="animate-pulse">Sending…</li> : null}
                    </ul>
                  </div>
                </div>
              ) : null}
              <div ref={bottom} />
            </div>
            <div className="shrink-0 border-t border-slate-200 bg-white">
              {listening ? <p className="px-3 pt-2 text-[11px] font-medium text-rose-600" aria-live="polite">Listening — speak now</p> : null}
              <form onSubmit={send} className="flex items-center gap-2 p-3">
                <button
                  type="button"
                  aria-label={listening ? 'Stop voice input' : 'Voice input'}
                  aria-pressed={listening}
                  disabled={!!owner || phase === 'chat'}
                  onClick={toggleVoice}
                  className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition ${listening ? 'bg-rose-500 text-white shadow-[0_0_0_4px_rgba(244,63,94,0.18)]' : 'bg-white text-slate-500 ring-1 ring-slate-200 hover:bg-slate-50 hover:text-slate-800'}`}
                >
                  {listening ? <Square size={14} /> : <Mic size={16} />}
                </button>
                <input
                  className="input min-w-0 flex-1"
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  placeholder={owner ? 'Read only' : 'Ask the CRM'}
                  aria-label="Message"
                  disabled={!!owner}
                />
                {phase === 'chat' ? (
                  <button type="button" className="btn-primary" aria-label="Stop" onClick={() => abortRef.current?.abort()}>
                    <Square size={14} /> Stop
                  </button>
                ) : (
                  <button type="submit" className="btn-primary" disabled={busy || !draft.trim() || !!owner}>
                    <Send size={15} /> {phase === 'confirm' ? 'Working' : 'Send'}
                  </button>
                )}
              </form>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
