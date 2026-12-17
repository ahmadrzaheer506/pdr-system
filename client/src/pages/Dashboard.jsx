import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Banknote, Calendar, CheckSquare, ChevronRight,
  Clock, Columns3, FileText, Inbox, MessageCircle, Palmtree, Receipt,
  TrendingUp, Users, Wallet,
} from 'lucide-react';
import {
  AreaChart, Area, BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, PieChart, Pie, Cell,
} from 'recharts';
import { api, money } from '../lib/api';
import { isoRange } from '../lib/reports.js';
import { leadPath } from '../lib/customerRoutes.js';
import { JOB_STATUS_LABELS } from '../lib/jobStatus.js';
import { PageLoading, useToast, Toast } from '../components/ui.jsx';
import ReportRangePills from '../components/ReportRangePills.jsx';
import { useAuth } from '../lib/auth.jsx';

const SOURCE_COLORS = {
  whatsapp: '#22c55e',
  facebook: '#3b82f6',
  email: '#a855f7',
  phone: '#f59e0b',
  facebook_lead: '#2563eb',
  sms: '#ec4899',
  manual: '#dc1114',
  website: '#0ea5e9',
  mcp: '#8b5cf6',
};

const SOURCE_LABELS = {
  whatsapp: 'WhatsApp',
  facebook: 'Facebook',
  facebook_lead: 'Lead ad',
  email: 'Email',
  phone: 'Phone',
  sms: 'SMS',
  manual: 'Manual',
  website: 'Website',
  mcp: 'MCP',
};

