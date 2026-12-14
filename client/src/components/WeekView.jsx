import React from 'react';
import { Avatar, PriorityBadge, HoverTooltip, avatarUrl } from './ui.jsx';
import ChatUnreadBadge from './ChatUnreadBadge.jsx';
import {
  startOfWeekMonday, localIsoDate, jobOnDate, crewForDate,
  holidaysOnDate, bookingsFromJobs, staffDayFlags, crewConflictLabel, jobConflictCaption,
} from '../lib/schedule';
import { missingRequiredSkills, crewHasDriver } from '../lib/skills';
import { CrewFitNotes } from './CrewChips.jsx';

function jobCardHoverText(job) {
  return [job?.title, job?.customer_name].map((part) => String(part || '').trim()).filter(Boolean).join('\n');
}

export function JobChip({ job, dateIso, onJobClick, holidays = [], bookings = [] }) {
  const crew = crewForDate(job, dateIso);
  const crewIds = crew.map((c) => c.user_id);
  const missingSkills = missingRequiredSkills(crew, crewIds, job.required_skills);
  const hasDriver = crewHasDriver(crew, crewIds);
  const conflictNote = jobConflictCaption(crew, { holidays, bookings, iso: dateIso, excludeJobId: job.id });
  return (
    <HoverTooltip text={jobCardHoverText(job)} className="block w-full min-w-0">
      <button type="button" onClick={() => onJobClick?.(job.id, dateIso)} className="block w-full min-w-0 overflow-hidden text-left bg-slate-100 hover:bg-slate-200 rounded-md px-2 py-1.5 transition-colors">
      <div className="flex items-center gap-1">
        <div className="min-w-0 flex-1 truncate text-xs font-medium text-slate-800">{job.title}</div>
        <ChatUnreadBadge count={job.job_chat_unread} size="sm" />
      </div>
      <div className="text-[10px] text-slate-500 truncate">{job.customer_name}</div>
      {job.priority !== 'normal' ? (
        <div className="mt-1 flex justify-end">
          <PriorityBadge priority={job.priority} />
        </div>
      ) : null}
      {crew.length > 0 ? (
        <div className="mt-1.5">
          <p className="text-[9px] font-semibold uppercase tracking-wide text-slate-400">Assignees</p>
          <div className="mt-0.5 flex flex-wrap items-center gap-1">
            {crew.map((c) => {
              const flags = staffDayFlags({
                holidays, bookings, userId: c.user_id, iso: dateIso, excludeJobId: job.id,
              });
              const conflict = crewConflictLabel(flags);
              return (
                <span
                  key={c.user_id}
                  className={`relative rounded-full ${conflict ? 'ring-2 ring-amber-400' : ''}`}
                  title={conflict ? `${c.name} - ${conflict}` : c.name}
                >
                  <Avatar
                    name={c.name}
                    color={c.color}
                    size={6}
                    src={avatarUrl({ id: c.user_id, avatar_file: c.avatar_file })}
                  />
                </span>
              );
            })}
          </div>
        </div>
      ) : null}
      {conflictNote && (
        <div className="text-[10px] text-amber-700 mt-1">{conflictNote}</div>
      )}
      <CrewFitNotes missingSkills={missingSkills} needsDriver={!!job.needs_driver} hasDriver={hasDriver} />
    </button>
    </HoverTooltip>
  );
}

export default function WeekView({ anchorDate, selectedIso, jobs, holidays, onJobClick, onDayClick }) {
  const monday = startOfWeekMonday(anchorDate);
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(monday);
    d.setDate(d.getDate() + i);
    return d;
  });
  const today = localIsoDate();
  const selected = selectedIso || '';

  return (
    <div className="-mx-1 overflow-x-auto overscroll-x-contain pb-1" data-testid="week-view-scroller">
      <div className="grid w-full min-w-[52rem] grid-cols-7 items-start gap-2 lg:min-w-0">
      {days.map((d) => {
        const dISO = localIsoDate(d);
        const isToday = dISO === today;
        const isSelected = selected && dISO === selected;
        const dayJobs = (jobs || []).filter((j) => jobOnDate(j, dISO));
        const dayHolidays = holidaysOnDate(holidays, dISO);
        const dayBookings = bookingsFromJobs(jobs, dISO);
        const heading = d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric' });
        const columnClass = isSelected
          ? 'border-brand-400 bg-brand-50/50 ring-1 ring-brand-200'
          : isToday
            ? 'border-brand-300 bg-brand-50/40'
            : 'border-slate-200 bg-white';
        return (
          <div
            key={dISO}
            className={`flex min-h-[12rem] min-w-0 flex-col rounded-lg border p-2 ${columnClass}`}
          >
            <button
              type="button"
              onClick={() => onDayClick?.(dISO)}
              aria-label={`Open ${heading}`}
              aria-current={isSelected ? 'date' : undefined}
              className={`mb-1.5 w-full shrink-0 truncate rounded px-0.5 py-0.5 text-left text-xs font-semibold whitespace-nowrap hover:bg-white/80 ${isSelected || isToday ? 'text-brand-600' : 'text-slate-500'}`}
            >
              {heading}
            </button>
            <div
              role="region"
              aria-label={`Jobs on ${heading}`}
              className="min-h-[9.5rem] space-y-1.5 overflow-y-auto max-h-[28rem] overscroll-contain pr-0.5"
            >
              {dayJobs.map((j) => (
                <JobChip
                  key={j.id}
                  job={j}
                  dateIso={dISO}
                  onJobClick={onJobClick}
                  holidays={holidays}
                  bookings={dayBookings}
                />
              ))}
              {dayHolidays.map((h) => (
                <div key={h.id} className="text-[10px] bg-amber-50 text-amber-700 rounded px-2 py-1">🏖 {(h.user_name || '').split(' ')[0]} off</div>
              ))}
              {dayJobs.length === 0 && dayHolidays.length === 0 && (
                <div className="flex min-h-[8.5rem] items-center justify-center text-[11px] text-slate-300">No data found</div>
              )}
            </div>
          </div>
        );
      })}
      </div>
    </div>
  );
}
