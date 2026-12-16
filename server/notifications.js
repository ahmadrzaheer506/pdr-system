'use strict';

/**
 * In-app notification centre (requirement 13.1) plus per-user opt-in (13.2).
 * Email goes only to field staff on crew add/remove, and only when they opt in.
 * Office events stay in-app. Unread badge is the 13.1 count (no extra endpoint).
 */
const { Op } = require('sequelize');
const { Notification, User, JobDayAssignment } = require('./models');
const { todayStr } = require('./db');
const { ROLES } = require('./roles');
const email = require('./integrations/email');
const { EMAIL_KINDS, wantsInApp, wantsEmail } = require('./notificationPrefs');
const { stripStaffFinancialText } = require('./staffView');

const KINDS = Object.freeze([
  'crew_added',
  'crew_removed',
  'new_enquiry',
  'quote_accepted',
  'visit_booked',
  'invoice_overdue',
  'task_reminder',
  'holiday_submitted',
  'holiday_approved',
  'holiday_declined',
  'team_chat',
  'whatsapp_message',
  'job_chat',
  'job_update',
  'whatsapp_alert',
]);

const KIND_TITLES = Object.freeze({
  crew_added: 'Assigned to a job',
  crew_removed: 'Taken off a job',
  new_enquiry: 'New enquiry',
  quote_accepted: 'Quote accepted',
  visit_booked: 'Site visit booked',
  invoice_overdue: 'Invoice overdue',
  task_reminder: 'Task reminder',
  holiday_submitted: 'Holiday request',
  holiday_approved: 'Holiday approved',
  holiday_declined: 'Holiday declined',
  team_chat: 'Team Chat',
  whatsapp_message: 'New message',
  job_chat: 'Job Chat',
  job_update: 'Job update',
  whatsapp_alert: 'WhatsApp account warning',
});

function titleFor(kind) {
  return KIND_TITLES[kind] || 'Notification';
}

/**
 * @param {string} role
 * @param {{ kind: string, job_id?: number, entity_type?: string, entity_id?: number, work_date?: string }} row
 */
function hrefFor(row, role) {
  const staff = role === ROLES.STAFF;
  switch (row.kind) {
    case 'crew_added':
    case 'crew_removed':
      return staff && row.job_id ? `/staff/jobs/${row.job_id}` : '/schedule';
    case 'new_enquiry':
      return '/inbox';
    case 'whatsapp_message':
      return row.entity_id ? `/messages?thread=${row.entity_id}` : '/messages';
    case 'whatsapp_alert':
      return staff ? null : '/settings?tab=integrations';
    case 'quote_accepted':
      return row.entity_type === 'customer' && row.entity_id
        ? `/leads/${row.entity_id}`
        : '/customers';
    case 'visit_booked':
      if (staff && row.entity_type === 'appointment' && row.entity_id) {
        return `/staff/visits/${row.entity_id}`;
      }
      return row.entity_type === 'customer' && row.entity_id
        ? `/leads/${row.entity_id}`
        : '/customers';
    case 'invoice_overdue':
      return '/invoices';
    case 'task_reminder': {
      if (row.entity_id == null) return staff ? '/staff/tasks' : '/tasks';
      const today = todayStr();
      const day = row.work_date ? String(row.work_date).slice(0, 10) : '';
      let when = 'ALL';
      if (day && day < today) when = 'overdue';
      else if (day && day === today) when = 'today';
      else if (day) when = 'due';
      const params = new URLSearchParams();
      if (when !== 'ALL') params.set('when', when);
      params.set('task', String(row.entity_id));
      return `${staff ? '/staff/tasks' : '/tasks'}?${params.toString()}`;
    }
    case 'holiday_submitted':
      return '/holidays';
    case 'holiday_approved':
    case 'holiday_declined':
      return '/staff/holidays';
    case 'team_chat':
      return staff ? '/staff/chat' : '/chat';
    case 'job_chat':
      if (!row.job_id) return staff ? '/staff' : '/jobs';
      return staff ? `/staff/jobs/${row.job_id}#job-chat` : `/jobs?job=${row.job_id}&chat=1`;
    case 'job_update':
      if (!row.job_id) return staff ? '/staff' : '/jobs';
      return staff ? `/staff/jobs/${row.job_id}` : `/jobs?job=${row.job_id}`;
    default:
      return null;
  }
}