const PIPELINE_GROUPS = [
  {
    title: 'Lead pipeline',
    hint: 'Enquiry → Follow-up',
    stages: ['ENQUIRY', 'SITE_VISIT_BOOKED', 'QUOTE_PENDING', 'QUOTED', 'FOLLOW_UP'],
  },
  {
    title: 'Outcomes',
    hint: 'Won and lost',
    stages: ['WON', 'LOST'],
  },
  {
    title: 'Jobs',
    hint: 'Unscheduled → Paid',
    stages: ['UNSCHEDULED', 'SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'INVOICED', 'PAID'],
  },
];

const STAGE_SHORT = {
  ENQUIRY: 'Enquiry',
  SITE_VISIT_BOOKED: 'Site visit',
  QUOTE_PENDING: 'Quote pending',
  QUOTED: 'Quoted',
  FOLLOW_UP: 'Follow-up',
  WON: 'Won',
  LOST: 'Lost',
  UNSCHEDULED: 'Unscheduled',
  SCHEDULED: 'Scheduled',
  IN_PROGRESS: 'In progress',
  COMPLETED: 'Completed',
  INVOICED: 'Invoiced',
  PAID: 'Paid',
};

const EMPTY = {
  leads: { total: 0, bySource: [], trend: [] },
  visits: 0,
  quotesSent: 0,
  quotesValue: 0,
  won: 0,
  lost: 0,
  winRate: null,
  avgJobValue: null,
  pipelineValue: 0,
  pipelineCount: 0,
  customersByStage: [],
  customers: { total: 0, byType: [], trend: [] },
  tasks: { open: 0, overdue: 0 },
  invoices: { invoiced: 0, paid: 0, outstanding: 0, overdue: 0, overdue_count: 0 },
  desk: {
    visitsToday: { count: 0, items: [] },
    quotesWaiting: { count: 0, value: 0, items: [] },
    newEnquiries: 0,
    messagesPending: 0,
    messagesUnread: 0,
    followupsDue: 0,
    tasksToday: 0,
    jobsToday: { count: 0, items: [] },
    holidaysPending: 0,
  },
};

const CARD = 'rounded-2xl border border-slate-200/80 bg-white p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04),0_16px_40px_-24px_rgba(15,23,42,0.35)]';

const ICON_TONE = {
  slate: 'bg-slate-100 text-slate-600',
  brand: 'bg-brand-50 text-brand-600',
  sky: 'bg-sky-50 text-sky-600',
  emerald: 'bg-emerald-50 text-emerald-600',
  amber: 'bg-amber-50 text-amber-600',
  rose: 'bg-rose-50 text-rose-600',
  violet: 'bg-violet-50 text-violet-600',
};

function sourceLabel(source) {
  return SOURCE_LABELS[source] || source;
}

function greetingName(fullName) {
  return (fullName || '').split(' ')[0] || 'there';
}

function timeOfDay(now = new Date()) {
  const hour = now.getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

function formatTrendDay(iso) {
  if (!iso) return '';
  const d = new Date(`${iso}T12:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

function stageBarClass(stage) {
  if (stage === 'LOST') return 'bg-rose-500';
  if (stage === 'WON' || stage === 'PAID') return 'bg-emerald-500';
  return 'bg-brand-500';
}

function jobPillClass(status) {
  if (status === 'IN_PROGRESS') return 'bg-emerald-50 text-emerald-700';
  if (status === 'SCHEDULED') return 'bg-sky-50 text-sky-700';
  if (status === 'COMPLETED') return 'bg-slate-100 text-slate-600';
  return 'bg-amber-50 text-amber-700';
}

function ChartTooltip({ active, payload, label, mode = 'day', noun = 'lead' }) {
  if (!active || !payload?.length) return null;
  const row = payload[0].payload || {};
  const added = Number(row.added || 0);
  const total = Number(row.total || 0);
  const plural = added === 1 ? noun : `${noun}s`;
  const headline = mode === 'total' ? `${total} so far` : String(added);
  const detail = mode === 'total'
    ? (added ? `${added} new ${plural} that day` : `No new ${plural} that day`)
    : plural;
  return (
    <div className="rounded-xl border border-slate-200 bg-white px-3 py-2 shadow-lg">
      <div className="text-[11px] font-medium text-slate-400">{label}</div>
      <div className="mt-0.5 text-sm font-semibold text-slate-900">{headline}</div>
      <div className="mt-0.5 text-[11px] text-slate-400">{detail}</div>
    </div>
  );
}

const WASH = {
  slate: 'bg-slate-100',
  brand: 'bg-rose-100',
  sky: 'bg-sky-100',
  emerald: 'bg-emerald-100',
  amber: 'bg-amber-100',
  rose: 'bg-rose-100',
  violet: 'bg-violet-100',
};

function personMark(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return (parts[0][0] + (parts[1]?.[0] || '')).toUpperCase();
}

function SnapshotCard({ label, value, sub, to, icon: Icon, tone = 'slate' }) {
  const body = (
    <>
      <span className="relative inline-flex">
        <span className={`absolute -inset-1.5 rounded-2xl ${WASH[tone] || WASH.slate}`} />
        <span className={`relative flex h-10 w-10 items-center justify-center rounded-xl bg-white shadow-sm ring-1 ring-black/[0.04] ${ICON_TONE[tone] || ICON_TONE.slate}`}>
          <Icon size={18} strokeWidth={2} />
        </span>
      </span>
      <div className="relative mt-5 text-[1.85rem] font-semibold leading-none tracking-tight text-slate-900 tabular-nums">
        {value}
      </div>
      <p className="relative mt-2 text-sm font-medium text-slate-800">{label}</p>
      {sub ? <p className="relative mt-1 truncate text-xs text-slate-400">{sub}</p> : null}
      {to ? (
        <ChevronRight size={16} className="absolute right-4 top-4 text-slate-300 opacity-0 transition group-hover:opacity-100 group-hover:text-brand-500" />
      ) : null}
    </>
  );
  const cls = 'group relative block overflow-hidden rounded-2xl border border-slate-200/80 bg-white p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04),0_16px_40px_-24px_rgba(15,23,42,0.35)] transition hover:border-slate-300 hover:shadow-[0_16px_36px_-20px_rgba(15,23,42,0.28)]';
  if (to) return <Link to={to} className={cls}>{body}</Link>;
  return <div className={cls}>{body}</div>;
}

function CompactStat({ label, value, sub, to, icon: Icon, tone = 'slate' }) {
  const body = (
    <>
      <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${ICON_TONE[tone] || ICON_TONE.slate}`}>
        <Icon size={18} strokeWidth={2} />
      </span>
      <span className="min-w-0">
        <span className="block truncate text-xs font-medium text-slate-500">{label}</span>
        <span className="mt-0.5 block truncate text-lg font-semibold tabular-nums leading-tight text-slate-900">{value}</span>
        {sub ? <span className="mt-0.5 block truncate text-[11px] text-slate-400">{sub}</span> : null}
      </span>
    </>
  );
  const cls = 'flex items-center gap-3 rounded-2xl border border-slate-200/80 bg-white px-4 py-3 shadow-[0_1px_2px_rgba(15,23,42,0.04),0_16px_40px_-24px_rgba(15,23,42,0.35)] transition hover:border-slate-300';
  if (to) return <Link to={to} className={cls}>{body}</Link>;
  return <div className={cls}>{body}</div>;
}

function clockTime(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}

function DeskPanel({ title, hint, to, action, children, className = '' }) {
  return (
    <section className={`${CARD} flex flex-col ${className}`}>
      <div className="mb-3 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[15px] font-semibold tracking-tight text-slate-900">{title}</h2>
          <p className="mt-0.5 text-xs text-slate-500">{hint}</p>
        </div>
        <Link to={to} className="inline-flex shrink-0 items-center gap-0.5 text-xs font-semibold text-slate-500 hover:text-brand-600">
          {action}
          <ChevronRight size={14} />
        </Link>
      </div>
      {children}
    </section>
  );
}

function QueueLink({ label, value, detail, to, icon: Icon }) {
  const waiting = Number(value) > 0;
  return (
    <Link to={to} className="flex items-center gap-3 px-4 py-4 transition hover:bg-slate-50">
      <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${waiting ? 'bg-slate-100 text-slate-700' : 'bg-slate-50 text-slate-300'}`}>
        <Icon size={18} strokeWidth={2} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-slate-700">{label}</span>
        {detail ? <span className="mt-0.5 block truncate text-xs text-slate-400">{detail}</span> : null}
      </span>
      <span className={`text-[1.65rem] font-semibold tabular-nums leading-none ${waiting ? 'text-slate-900' : 'text-slate-300'}`}>
        {value}
      </span>
    </Link>
  );
}

function StageBars({ rows, maxCount }) {
  return (
    <div className="space-y-3">
      {rows.map((row) => {
        const count = row.count || 0;
        const width = Math.max(count ? 8 : 0, Math.round((count / maxCount) * 100));
        return (
          <div key={row.stage}>
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <span className={`text-[12px] font-medium ${count ? 'text-slate-600' : 'text-slate-400'}`}>
                {STAGE_SHORT[row.stage] || row.label}
              </span>
              <span className={`text-[13px] font-semibold tabular-nums ${count ? 'text-slate-900' : 'text-slate-300'}`}>
                {count}
              </span>
            </div>
            <div className="h-2.5 overflow-hidden rounded-full bg-slate-100">
              <div
                className={`h-full rounded-full ${stageBarClass(row.stage)}`}
                style={{ width: `${width}%` }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}

/**
 * Home dashboard: 14.1 lead volume, win/loss, and live pipeline value, with
 * visits, quotes, job average, charts, and live task/invoice alerts.
 */
export default function Dashboard() {
  const { user } = useAuth();
  const { toast, show } = useToast();
  const [data, setData] = useState(null);
  const [range, setRange] = useState(30);
  const [loadedRange, setLoadedRange] = useState(null);

  useEffect(() => {
    let cancelled = false;
    const { from, to } = isoRange(range);
    api.get(`/dashboard?from=${from}&to=${to}`).then((d) => {
      if (!cancelled) {
        setData(d);
        setLoadedRange(range);
      }
    }).catch((err) => {
      if (cancelled) return;
      show(err.message || 'Could not load dashboard', 'error');
      setData(EMPTY);
      setLoadedRange(range);
    });
    return () => { cancelled = true; };
  }, [range, show]);

  if (!data) {
    return (
      <>
        <PageLoading />
        <Toast {...toast} />
      </>
    );
  }

  let running = 0;
  const trend = (data.leads?.trend || []).map((row) => {
    running += Number(row.leads || 0);
    return {
      day: formatTrendDay(row.day),
      leads: Number(row.leads || 0),
      added: Number(row.leads || 0),
      total: running,
    };
  });
  let customerRunning = 0;
  const customers = data.customers || EMPTY.customers;
  const customerTrend = (customers.trend || []).map((row) => {
    const added = Number(row.customers || 0);
    customerRunning += added;
    return {
      day: formatTrendDay(row.day),
      customers: added,
      added,
      total: customerRunning,
    };
  });
  const customerMix = (customers.byType || [])
    .filter((row) => row.count)
    .map((row) => `${row.count} ${row.type === 'commercial' ? 'commercial' : 'domestic'}`)
    .join(' · ');
  const bySource = [...(data.leads?.bySource || [])].sort((a, b) => b.count - a.count);
  const sourceTotal = bySource.reduce((sum, row) => sum + Number(row.count || 0), 0) || 1;
  const stages = data.customersByStage || [];
  const stageMap = Object.fromEntries(stages.map((row) => [row.stage, row]));
  const maxStageCount = Math.max(1, ...stages.map((row) => Number(row.count || 0)));
  const tasks = data.tasks || { open: 0, overdue: 0 };
  const invoices = data.invoices || { invoiced: 0, paid: 0, outstanding: 0, overdue: 0, overdue_count: 0 };
  const showAlert = tasks.overdue > 0 || invoices.overdue_count > 0;
  const alertBits = [];
  if (tasks.overdue > 0) alertBits.push(`${tasks.overdue} overdue task${tasks.overdue === 1 ? '' : 's'}`);
  if (invoices.overdue_count > 0) {
    alertBits.push(`${invoices.overdue_count} overdue invoice${invoices.overdue_count === 1 ? '' : 's'} (${money(invoices.overdue)})`);
  }
  const rangeHint = `Last ${loadedRange || range} days`;
  const refreshing = loadedRange != null && loadedRange !== range;
  const window = isoRange(loadedRange || range);
  const desk = data.desk || EMPTY.desk;
  const visitsToday = desk.visitsToday || EMPTY.desk.visitsToday;
  const quotesWaiting = desk.quotesWaiting || EMPTY.desk.quotesWaiting;
  const jobsToday = desk.jobsToday || EMPTY.desk.jobsToday;

  return (
    <div className="space-y-6 pb-10">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-[1.85rem] font-semibold leading-tight tracking-tight text-slate-900">
            {timeOfDay()}, <span className="text-brand-500">{greetingName(user?.name)}</span>
          </h1>
          <p className="mt-1 text-sm text-slate-500">A snapshot of the business, then the work that needs someone today.</p>
        </div>
        <ReportRangePills value={range} onChange={setRange} />
      </div>

      <div className={refreshing ? 'space-y-3 opacity-60 transition-opacity' : 'space-y-3 transition-opacity'}>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
          <SnapshotCard label="New leads" value={data.leads?.total ?? 0} sub={rangeHint} to="/inbox" icon={Users} tone="brand" />
          <SnapshotCard label="Site visits" value={data.visits ?? 0} sub={rangeHint} to="/visits" icon={Calendar} tone="sky" />
          <SnapshotCard
            label="Quotes sent"
            value={data.quotesSent ?? 0}
            sub={data.quotesSent ? `${money(data.quotesValue)} · ${rangeHint}` : rangeHint}
            to={`/quotes?sent_from=${window.from}&sent_to=${window.to}`}
            icon={FileText}
            tone="amber"
          />
          <SnapshotCard
            label="Win rate"
            value={data.winRate !== null && data.winRate !== undefined ? `${data.winRate}%` : '-'}
            sub={`${data.won ?? 0} won · ${data.lost ?? 0} lost`}
            to="/pipeline"
            icon={TrendingUp}
            tone="emerald"
          />
          <SnapshotCard
            label="Pipeline value"
            value={money(data.pipelineValue)}
            sub={`${data.pipelineCount ?? 0} active`}
            to="/pipeline"
            icon={Columns3}
            tone="brand"
          />
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <CompactStat
            label="Avg job value"
            value={data.avgJobValue != null ? money(data.avgJobValue) : '-'}
            sub={rangeHint}
            icon={Banknote}
            tone="slate"
          />
          <CompactStat label="Invoiced" value={money(invoices.invoiced)} sub={`${rangeHint} · raised`} to="/invoices" icon={Receipt} tone="violet" />
          <CompactStat label="Paid" value={money(invoices.paid)} sub={`${rangeHint} · received`} to="/invoices" icon={Wallet} tone="emerald" />
          <CompactStat
            label="Outstanding"
            value={money(invoices.outstanding)}
            sub={invoices.overdue_count > 0 ? `${invoices.overdue_count} overdue · ${rangeHint}` : `${rangeHint} · still due`}
            to="/invoices"
            icon={Banknote}
            tone={invoices.overdue_count > 0 ? 'rose' : 'slate'}
          />
        </div>
      </div>

      <div>
        <div className="mb-3">
          <h2 className="text-[15px] font-semibold tracking-tight text-slate-900">Today</h2>
          <p className="mt-0.5 text-sm text-slate-500">Quotes still with customers, visits booked, and jobs on the tools.</p>
        </div>
        <div className="grid items-stretch gap-4 xl:grid-cols-5">
          <DeskPanel
            className="h-full xl:col-span-3"
            title="Quotes waiting"
            hint={quotesWaiting.count ? `${money(quotesWaiting.value)} still with customers` : 'Nothing sent and waiting'}
            to="/quotes"
            action="Quotes"
          >
            {quotesWaiting.items?.length ? (
              <ul>
                {quotesWaiting.items.map((quote) => (
                  <li key={quote.id}>
                    <Link
                      to={quote.customer_id ? leadPath(quote.customer_id, 'quotes', quote.lead_id) : '/quotes'}
                      className="-mx-2 flex items-center gap-3 rounded-xl px-2 py-2.5 transition hover:bg-slate-50"
                    >
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand-50 text-xs font-semibold text-brand-600">
                        {personMark(quote.customer_name || quote.ref)}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold text-slate-800">{quote.customer_name || quote.ref}</span>
                        <span className="block truncate text-xs text-slate-400">{quote.ref}</span>
                      </span>
                      <span className="shrink-0 text-[15px] font-semibold tabular-nums text-slate-900">{money(quote.total)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="flex flex-1 items-center justify-center text-sm text-slate-500">
                <span className="rounded-xl bg-slate-50 px-3 py-2.5">No quotes are waiting on a decision.</span>
              </p>
            )}
          </DeskPanel>

          <div className="flex h-full flex-col gap-4 xl:col-span-2">
            <DeskPanel className="flex-1" title="Visits today" hint={`${visitsToday.count || 0} booked`} to="/visits" action="Diary">
              {visitsToday.items?.length ? (
                <ul>
                  {visitsToday.items.map((visit) => (
                    <li key={visit.id}>
                      <Link
                        to={visit.customer_id ? leadPath(visit.customer_id, 'visits', visit.lead_id) : '/visits'}
                        className="-mx-2 flex items-center gap-3 rounded-xl px-2 py-2.5 transition hover:bg-slate-50"
                      >
                        <span className="w-12 shrink-0 text-xs font-medium tabular-nums text-slate-500">{clockTime(visit.start)}</span>
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-medium text-slate-800">{visit.customer_name || visit.title}</span>
                          <span className="block truncate text-xs text-slate-400">{visit.address || visit.title}</span>
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="flex flex-1 items-center justify-center text-sm text-slate-500">
                  <span className="rounded-xl bg-slate-50 px-3 py-2.5">Nothing booked today.</span>
                </p>
              )}
            </DeskPanel>
            <DeskPanel className="flex-1" title="On the tools" hint={`${jobsToday.count || 0} live jobs`} to="/schedule" action="Schedule">
              {jobsToday.items?.length ? (
                <ul>
                  {jobsToday.items.map((job) => (
                    <li key={job.id}>
                      <Link
                        to={job.customer_id ? leadPath(job.customer_id, 'jobs') : '/jobs'}
                        className="-mx-2 flex items-center gap-3 rounded-xl px-2 py-2.5 transition hover:bg-slate-50"
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium text-slate-800">{job.title}</span>
                          <span className="block truncate text-xs text-slate-400">{job.customer_name}</span>
                        </span>
                        <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${jobPillClass(job.status)}`}>
                          {JOB_STATUS_LABELS[job.status] || job.status}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="flex flex-1 items-center justify-center text-sm text-slate-500">
                  <span className="rounded-xl bg-slate-50 px-3 py-2.5">No crew booked on a live job today.</span>
                </p>
              )}
            </DeskPanel>
          </div>
        </div>
      </div>

      <div>
        <div className="mb-3">
          <h2 className="text-[15px] font-semibold tracking-tight text-slate-900">Work queue</h2>
          <p className="mt-0.5 text-sm text-slate-500">Enquiries, chats, and follow-ups that still need a person.</p>
        </div>
        <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04),0_16px_40px_-24px_rgba(15,23,42,0.35)]">
          <div className={`grid sm:grid-cols-2 ${desk.holidaysPending ? 'xl:grid-cols-5' : 'xl:grid-cols-4'} sm:divide-x sm:divide-y-0 divide-y divide-slate-100`}>
            <QueueLink label="New enquiries" value={desk.newEnquiries || 0} detail="Still in the inbox" to="/inbox" icon={Inbox} />
            <QueueLink
              label="Chats to review"
              value={desk.messagesPending || 0}
              detail={desk.messagesUnread ? `${desk.messagesUnread} unread` : 'WhatsApp, Facebook, email'}
              to="/messages"
              icon={MessageCircle}
            />
            <QueueLink label="Follow-ups due" value={desk.followupsDue || 0} detail="Quote chases ready to send" to="/tasks?when=today" icon={Clock} />
            <QueueLink label="Tasks due today" value={desk.tasksToday || 0} detail="Open work due today" to="/tasks?when=today" icon={CheckSquare} />
            {desk.holidaysPending ? (
              <QueueLink label="Holiday requests" value={desk.holidaysPending} detail="Waiting for a decision" to="/holidays" icon={Palmtree} />
            ) : null}
          </div>
          {(tasks.open > 0 || showAlert) && (
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-slate-100 px-4 py-3 text-sm">
              <p className="text-slate-500">
                <Link to="/tasks" className="font-medium text-slate-700 hover:text-brand-600">
                  {tasks.open} open task{tasks.open === 1 ? '' : 's'}
                </Link>
                {showAlert ? <span> · {alertBits.join(' · ')}</span> : null}
              </p>
              {tasks.overdue > 0 ? (
                <Link to="/tasks?when=overdue" className="inline-flex items-center gap-0.5 font-medium text-slate-500 hover:text-brand-600">
                  View tasks
                  <ChevronRight size={14} />
                </Link>
              ) : (
                <Link to="/invoices" className="inline-flex items-center gap-0.5 font-medium text-slate-500 hover:text-brand-600">
                  View invoices
                  <ChevronRight size={14} />
                </Link>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="grid items-stretch gap-4 xl:grid-cols-5">
        <div className={`flex min-h-[22.5rem] flex-col xl:col-span-3 ${CARD}`}>
          <div className="flex shrink-0 items-start justify-between gap-3">
            <div>
              <h2 className="text-[15px] font-semibold tracking-tight text-slate-900">Leads over time</h2>
              <p className="mt-0.5 text-sm text-slate-500">New leads each day</p>
            </div>
            <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-500">
              {data.leads?.total ?? 0} total
            </span>
          </div>
          {trend.length === 0 ? (
            <p className="flex flex-1 items-center justify-center text-sm text-slate-400">No lead activity in this window.</p>
          ) : (
            <div className="relative mt-4 min-h-[16.5rem] flex-1">
              <div className="absolute inset-0">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={trend} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" vertical={false} />
                    <XAxis
                      dataKey="day"
                      tick={{ fontSize: 11, fill: '#94a3b8' }}
                      axisLine={false}
                      tickLine={false}
                      minTickGap={28}
                      tickMargin={8}
                      height={28}
                    />
                    <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#94a3b8' }} axisLine={false} tickLine={false} width={28} />
                    <Tooltip
                      cursor={{ fill: '#fef2f2' }}
                      content={<ChartTooltip mode="day" noun="lead" />}
                    />
                    <Bar dataKey="leads" fill="#dc1114" radius={[5, 5, 0, 0]} maxBarSize={22} isAnimationActive={false} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}
        </div>

        <div className={`flex min-h-[22.5rem] flex-col xl:col-span-2 ${CARD}`}>
          <div className="shrink-0">
            <h2 className="text-[15px] font-semibold tracking-tight text-slate-900">Leads by source</h2>
            <p className="mt-0.5 text-sm text-slate-500">Where new customers came from</p>
          </div>
          {bySource.length === 0 ? (
            <p className="flex flex-1 items-center justify-center text-sm text-slate-400">No sources in this window.</p>
          ) : (
            <div className="mt-3 flex min-h-0 flex-1 flex-col items-center justify-center gap-5 sm:flex-row sm:gap-8">
              <div className="relative h-52 w-52 shrink-0">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={bySource}
                      dataKey="count"
                      nameKey="source"
                      cx="50%"
                      cy="50%"
                      innerRadius={62}
                      outerRadius={90}
                      startAngle={90}
                      endAngle={-270}
                      paddingAngle={1.5}
                      cornerRadius={4}
                      stroke="#fff"
                      strokeWidth={2}
                      isAnimationActive={false}
                    >
                      {bySource.map((row) => (
                        <Cell key={row.source} fill={SOURCE_COLORS[row.source] || '#94a3b8'} />
                      ))}
                    </Pie>
                    <Tooltip
                      formatter={(value, name) => [`${value}`, sourceLabel(name)]}
                      contentStyle={{ fontSize: 12, borderRadius: 12, border: '1px solid #e2e8f0' }}
                    />
                  </PieChart>
                </ResponsiveContainer>
                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                  <span className="text-[1.75rem] font-semibold tabular-nums leading-none text-slate-900">
                    {bySource.reduce((sum, row) => sum + Number(row.count || 0), 0)}
                  </span>
                  <span className="mt-1 text-[11px] text-slate-400">leads</span>
                </div>
              </div>
              <div className="w-full min-w-0 flex-1 space-y-4">
                {bySource.map((row) => {
                  const pct = Math.round((Number(row.count) / sourceTotal) * 100);
                  const color = SOURCE_COLORS[row.source] || '#94a3b8';
                  return (
                    <div key={row.source}>
                      <div className="flex items-center gap-2.5">
                        <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: color }} />
                        <span className="min-w-0 flex-1 truncate text-sm text-slate-700">{sourceLabel(row.source)}</span>
                        <span className="text-xs tabular-nums text-slate-400">{pct}%</span>
                        <span className="w-7 text-right text-sm font-semibold tabular-nums text-slate-900">{row.count}</span>
                      </div>
                      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-slate-100">
                        <div className="h-full rounded-full" style={{ width: `${Math.max(pct, 6)}%`, background: color }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="grid items-stretch gap-4 xl:grid-cols-2">
        <div className={`flex min-h-[18rem] flex-col ${CARD}`}>
          <div className="flex shrink-0 items-start justify-between gap-3">
            <div>
              <h2 className="text-[15px] font-semibold tracking-tight text-slate-900">Leads each day</h2>
              <p className="mt-0.5 text-sm text-slate-500">New leads opened in this range</p>
            </div>
            <span className="rounded-full bg-brand-50 px-2.5 py-1 text-xs font-medium text-brand-600">
              {data.leads?.total ?? 0} leads
            </span>
          </div>
          {trend.length === 0 ? (
            <p className="flex flex-1 items-center justify-center text-sm text-slate-400">No lead activity in this window.</p>
          ) : (
            <div className="relative mt-4 min-h-[13rem] flex-1">
              <div className="absolute inset-0">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={trend} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" vertical={false} />
                    <XAxis dataKey="day" tick={{ fontSize: 11, fill: '#94a3b8' }} axisLine={false} tickLine={false} minTickGap={28} tickMargin={8} height={28} />
                    <YAxis allowDecimals={false} domain={[0, 'auto']} tick={{ fontSize: 11, fill: '#94a3b8' }} axisLine={false} tickLine={false} width={28} />
                    <Tooltip cursor={{ stroke: '#dc1114', strokeWidth: 1, strokeDasharray: '4 4', strokeOpacity: 0.4 }} content={<ChartTooltip mode="day" noun="lead" />} />
                    <Area type="monotone" dataKey="added" stroke="#dc1114" strokeWidth={2} fill="transparent" dot={false} activeDot={{ r: 4, fill: '#dc1114', stroke: '#fff', strokeWidth: 2 }} isAnimationActive={false} />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}
        </div>

        <div className={`flex min-h-[18rem] flex-col ${CARD}`}>
          <div className="flex shrink-0 items-start justify-between gap-3">
            <div>
              <h2 className="text-[15px] font-semibold tracking-tight text-slate-900">New customers</h2>
              <p className="mt-0.5 text-sm text-slate-500">Customers added in this range</p>
            </div>
            <span className="rounded-full bg-sky-50 px-2.5 py-1 text-xs font-medium text-sky-700">
              {customerMix || `${customers.total || 0} new`}
            </span>
          </div>
          {!customers.total ? (
            <p className="flex flex-1 items-center justify-center text-sm text-slate-400">No new customers in this window.</p>
          ) : (
            <div className="relative mt-4 min-h-[13rem] flex-1">
              <div className="absolute inset-0">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={customerTrend} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                    <defs>
                      <linearGradient id="dashCustomerGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#0284c7" stopOpacity={0.28} />
                        <stop offset="70%" stopColor="#0284c7" stopOpacity={0.05} />
                        <stop offset="100%" stopColor="#0284c7" stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" vertical={false} />
                    <XAxis dataKey="day" tick={{ fontSize: 11, fill: '#94a3b8' }} axisLine={false} tickLine={false} minTickGap={28} tickMargin={8} height={28} />
                    <YAxis allowDecimals={false} domain={[0, 'auto']} tick={{ fontSize: 11, fill: '#94a3b8' }} axisLine={false} tickLine={false} width={28} />
                    <Tooltip cursor={{ stroke: '#0284c7', strokeWidth: 1, strokeDasharray: '4 4', strokeOpacity: 0.4 }} content={<ChartTooltip mode="day" noun="customer" />} />
                    <Area type="monotone" dataKey="added" baseValue={0} stroke="#0284c7" strokeWidth={2} fill="url(#dashCustomerGrad)" dot={false} activeDot={{ r: 4, fill: '#0284c7', stroke: '#fff', strokeWidth: 2 }} isAnimationActive={false} />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className={CARD}>
        <div className="mb-5 flex items-start justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-semibold tracking-tight text-slate-900">Leads by pipeline stage</h2>
            <p className="mt-0.5 text-sm text-slate-500">Live board, every enquiry.</p>
          </div>
          <Link to="/pipeline" className="inline-flex items-center gap-0.5 text-xs font-semibold text-slate-500 hover:text-brand-600">
            Open pipeline
            <ChevronRight size={14} />
          </Link>
        </div>
        {stages.every((row) => !row.count) ? (
          <p className="py-12 text-center text-sm text-slate-400">No leads on the board yet.</p>
        ) : (
          <div className="grid gap-8 sm:grid-cols-2 xl:grid-cols-3 xl:gap-0 xl:divide-x xl:divide-slate-100">
            {PIPELINE_GROUPS.map((group) => (
              <div key={group.title} className="xl:px-6 first:xl:pl-0 last:xl:pr-0">
                <div className="mb-4">
                  <h3 className="text-sm font-semibold text-slate-900">{group.title}</h3>
                  <p className="mt-0.5 text-xs text-slate-400">{group.hint}</p>
                </div>
                <StageBars
                  maxCount={maxStageCount}
                  rows={group.stages.map((stage) => stageMap[stage] || { stage, label: stage, count: 0 })}
                />
              </div>
            ))}
          </div>
        )}
      </div>

      <Toast {...toast} />
    </div>
  );
}
