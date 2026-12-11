import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { PageLoading } from '../components/ui.jsx';
import ManualActionBadge from '../components/ManualActionBadge.jsx';
import { leadPath } from '../lib/customerRoutes.js';

export default function AiActivity() {
  const [data, setData] = useState(null);
  const [reviews, setReviews] = useState([]);
  const [error, setError] = useState('');

  const load = () => {
    api.get('/ai/activity').then(setData).catch((err) => setError(err.message));
    api.get('/ai/shadow').then((body) => setReviews(body.reviews || [])).catch(() => setReviews([]));
  };

  useEffect(() => { load(); }, []);

  const mark = async (id, verdict) => {
    await api.post(`/ai/shadow/${id}`, { verdict });
    load();
  };

  if (!data && !error) return <PageLoading />;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">AI activity</h1>
        <p className="mt-1 text-sm text-slate-500">
          Automation is {data?.mode || 'shadow'}. Shadow reviews are what the assistant would have done. It has not written those records.
        </p>
      </div>
      {error ? <p className="text-sm text-rose-700">{error}</p> : null}
      <section className="space-y-2">
        <h2 className="text-sm font-semibold text-slate-700">Created by AI</h2>
        {(data?.leads || []).length === 0 ? <p className="text-sm text-slate-500">None yet.</p> : null}
        {(data?.leads || []).map((lead) => (
          <div key={lead.id} className="flex flex-wrap items-center gap-2 rounded-xl bg-white px-3 py-2 ring-1 ring-slate-200">
            <Link className="font-medium text-slate-900" to={leadPath(lead.customer_id, 'inbox', lead.id)}>{lead.ref}</Link>
            <span className="text-sm text-slate-600">{lead.customer_name}</span>
            <ManualActionBadge lead={lead} />
          </div>
        ))}
      </section>
      <section className="space-y-2">
        <h2 className="text-sm font-semibold text-slate-700">Shadow review</h2>
        {reviews.length === 0 ? <p className="text-sm text-slate-500">No shadow decisions yet.</p> : null}
        {reviews.map((item) => (
          <div key={item.id} className="rounded-xl bg-white px-3 py-2 ring-1 ring-slate-200">
            <div className="text-sm text-slate-800">
              Outcome {item.outcome}
              {item.would_create ? ', would create a lead' : ', would create nothing'}
              {item.would_quote ? ', would draft a quote' : ''}
              {item.reasons?.length ? ` (${item.reasons.join(', ')})` : ''}
            </div>
            <div className="mt-2 flex gap-2">
              <button type="button" className="btn-secondary !py-1 text-xs" onClick={() => mark(item.id, 'right')}>Right</button>
              <button type="button" className="btn-secondary !py-1 text-xs" onClick={() => mark(item.id, 'wrong')}>Wrong</button>
              {item.verdict ? <span className="text-xs text-slate-500">Marked {item.verdict}</span> : null}
            </div>
          </div>
        ))}
      </section>
    </div>
  );
}