function serialize(row, role) {
  const o = typeof row.toJSON === 'function' ? row.toJSON() : { ...row };
  const staff = role === ROLES.STAFF;
  return {
    id: o.id,
    kind: o.kind,
    title: titleFor(o.kind),
    message: staff ? stripStaffFinancialText(o.message) : o.message,
    job_id: o.job_id || null,
    work_date: o.work_date || null,
    entity_type: o.entity_type || null,
    entity_id: o.entity_id || null,
    read_at: o.read_at || null,
    created_at: o.created_at,
    href: hrefFor(o, role),
  };
}

async function officeUserIds({ excludeId } = {}) {
  const rows = await User.findAll({
    where: { active: true, role: { [Op.in]: [ROLES.ADMIN, ROLES.OFFICE] } },
    attributes: ['id'],
  });
  return rows.map((r) => r.id).filter((id) => id !== excludeId);
}

async function emailCrewRows(rows, byId) {
  try {
    const crew = rows.filter((r) => EMAIL_KINDS.includes(r.kind));
    if (!crew.length) return;
    await Promise.all(crew.map(async (row) => {
      const user = byId[row.user_id];
      if (!user || !user.email || !wantsEmail(user.notification_prefs, row.kind, user.role)) return;
      try {
        await email.send(user.email, titleFor(row.kind), row.message);
      } catch (err) {
        console.error('[notify] crew email failed', err.message);
      }
    }));
  } catch (err) {
    console.error('[notify] crew email failed', err.message);
  }
}

/**
 * @param {Array<{ user_id: number, kind: string, message: string, job_id?: number, work_date?: string, entity_type?: string, entity_id?: number }>} rows
 * @param {{ transaction?: import('sequelize').Transaction, dedupe?: boolean }} [opts]
 */
async function createNotifications(rows, { transaction, dedupe = false } = {}) {
  const prepared = [];
  for (const row of rows || []) {
    if (!KINDS.includes(row.kind) || !row.user_id || !row.message) continue;
    prepared.push({
      user_id: row.user_id,
      kind: row.kind,
      message: row.message,
      job_id: row.job_id || null,
      work_date: row.work_date || null,
      entity_type: row.entity_type || null,
      entity_id: row.entity_id || null,
    });
  }
  if (!prepared.length) return [];

  const users = await User.findAll({
    where: { id: { [Op.in]: [...new Set(prepared.map((r) => r.user_id))] } },
    attributes: ['id', 'email', 'role', 'name', 'notification_prefs'],
    transaction,
  });
  const byId = Object.fromEntries(users.map((u) => [u.id, u]));

  const optedIn = prepared.filter((row) => {
    const user = byId[row.user_id];
    return user && wantsInApp(user.notification_prefs, row.kind, user.role);
  });

  let toCreate = optedIn;
  if (dedupe) {
    toCreate = [];
    for (const row of optedIn) {
      if (row.entity_id == null || !row.entity_type) {
        toCreate.push(row);
        continue;
      }
      const existing = await Notification.findOne({
        where: {
          user_id: row.user_id,
          kind: row.kind,
          entity_type: row.entity_type,
          entity_id: row.entity_id,
        },
        transaction,
      });
      if (!existing) toCreate.push(row);
    }
  }
  if (toCreate.length) await Notification.bulkCreate(toCreate, { transaction });
  await emailCrewRows(prepared, byId);
  return toCreate;
}

async function notifyUsers(userIds, fields, opts = {}) {
  const ids = [...new Set((userIds || []).filter((id) => Number.isInteger(id) && id > 0))];
  return createNotifications(ids.map((user_id) => ({ ...fields, user_id })), opts);
}

async function notifyOffice(fields, { excludeId, ...opts } = {}) {
  const ids = await officeUserIds({ excludeId });
  return notifyUsers(ids, fields, opts);
}

async function safeNotify(work) {
  try {
    return await work();
  } catch (err) {
    console.error('[notify]', err.message);
    return [];
  }
}

function chatPreview(body) {
  const text = String(body || '').trim();
  if (!text) return '';
  return text.length > 140 ? `${text.slice(0, 137)}...` : text;
}

function actorFirstName(name) {
  const who = String(name || '').trim().split(/\s+/)[0];
  return who || 'Someone';
}

/**
 * Office plus assigned crew, never the actor. Used for Job Chat and job updates.
 */
