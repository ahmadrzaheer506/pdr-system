import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { MessageCircle, Send, ShieldCheck, Sparkles } from 'lucide-react';
import { api } from '../lib/api';
import { PageLoading } from '../components/ui.jsx';

export default function AiTestWhatsApp() {
  const [flags, setFlags] = useState(null);
  const [name, setName] = useState('WhatsApp test');
  const [body, setBody] = useState('');
  const [sent, setSent] = useState([]);
  const [result, setResult] = useState(null);
  const [review, setReview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const end = useRef(null);

  useEffect(() => {
    api.get('/ai/test-console').then(setFlags).catch((err) => setError(err.message));
  }, []);

  useEffect(() => {
    end.current?.scrollIntoView?.({ block: 'end' });
  }, [sent.length, review]);

  const send = async (event) => {
    event.preventDefault();
    const text = body.trim();
    if (!text || busy) return;
    setBusy(true);
    setError('');
    setReview(null);
    try {
      const saved = await api.post('/ai/test-console/whatsapp', { name, body: text });
      setResult(saved);
      setSent((current) => [...current, { id: saved.message_id || Date.now(), text, name, threadId: saved.thread_id }]);
      setBody('');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const analyse = async () => {
    if (!result?.thread_id) return;
    setBusy(true);
    setError('');
    try {
      const response = await api.post(`/ai/test-console/whatsapp/${result.thread_id}/analyse`, {});
      setReview(response.review || response);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  if (!flags && !error) return <PageLoading />;
  if (!flags?.whatsapp) {
    return <p className="text-sm text-slate-600">WhatsApp test screen is off. Set AI_TEST_WHATSAPP=1 in the CRM environment and restart the API.</p>;
  }

  const number = flags.number || '+447700900999';

  return (
    <div className="flex h-[calc(100dvh-7.25rem)] min-h-[36rem] flex-col gap-3">
      <div className="flex items-center gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-600 text-white shadow-sm shadow-emerald-600/30">
          <MessageCircle size={18} />
        </span>
        <div>
          <h1 className="text-xl font-bold tracking-tight text-navy-900">WhatsApp test</h1>
          <p className="mt-0.5 max-w-2xl text-xs leading-relaxed text-slate-500">
            The message is stored as if it arrived from {number}. Nothing is sent to WhatsApp or Meta. The normal enquiry path runs after that. Automation stays on its current setting.
          </p>
        </div>
      </div>
      {error ? <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700 ring-1 ring-rose-100">{error}</p> : null}
      <div className="grid min-h-0 flex-1 gap-4 lg:grid-cols-[minmax(0,28rem)_minmax(0,1fr)]">
        <section className="flex min-h-0 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          <header className="flex items-center gap-3 bg-emerald-700 px-4 py-3 text-white">
            <span className="flex h-9 w-9 items-center justify-center rounded-full bg-white/15 text-sm font-semibold">
              {(name || 'W').trim().slice(0, 1).toUpperCase()}
            </span>
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold">{name || 'WhatsApp test'}</p>
              <p className="text-[11px] text-emerald-100">{number} · test number, not a real chat</p>
            </div>
          </header>
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto bg-[#efeae2] px-3 py-4">
            {sent.length === 0 ? (
              <p className="mx-auto mt-8 max-w-[16rem] rounded-xl bg-white/80 px-3 py-2 text-center text-xs text-slate-500 shadow-sm">
                Type a customer message. It lands in Messages as if WhatsApp delivered it.
              </p>
            ) : null}
            {sent.map((item) => (
              <div key={item.id} className="flex justify-end">
                <div className="max-w-[85%] rounded-2xl rounded-br-md bg-emerald-600 px-3 py-2 text-sm text-white shadow-sm">
                  <p className="whitespace-pre-wrap break-words">{item.text}</p>
                  <p className="mt-1 text-[10px] text-emerald-100">Saved on thread {item.threadId}</p>
                </div>
              </div>
            ))}
            <div ref={end} />
          </div>
          <form onSubmit={send} className="space-y-2 border-t border-slate-200 bg-white p-3">
            <label className="block text-xs font-medium text-slate-600">
              Name shown in Messages
              <input className="input mt-1" value={name} onChange={(event) => setName(event.target.value)} aria-label="Sender name" />
            </label>
            <label className="block text-xs font-medium text-slate-600">
              Message
              <textarea className="input mt-1 min-h-20 resize-none" value={body} onChange={(event) => setBody(event.target.value)} aria-label="WhatsApp message" placeholder="Can you re-slate the roof at 12 High Street?" />
            </label>
            <button type="submit" className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50" disabled={busy || !body.trim()}>
              <Send size={15} /> {busy ? 'Saving' : 'Save into the CRM'}
            </button>
          </form>
        </section>

        <aside className="flex min-h-0 flex-col gap-3">
          <div className="card p-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-navy-900">
              <ShieldCheck size={16} className="text-brand-500" /> What this does
            </div>
            <ul className="mt-3 space-y-2 text-sm text-slate-600">
              <li>The message is stored on the test number only. Meta is never called.</li>
              <li>It appears in <Link className="font-semibold text-brand-600" to="/messages">Messages</Link> like any other WhatsApp chat.</li>
              <li>The assistant normally waits 3 quiet minutes. Analyse now skips the wait.</li>
            </ul>
          </div>
          <div className="card flex-1 p-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-navy-900">
              <Sparkles size={16} className="text-brand-500" /> Assistant
            </div>
            {!result ? <p className="mt-3 text-sm text-slate-400">Send a message to see the thread and run the assistant.</p> : (
              <div className="mt-3 text-sm text-slate-700">
                <p>Saved on thread {result.thread_id}. It is in <Link className="font-semibold text-brand-600" to="/messages">Messages</Link>. The assistant normally waits 3 quiet minutes.</p>
                <button type="button" className="btn-primary mt-3" disabled={busy} onClick={analyse}>
                  Analyse now
                </button>
                {review ? (
                  <div className="mt-4 rounded-xl bg-slate-50 p-3 ring-1 ring-slate-200">
                    <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Result</p>
                    <p className="mt-1">
                      Outcome {review.outcome || '—'}.
                      {review.create ? ' Would create a record.' : ' Would create nothing.'}
                      {review.quote ? ' Would draft a quote.' : ''}
                      {' '}See <Link className="font-semibold text-brand-600" to="/ai-activity">AI activity</Link> while automation is shadow.
                    </p>
                  </div>
                ) : null}
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
