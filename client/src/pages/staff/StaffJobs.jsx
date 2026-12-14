import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { MapPin, Clock, Calendar, Users, ChevronRight, Briefcase } from 'lucide-react';
import { api, fmtDate } from '../../lib/api';
import { PageLoading, PriorityBadge, StatusBadge, EmptyState } from '../../components/ui.jsx';
import ChatUnreadBadge from '../../components/ChatUnreadBadge.jsx';
import { isOpenJobStatus } from '../../lib/jobStatus';
import { localIsoDate, addIsoDays, datesInRange, parseIsoDate } from '../../lib/schedule';

const OVERDUE_GROUP = '__overdue__';
const CARD_DATE_OPTS = { weekday: 'short', day: 'numeric', month: 'short' };

function cardDateLabel(j, dateKey, today) {
  if (dateKey !== OVERDUE_GROUP) return fmtDate(dateKey, CARD_DATE_OPTS);
  const past = (j.work_dates || []).map(parseIsoDate).filter((day) => day && day < today).sort();
  const days = past.length ? past : [j.start_date].filter(Boolean);
  return days.map((day) => fmtDate(day, CARD_DATE_OPTS)).join(', ');
}

function jobRow(j, dateKey, today) {
  return (
    <Link to={`/staff/jobs/${j.id}`} key={`${dateKey}-${j.id}`} className="card p-4 flex items-center gap-3 active:bg-slate-50">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="font-semibold text-slate-900 truncate">{j.title}</span>
          {j.priority !== 'normal' && <PriorityBadge priority={j.priority} />}
          {dateKey === OVERDUE_GROUP && j.status && <StatusBadge status={j.status} />}
          <ChatUnreadBadge count={j.job_chat_unread} />
        </div>
        <div className="text-sm text-slate-500 mt-1 flex items-center gap-1.5"><Calendar size={13} /> {cardDateLabel(j, dateKey, today)}</div>
        <div className="text-sm text-slate-500 mt-0.5 flex items-center gap-1.5"><MapPin size={13} /> {j.address}</div>
        <div className="text-sm text-slate-500 mt-0.5 flex items-center gap-1.5"><Clock size={13} /> {j.start_time}–{j.end_time}</div>
        {j.crew.length > 1 && <div className="text-xs text-slate-400 mt-0.5 flex items-center gap-1.5"><Users size={12} /> With {j.crew.filter((c) => c).join(', ')}</div>}
      </div>
      <ChevronRight size={18} className="text-slate-300 flex-shrink-0" />
    </Link>
  );
}

export default function StaffJobs() {
  const [jobs, setJobs] = useState(null);

  useEffect(() => {
    const from = localIsoDate();
    const to = addIsoDays(from, 13);
    api.get(`/staff/jobs?from=${from}&to=${to}`).then((d) => setJobs(d.jobs)).catch(() => setJobs([]));
  }, []);

  if (!jobs) return <PageLoading />;

  const today = localIsoDate();
  const tomorrow = addIsoDays(today, 1);
  const windowEnd = addIsoDays(today, 13);

  // Upcoming days stay grouped by crew date. Open jobs from earlier days sit in Still to finish.
  const groups = {};
  for (const j of jobs) {
    const assignedDays = (j.work_dates || []).map(parseIsoDate).filter(Boolean);
    const days = assignedDays.length
      ? assignedDays
      : datesInRange(j.start_date, j.end_date || j.start_date);
    const upcoming = days.filter((date) => date >= today && date <= windowEnd);
    const past = days.filter((date) => date < today);
    const stillOpen = isOpenJobStatus(j.status) && !j.invoice_paid;
    if (past.length && stillOpen) {
      (groups[OVERDUE_GROUP] ||= []).push(j);
    }
    for (const date of upcoming) {
      (groups[date] ||= []).push(j);
    }
  }
  const sortedDates = Object.keys(groups)
    .filter((key) => key !== OVERDUE_GROUP)
    .sort();
  if (groups[OVERDUE_GROUP]) sortedDates.unshift(OVERDUE_GROUP);

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-bold text-slate-900">My Jobs</h1>
        <p className="text-slate-500 text-sm mt-0.5">Still to finish, then the next 2 weeks</p>
      </div>

      {sortedDates.length === 0 ? (
        <EmptyState
          icon={Briefcase}
          title="No jobs scheduled"
          detail="Nothing assigned to you that still needs doing, and nothing in the next two weeks yet."
        />
      ) : (
        sortedDates.map((date) => {
          const dayJobs = groups[date];
          const heading = date === OVERDUE_GROUP
            ? 'Still to finish'
            : date === today ? 'Today' : date === tomorrow ? 'Tomorrow' : fmtDate(date, { weekday: 'long', day: 'numeric', month: 'short' });
          return (
          <div key={date}>
            <div className="text-xs font-semibold text-slate-400 uppercase mb-2 px-1">
              {heading}
            </div>
            <div className="space-y-2">
              {dayJobs.map((j) => jobRow(j, date, today))}
            </div>
          </div>
          );
        })
      )}
    </div>
  );
}