async function jobTeamUserIds(jobId, excludeId) {
  const officeIds = await officeUserIds({ excludeId });
  let crewIds = [];
  try {
    const slots = await JobDayAssignment.findAll({
      where: { job_id: jobId },
      attributes: ['user_id'],
    });
    crewIds = [...new Set(
      slots.map((row) => Number(row.user_id)).filter((id) => Number.isInteger(id) && id > 0 && id !== excludeId),
    )];
  } catch (err) {
    console.error('[notify] job crew lookup failed', err.message);
  }
  return [...new Set([...officeIds, ...crewIds])];
}

/**
 * Office always hears Job Chat from the lads. Assigned crew hear office
 * (and each other). The sender is never notified of their own message.
 */
async function notifyJobChatMessage({ job, messageId, body, senderName, excludeId }) {
  if (!job || !job.id) return [];
  const preview = chatPreview(body);
  if (!preview) return [];
  const who = actorFirstName(senderName);
  const jobTitle = job.title || 'a job';
  return notifyUsers(await jobTeamUserIds(job.id, excludeId), {
    kind: 'job_chat',
    message: `${who} on ${jobTitle}: ${preview}`,
    job_id: job.id,
    entity_type: 'job_message',
    entity_id: messageId || null,
  });
}

/**
 * Internal notes, site photos, checklist, variations, and date changes on a job.
 * Same audience as Job Chat. Does not cover skills or materials.
 */
async function notifyJobUpdate({ job, excludeId, message, entity_type, entity_id }) {
  if (!job || !job.id) return [];
  const text = String(message || '').trim();
  if (!text) return [];
  return notifyUsers(await jobTeamUserIds(job.id, excludeId), {
    kind: 'job_update',
    message: text,
    job_id: job.id,
    entity_type: entity_type || 'job',
    entity_id: entity_id || job.id,
  });
}

async function markJobChatRead(userId, jobId) {
  const uid = Number(userId);
  const jid = Number(jobId);
  if (!Number.isInteger(uid) || uid <= 0 || !Number.isInteger(jid) || jid <= 0) return 0;
  try {
    const [n] = await Notification.update(
      { read_at: new Date() },
      { where: { user_id: uid, kind: 'job_chat', job_id: jid, read_at: null } },
    );
    return n || 0;
  } catch (err) {
    console.error('[notify] mark job chat read', err.message);
    return 0;
  }
}

async function markJobUpdatesRead(userId, jobId) {
  const uid = Number(userId);
  const jid = Number(jobId);
  if (!Number.isInteger(uid) || uid <= 0 || !Number.isInteger(jid) || jid <= 0) return 0;
  try {
    const [n] = await Notification.update(
      { read_at: new Date() },
      { where: { user_id: uid, kind: 'job_update', job_id: jid, read_at: null } },
    );
    return n || 0;
  } catch (err) {
    console.error('[notify] mark job update read', err.message);
    return 0;
  }
}

/**
 * Unread Job Chat counts for the signed-in user, keyed by job id.
 * Used on job lists so office and crew can see which jobs have new messages.
 */
async function unreadJobChatCounts(userId, jobIds) {
  const uid = Number(userId);
  const ids = [...new Set((Array.isArray(jobIds) ? jobIds : [])
    .map(Number)
    .filter((id) => Number.isInteger(id) && id > 0))];
  const counts = new Map();
  if (!Number.isInteger(uid) || uid <= 0 || !ids.length) return counts;
  try {
    const rows = await Notification.findAll({
      where: {
        user_id: uid,
        kind: 'job_chat',
        job_id: { [Op.in]: ids },
        read_at: null,
      },
      attributes: ['job_id'],
    });
    for (const row of rows) {
      const jid = Number(row.job_id);
      if (!Number.isInteger(jid) || jid <= 0) continue;
      counts.set(jid, (counts.get(jid) || 0) + 1);
    }
  } catch (err) {
    console.error('[notify] unread job chat counts', err.message);
  }
  return counts;
}

module.exports = {
  KINDS,
  KIND_TITLES,
  EMAIL_KINDS,
  titleFor,
  hrefFor,
  serialize,
  officeUserIds,
  createNotifications,
  notifyUsers,
  notifyOffice,
  safeNotify,
  notifyJobChatMessage,
  notifyJobUpdate,
  actorFirstName,
  chatPreview,
  markJobChatRead,
  markJobUpdatesRead,
  unreadJobChatCounts,
};
