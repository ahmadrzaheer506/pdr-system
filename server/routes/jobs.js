const express = require('express');
const { literal, Op } = require('sequelize');
const { Job, Customer, Lead, Quote, User, JobMessage, AiProposal, Invoice } = require('../models');
const { sequelize, todayStr, plain } = require('../db');
const { requireAuth, requireOffice, asyncHandler } = require('../auth');
const { parseCreatedRange } = require('../customerSearch');
const { setStage, logActivity, resolveLeadForCustomer, canPromoteToScheduled, syncStageForCreatedJob } = require('../services/pipeline');
const { JOB_STATUSES, canAdvanceJobStatus, canUnscheduleJob, parseJobPriority } = require('../jobStatus');
const skillsLib = require('../skills');
const jobKit = require('../jobKit');
const jobFiles = require('../jobFiles');
const jobVariations = require('../jobVariations');
const jobDays = require('../jobDays');
const crewAvailability = require('../crewAvailability');
const crewNotifications = require('../crewNotifications');
const { safeNotify, notifyJobChatMessage } = require('../notifications');
const { buildContext, validateProposal, proposalConflicts } = require('../services/schedulerEngine');
const ai = require('../integrations/ai');
const assistantClient = require('../services/assistantClient');
const contacts = require('../customerContacts');
const geocode = require('../geocode');
const calendarSync = require('../calendarSync');
const jobLifecycle = require('../jobLifecycle');
const stageGates = require('../stageGates');
const multer = require('multer');

const voiceUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 },
});

const router = express.Router();
router.use(requireAuth, requireOffice);

function mapJob(jobJson, catalogue = []) {
  return {
    ...jobJson,
    required_skills: skillsLib.normaliseJobSkills(
      Array.isArray(jobJson.required_skills) ? jobJson.required_skills : [],
      catalogue,
    ),
    needs_driver: !!jobJson.needs_driver,
  };
}

router.get('/', asyncHandler(async (req, res) => {
  const { from, to, status, q, priority } = req.query;
  const dates = parseCreatedRange(req.query);
  if (dates.error) return res.status(400).json({ error: dates.error });
  const where = {};
  if (from || to) Object.assign(where, jobDays.overlapWhere(from, to));
  if (status && status !== 'ALL') {
    if (!JOB_STATUSES.includes(status)) return res.status(400).json({ error: 'Invalid status' });
    where.status = status;
  }
  if (priority && priority !== 'ALL') {
    const parsed = parseJobPriority(priority);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    where.priority = parsed.value;
  }
  if (dates.range) where.created_at = dates.range;
  const term = q == null ? '' : String(q).trim();
  if (term) {
    const like = `%${term}%`;
    where[Op.or] = [
      { title: { [Op.iLike]: like } },
      { address: { [Op.iLike]: like } },
      { '$Customer.name$': { [Op.iLike]: like } },
      { '$Lead.ref$': { [Op.iLike]: like } },
    ];
  }
  const scheduleRange = Boolean(from || to);
  const rows = await Job.findAll({
    where,
    include: [
      { model: Customer, attributes: ['id', 'name'] },
      { model: Lead, attributes: ['id', 'ref'], required: false },
      { model: Quote, attributes: ['id', 'ref'], required: false },
      { association: 'selectedPhone', attributes: ['id', 'value', 'type'] },
    ],
    order: scheduleRange
      ? [
        [literal('"Job"."start_date" IS NULL'), 'ASC'],
        ['start_date', 'ASC'],
        ['priority', 'ASC'],
      ]
      : [['id', 'DESC']],
    ...(scheduleRange ? {} : { limit: 200 }),
  });
  const catalogue = await skillsLib.listSkillRows();
  const jobs = rows.map((jb) => {
    const o = mapJob(plain(jb), catalogue);
    o.customer_name = o.Customer?.name;
    o.lead_ref = o.Lead?.ref || null;
    o.quote_ref = o.Quote?.ref || null;
    o.phone = o.selectedPhone?.value || null;
    delete o.Customer;
    delete o.Lead;
    delete o.Quote;
    delete o.selectedPhone;
    return o;
  });
  const withCrew = await jobDays.attachDayAssignmentsMany(jobs);
  res.json({
    jobs: withCrew.map((job) => ({
      ...job,
      crew: jobDays.uniqueCrewNames(job.day_assignments).join(', '),
    })),
  });
}));

router.get('/unscheduled', asyncHandler(async (req, res) => {
  const rows = await Job.findAll({
    where: await jobLifecycle.unscheduledWhere(),
    include: [{ model: Customer, attributes: ['name'] }],
    order: [[literal(`CASE "Job"."priority" WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END`), 'ASC'], ['created_at', 'ASC']],
  });
  const catalogue = await skillsLib.listSkillRows();
  res.json({
    jobs: rows.map((jb) => {
      const o = mapJob(plain(jb), catalogue);
      o.customer_name = o.Customer?.name;
      o.customer_address = o.address;
      delete o.Customer;
      return o;
    }),
  });
}));

router.post('/', asyncHandler(async (req, res) => {
  const { customer_id, title, description, address, priority, required_skills, materials, value, start_date, end_date, start_time, end_time, job_type_id } = req.body || {};
  if (!customer_id || !title) return res.status(400).json({ error: 'customer_id and title required' });
  const parsedPriority = parseJobPriority(priority, { fallback: 'normal' });
  if (parsedPriority.error) return res.status(400).json({ error: parsedPriority.error });
  const customer = await Customer.findByPk(customer_id);
  if (!customer) return res.status(404).json({ error: 'Customer not found' });
  let lead = null;
  try {
    lead = await resolveLeadForCustomer(customer_id, req.body?.lead_id);
  } catch (err) {
    return res.status(err.status || 400).json({ error: err.message });
  }
  const picked = await contacts.resolveCustomerContactSelection(customer_id, req.body || {});
  if (picked.error) return res.status(400).json({ error: picked.error });
  const siteAddress = contacts.formatSite(picked.site);
  const catalogue = await skillsLib.listSkillRows();
  let nextSkills = skillsLib.normaliseJobSkills(required_skills, catalogue);
  let nextTypeId = job_type_id ? Number(job_type_id) : null;
  if (nextTypeId) {
    const types = await skillsLib.listJobTypeRows();
    const type = types.find((t) => t.id === nextTypeId);
    if (!type) return res.status(400).json({ error: 'Unknown job type' });
    if (!nextSkills.length) nextSkills = skillsLib.normaliseJobSkills(type.required_skills, catalogue);
  } else {
    nextTypeId = null;
  }
  const created = await Job.create({
    customer_id, lead_id: lead?.id || null, title,
    description: description || null,
    address: address || siteAddress || null,
    priority: parsedPriority.value,
    required_skills: nextSkills,
    job_type_id: nextTypeId,
    needs_driver: !!req.body?.needs_driver,
    materials: materials || null,
    value: value || null,
    start_date: start_date || null,
    end_date: end_date || null,
    start_time: start_time || '08:00',
    end_time: end_time || '16:30',
    status: start_date ? 'SCHEDULED' : 'PENDING',
    site_id: picked.site_id,
    phone_id: picked.phone_id,
    email_id: picked.email_id,
  });
  await logActivity(customer_id, req.user.id, 'job_created', `Job "${title}" created`, 'job', created.id);
  try {
    await syncStageForCreatedJob({
      customer_id,
      lead_id: lead?.id || created.lead_id || null,
      title,
      status: start_date ? 'SCHEDULED' : 'PENDING',
      start_date: start_date || null,
    }, req.user.id);
  } catch (err) {
    console.error('[jobs] could not move lead after creating job', created.id, err.message);
  }
  await geocode.ensureJobSitePoint(created, { refresh: true });
  await calendarSync.syncJob(created.id);
  res.json({ id: created.id });
}));

router.get('/checklist-templates', asyncHandler(async (req, res) => {
  res.json({ templates: await jobKit.listTemplates() });
}));

router.get('/availability', asyncHandler(async (req, res) => {
  const result = await crewAvailability.overlay(req.query.from, req.query.to);
  return jobDays.sendResult(res, result);
}));

router.get('/:id', asyncHandler(async (req, res) => {
  const jb = await Job.findByPk(req.params.id, {
    include: [
      { model: Customer, attributes: ['id', 'name'] },
      { association: 'selectedPhone', attributes: ['id', 'value', 'type'] },
    ],
  });
  if (!jb) return res.status(404).json({ error: 'Job not found' });
  const job = mapJob(plain(jb), await skillsLib.listSkillRows());
  const customer = await contacts.loadCustomerWithContacts(jb.customer_id);
  job.customer_name = job.Customer?.name;
  job.phone = job.selectedPhone?.value || customer?.phone || null;
  job.customer_address = job.address;
  job.sites = customer?.sites || [];
  job.phones = customer?.phones || [];
  job.emails = customer?.emails || [];
  delete job.Customer;
  delete job.selectedPhone;
  Object.assign(job, await jobKit.attachJobKit(job));
  Object.assign(job, await jobFiles.attachJobFiles(job));
  Object.assign(job, await jobVariations.attachJobVariations(job));
  Object.assign(job, await jobDays.attachDayAssignments(job));
  const linked = await Invoice.findOne({ where: { job_id: jb.id }, attributes: ['id', 'ref'] });
  job.invoice_id = linked?.id || null;
  job.invoice_ref = linked?.ref || null;
  const messages = (await JobMessage.findAll({
    where: { job_id: jb.id },
    include: [{ model: User, attributes: ['name', 'color'] }],
    order: [['created_at', 'ASC']],
  })).map((m) => {
    const o = plain(m);
    o.user_name = o.User?.name;
    o.color = o.User?.color;
    delete o.User;
    return o;
  });
  res.json({ job, messages });
}));

router.put('/:id', asyncHandler(async (req, res) => {
  const jb = await Job.findByPk(req.params.id);
  if (!jb) return res.status(404).json({ error: 'Job not found' });
  const fields = ['title', 'description', 'address', 'materials', 'value', 'start_date', 'end_date', 'start_time', 'end_time'];
  const updates = {};
  for (const f of fields) if (req.body[f] !== undefined) updates[f] = req.body[f];
  if (req.body.priority !== undefined) {
    const parsedPriority = parseJobPriority(req.body.priority);
    if (parsedPriority.error) return res.status(400).json({ error: parsedPriority.error });
    if (!parsedPriority.value) return res.status(400).json({ error: 'Priority must be low, normal, high, or urgent' });
    updates.priority = parsedPriority.value;
  }
  if (updates.start_date !== undefined || updates.end_date !== undefined) {
    const dated = jobDays.validateJobDates(
      updates.start_date !== undefined ? updates.start_date : jb.start_date,
      updates.end_date !== undefined ? updates.end_date : jb.end_date,
    );
    if (dated.error) return res.status(dated.status).json({ error: dated.error });
    if (updates.start_date !== undefined) updates.start_date = dated.start;
    if (updates.end_date !== undefined) updates.end_date = dated.end;
  }
  if (req.body.notes !== undefined) updates.notes = jobFiles.normaliseJobNotes(req.body.notes);
  if (req.body.required_skills !== undefined || req.body.job_type_id !== undefined) {
    const catalogue = await skillsLib.listSkillRows();
    if (req.body.job_type_id !== undefined) {
      const typeId = req.body.job_type_id ? Number(req.body.job_type_id) : null;
      if (typeId) {
        const types = await skillsLib.listJobTypeRows();
        const type = types.find((t) => t.id === typeId);
        if (!type) return res.status(400).json({ error: 'Unknown job type' });
        updates.job_type_id = typeId;
        if (req.body.required_skills === undefined) {
          updates.required_skills = skillsLib.normaliseJobSkills(type.required_skills, catalogue);
        }
      } else {
        updates.job_type_id = null;
      }
    }
    if (req.body.required_skills !== undefined) {
      updates.required_skills = skillsLib.normaliseJobSkills(req.body.required_skills, catalogue);
    }
  }
  if (req.body.needs_driver !== undefined) updates.needs_driver = !!req.body.needs_driver;
  if (req.body.site_id !== undefined || req.body.phone_id !== undefined || req.body.email_id !== undefined) {
    const picked = await contacts.resolveCustomerContactSelection(jb.customer_id, {
      site_id: req.body.site_id !== undefined ? req.body.site_id : jb.site_id,
      phone_id: req.body.phone_id !== undefined ? req.body.phone_id : jb.phone_id,
      email_id: req.body.email_id !== undefined ? req.body.email_id : jb.email_id,
    });
    if (picked.error) return res.status(400).json({ error: picked.error });
    updates.site_id = picked.site_id;
    updates.phone_id = picked.phone_id;
    updates.email_id = picked.email_id;
    if (req.body.address === undefined) updates.address = contacts.formatSite(picked.site);
  }
  if (Object.keys(updates).length) await jb.update(updates);
  if (updates.address !== undefined) {
    await jb.reload();
    await geocode.ensureJobSitePoint(jb, { refresh: true });
  }
  if (updates.start_date !== undefined || updates.end_date !== undefined) {
    await jb.reload();
    if (jb.start_date) await jobDays.pruneOutsideRange(jb.id, jb.start_date, jb.end_date || jb.start_date);
  }
  if (req.body.start_date && jb.status === 'PENDING') {
    await jb.update({ status: 'SCHEDULED' });
    const cust = await Customer.findByPk(jb.customer_id, { attributes: ['stage'] });
    const lead = await resolveLeadForCustomer(jb.customer_id, jb.lead_id);
    if (canPromoteToScheduled(lead?.stage || cust?.stage)) {
      await setStage(jb.customer_id, 'SCHEDULED', req.user.id, 'Job dated and scheduled', { leadId: lead?.id || jb.lead_id });
    }
  }
  await logActivity(jb.customer_id, req.user.id, 'job_updated', `Job "${jb.title}" updated`, 'job', jb.id);
  await calendarSync.syncJob(jb.id);
  res.json({ ok: true });
}));

router.put('/:id/status', asyncHandler(async (req, res) => {
  const jb = await Job.findByPk(req.params.id);
  if (!jb) return res.status(404).json({ error: 'Job not found' });
  const { status } = req.body || {};
  if (!JOB_STATUSES.includes(status)) return res.status(400).json({ error: 'Invalid status' });
  if (!canAdvanceJobStatus(jb.status, status)) {
    return res.status(400).json({ error: 'Job status can only move forward' });
  }
  if (status !== jb.status && (status === 'INVOICED' || status === 'PAID')) {
    let gate = { ok: true };
    try {
      gate = await stageGates.evaluateJobStatusMove(jb, status) || { ok: true };
    } catch (err) {
      console.error('Job status gate failed', err);
      gate = { ok: true };
    }
    if (!gate.ok) {
      return res.status(409).json({ error: gate.message, gate });
    }
  }
  await jb.update({ status, completed_at: status === 'COMPLETED' ? new Date() : jb.completed_at });
  const cust = await Customer.findByPk(jb.customer_id, { attributes: ['stage'] });
  const lead = await resolveLeadForCustomer(jb.customer_id, jb.lead_id);
  const stage = lead?.stage || cust?.stage;
  if (status === 'COMPLETED' && cust && !['COMPLETED', 'INVOICED', 'PAID'].includes(stage)) {
    await setStage(jb.customer_id, 'COMPLETED', req.user.id, `Job "${jb.title}" completed`, { leadId: lead?.id || jb.lead_id });
  }
  await jobLifecycle.onJobStatusAdvanced(jb, status, req.user.id);
  await logActivity(jb.customer_id, req.user.id, 'job_status', `Job "${jb.title}" → ${status}`, 'job', jb.id);
  res.json({ ok: true });
}));

/**
 * Pull a scheduled / in-progress job off the board: PENDING again, dates
 * cleared, crew freed, Unscheduled queue. Stepper stays forward-only.
 */
router.post('/:id/unschedule', asyncHandler(async (req, res) => {
  const jb = await Job.findByPk(req.params.id);
  if (!jb) return res.status(404).json({ error: 'Job not found' });
  if (!canUnscheduleJob(jb.status)) {
    return res.status(400).json({ error: 'Only scheduled or in-progress jobs can be unscheduled' });
  }
  const crewByDate = await jobDays.listCrewByDate(jb.id);
  await jobDays.clearAllCrew(jb.id);
  for (const [workDate, previousIds] of crewByDate) {
    await crewNotifications.notifyCrewChange({
      job: jb,
      workDate,
      previousIds,
      nextIds: [],
    });
  }
  await jb.update({ status: 'PENDING', start_date: null, end_date: null });
  const cust = await Customer.findByPk(jb.customer_id, { attributes: ['stage'] });
  const lead = await resolveLeadForCustomer(jb.customer_id, jb.lead_id);
  const stage = lead?.stage || cust?.stage;
  if (stage === 'SCHEDULED' || stage === 'IN_PROGRESS') {
    await setStage(jb.customer_id, 'UNSCHEDULED', req.user.id, `Job "${jb.title}" unscheduled`, {
      leadId: lead?.id || jb.lead_id,
    });
  }
  await logActivity(jb.customer_id, req.user.id, 'job_unscheduled', `Job "${jb.title}" unscheduled`, 'job', jb.id);
  await calendarSync.syncJob(jb.id);
  res.json({ ok: true });
}));

router.post('/:id/materials', asyncHandler(async (req, res) => {
  const jb = await Job.findByPk(req.params.id);
  if (!jb) return res.status(404).json({ error: 'Job not found' });
  const result = await jobKit.addMaterial(jb.id, req.body || {});
  if (!result.error) {
    await logActivity(jb.customer_id, req.user.id, 'job_materials', `Materials added on "${jb.title}"`, 'job', jb.id);
  }
  return jobKit.sendKitResult(res, result);
}));

router.put('/:id/materials/:lineId', asyncHandler(async (req, res) => {
  const jb = await Job.findByPk(req.params.id);
  if (!jb) return res.status(404).json({ error: 'Job not found' });
  return jobKit.sendKitResult(res, await jobKit.updateMaterial(jb.id, req.params.lineId, req.body || {}));
}));

router.delete('/:id/materials/:lineId', asyncHandler(async (req, res) => {
  const jb = await Job.findByPk(req.params.id);
  if (!jb) return res.status(404).json({ error: 'Job not found' });
  const result = await jobKit.removeMaterial(jb.id, req.params.lineId);
  if (!result.error) {
    await logActivity(jb.customer_id, req.user.id, 'job_materials', `Materials line removed on "${jb.title}"`, 'job', jb.id);
  }
  return jobKit.sendKitResult(res, result);
}));

router.post('/:id/checklist/apply', asyncHandler(async (req, res) => {
  const jb = await Job.findByPk(req.params.id);
  if (!jb) return res.status(404).json({ error: 'Job not found' });
  const result = await jobKit.applyChecklistTemplate(jb.id, req.body?.template_id);
  if (!result.error) {
    await logActivity(jb.customer_id, req.user.id, 'job_checklist', `Applied checklist on "${jb.title}"`, 'job', jb.id);
  }
  return jobKit.sendKitResult(res, result);
}));

router.post('/:id/checklist', asyncHandler(async (req, res) => {
  const jb = await Job.findByPk(req.params.id);
  if (!jb) return res.status(404).json({ error: 'Job not found' });
  const result = await jobKit.addChecklistItem(jb.id, req.body || {});
  if (!result.error) {
    await logActivity(jb.customer_id, req.user.id, 'job_checklist', `Checklist item added on "${jb.title}"`, 'job', jb.id);
  }
  return jobKit.sendKitResult(res, result);
}));

router.put('/:id/checklist/:itemId', asyncHandler(async (req, res) => {
  const jb = await Job.findByPk(req.params.id);
  if (!jb) return res.status(404).json({ error: 'Job not found' });
  return jobKit.sendKitResult(res, await jobKit.updateChecklistItem(jb.id, req.params.itemId, req.body || {}));
}));

router.delete('/:id/checklist/:itemId', asyncHandler(async (req, res) => {
  const jb = await Job.findByPk(req.params.id);
  if (!jb) return res.status(404).json({ error: 'Job not found' });
  const result = await jobKit.removeChecklistItem(jb.id, req.params.itemId);
  if (!result.error) {
    await logActivity(jb.customer_id, req.user.id, 'job_checklist', `Checklist item removed on "${jb.title}"`, 'job', jb.id);
  }
  return jobKit.sendKitResult(res, result);
}));

router.post('/:id/files', jobFiles.handleUpload, asyncHandler(async (req, res) => {
  const jb = await Job.findByPk(req.params.id);
  if (!jb) return res.status(404).json({ error: 'Job not found' });
  const result = await jobFiles.addFile(jb.id, req.user.id, req.file, req.body?.stage);
  if (!result.error) {
    await logActivity(jb.customer_id, req.user.id, 'job_file', `File added on "${jb.title}"`, 'job', jb.id);
  }
  return jobFiles.sendResult(res, result);
}));

router.get('/:id/files/:fileId', asyncHandler(async (req, res) => {
  const jb = await Job.findByPk(req.params.id);
  if (!jb) return res.status(404).json({ error: 'Job not found' });
  const row = await jobFiles.getFileRow(jb.id, Number(req.params.fileId));
  if (!row) return res.status(404).json({ error: 'File not found' });
  return jobFiles.sendResult(res, jobFiles.sendStoredFile(res, row, req.query.download === '1'));
}));

router.put('/:id/files/:fileId', asyncHandler(async (req, res) => {
  const jb = await Job.findByPk(req.params.id);
  if (!jb) return res.status(404).json({ error: 'Job not found' });
  return jobFiles.sendResult(res, await jobFiles.updateStage(jb.id, Number(req.params.fileId), req.body?.stage));
}));

router.delete('/:id/files/:fileId', asyncHandler(async (req, res) => {
  const jb = await Job.findByPk(req.params.id);
  if (!jb) return res.status(404).json({ error: 'Job not found' });
  const result = await jobFiles.removeFile(jb.id, Number(req.params.fileId));
  if (!result.error) {
    await logActivity(jb.customer_id, req.user.id, 'job_file', `File removed on "${jb.title}"`, 'job', jb.id);
  }
  return jobFiles.sendResult(res, result);
}));

router.post('/:id/variations', asyncHandler(async (req, res) => {
  const jb = await Job.findByPk(req.params.id);
  if (!jb) return res.status(404).json({ error: 'Job not found' });
  const result = await jobVariations.addVariation(jb.id, req.body || {});
  if (!result.error) {
    await logActivity(jb.customer_id, req.user.id, 'job_variation', `Variation added on "${jb.title}"`, 'job', jb.id);
  }
  return jobVariations.sendResult(res, result);
}));

router.put('/:id/variations/:lineId', asyncHandler(async (req, res) => {
  const jb = await Job.findByPk(req.params.id);
  if (!jb) return res.status(404).json({ error: 'Job not found' });
  return jobVariations.sendResult(res, await jobVariations.updateVariation(jb.id, Number(req.params.lineId), req.body || {}));
}));

router.delete('/:id/variations/:lineId', asyncHandler(async (req, res) => {
  const jb = await Job.findByPk(req.params.id);
  if (!jb) return res.status(404).json({ error: 'Job not found' });
  const result = await jobVariations.removeVariation(jb.id, Number(req.params.lineId));
  if (!result.error) {
    await logActivity(jb.customer_id, req.user.id, 'job_variation', `Variation removed on "${jb.title}"`, 'job', jb.id);
  }
  return jobVariations.sendResult(res, result);
}));

router.put('/:id/assignments', asyncHandler(async (req, res) => {
  const jb = await Job.findByPk(req.params.id);
  if (!jb) return res.status(404).json({ error: 'Job not found' });
  const days = jobDays.parseAssignmentDays(req.body);
  if (jobDays.parseIsoDate(jb.start_date)) {
    const conflicts = [];
    for (const day of days) {
      const rows = await crewAvailability.assignmentConflicts(jb, day, req.body?.user_ids);
      conflicts.push(...rows);
    }
    if (conflicts.length && !req.body?.confirm_conflicts) {
      return res.status(409).json({
        error: 'Some of this crew are on holiday or already booked',
        needs_confirm: true,
        conflicts,
      });
    }
  }
  if (!days.length) {
    const result = await jobDays.setDayCrew(jb, req.body?.work_date, req.body?.user_ids);
    if (!result.error) await calendarSync.syncJob(jb.id);
    return jobDays.sendResult(res, result);
  }
  let result = null;
  for (const day of days) {
    result = await jobDays.setDayCrew(jb, day, req.body?.user_ids);
    if (result.error) return jobDays.sendResult(res, result);
    await crewNotifications.notifyCrewChange({
      job: jb,
      workDate: result.work_date,
      previousIds: result.previous_user_ids,
      nextIds: result.user_ids,
    });
  }
  result.work_dates = days;
  result.warnings = await crewAvailability.assignmentWarnings(jb, result.work_date, result.user_ids);
  await logActivity(jb.customer_id, req.user.id, 'job_assigned', `Crew updated for "${jb.title}" on ${days.join(', ')} (${result.user_ids.length} assigned)`, 'job', jb.id);
  await calendarSync.syncJob(jb.id);
  return jobDays.sendResult(res, result);
}));

router.get('/:id/messages', asyncHandler(async (req, res) => {
  const jb = await Job.findByPk(req.params.id, { attributes: ['id'] });
  if (!jb) return res.status(404).json({ error: 'Job not found' });
  const messages = (await JobMessage.findAll({
    where: { job_id: jb.id },
    include: [{ model: User, attributes: ['name', 'color'] }],
    order: [['created_at', 'ASC']],
  })).map((m) => {
    const o = plain(m);
    o.user_name = o.User?.name;
    o.color = o.User?.color;
    delete o.User;
    return o;
  });
  res.json({ messages });
}));

router.post('/:id/messages', asyncHandler(async (req, res) => {
  const jb = await Job.findByPk(req.params.id);
  if (!jb) return res.status(404).json({ error: 'Job not found' });
  const { body } = req.body || {};
  if (!body) return res.status(400).json({ error: 'body required' });
  const created = await JobMessage.create({ job_id: jb.id, user_id: req.user.id, body });
  await safeNotify(() => notifyJobChatMessage({
    job: jb,
    messageId: created.id,
    body,
    senderName: req.user.name,
    excludeId: req.user.id,
  }));
  res.json({ id: created.id });
}));

router.get('/ai/context/:date', asyncHandler(async (req, res) => {
  res.json(await buildContext(req.params.date));
}));

router.post('/ai/transcribe', (req, res, next) => {
  voiceUpload.single('file')(req, res, (err) => {
    if (err) return res.status(400).json({ error: 'Could not read the recording' });
    next();
  });
}, asyncHandler(async (req, res) => {
  if (!req.file?.buffer?.length) return res.status(400).json({ error: 'Recording is empty' });
  try {
    const result = await ai.transcribe(req.file.buffer, req.file.mimetype || 'audio/webm');
    res.json(result);
  } catch (err) {
    res.status(502).json({ error: err.message || 'Voice transcription failed' });
  }
}));

function schedulingContext(context, quotesById) {
  return {
    staff: (context.staff || []).map((person) => ({
      id: person.id,
      name: person.name,
      role: 'STAFF',
      active: true,
      is_driver: !!person.is_driver,
      skills: person.skills || [],
    })),
    jobs: (context.unscheduledJobs || []).map((job) => {
      const quote = quotesById.get(job.quote_id) || {};
      const lines = Array.isArray(quote.items) ? quote.items : [];
      return {
        id: job.id,
        title: job.title,
        description: job.description || '',
        job_type: job.job_type || null,
        priority: job.priority,
        needs_driver: job.needs_driver !== false,
        required_skills: job.required_skills || [],
        duration_estimate: quote.duration_estimate || '',
        quote_text: lines.map((line) => line.description).filter(Boolean).join(' '),
        created_at: job.created_at,
      };
    }),
    holidays: (context.staff || []).filter((person) => person.on_holiday).map((person) => ({
      user_id: person.id,
      start_date: context.forDate,
      end_date: context.forDate,
    })),
    busy: (context.staff || []).flatMap((person) => (person.busy_on || []).map((jobId) => ({
      user_id: person.id,
      work_date: context.forDate,
      job_id: jobId,
    }))),
    catalogue: (context.catalogue || []).map((skill) => ({ id: skill.id, name: skill.name })),
  };
}

function assignmentsFromJobs(jobs) {
  return (jobs || []).map((job) => {
    const option = (job.options || [])[0];
    if (!option || !(option.user_ids || []).length) return null;
    return {
      job_id: job.id,
      user_ids: option.user_ids,
      start_time: '08:00',
      end_time: '16:30',
      note: option.why || null,
      work_date: option.date,
    };
  }).filter(Boolean);
}

router.post('/ai/propose', asyncHandler(async (req, res) => {
  const { date, transcript } = req.body || {};
  const forDate = date || todayStr();
  if (forDate < todayStr()) {
    return res.status(400).json({ error: 'Cannot schedule for a date in the past' });
  }
  const context = await buildContext(forDate);
  if (!context.unscheduledJobs.length) {
    return res.json({ provider: 'none', assignments: [], unassigned: [], warnings: [], errors: [], summary: 'No unscheduled jobs waiting - nothing to propose.' });
  }
  try {
    const quoteIds = context.unscheduledJobs.map((job) => job.quote_id).filter(Boolean);
    const quotes = quoteIds.length
      ? await Quote.findAll({ where: { id: quoteIds }, attributes: ['id', 'duration_estimate', 'items'] })
      : [];
    const quotesById = new Map(quotes.map((quote) => [quote.id, plain(quote)]));
    let notice = null;
    let provider = 'builtin';
    let proposal;
    const remote = await assistantClient.proposeSchedule({
      command: transcript || '',
      from: forDate,
      to: forDate,
      context: schedulingContext(context, quotesById),
    });
    if (remote && Array.isArray(remote.jobs)) {
      provider = 'assistant';
      proposal = {
        assignments: assignmentsFromJobs(remote.jobs),
        unassigned: remote.jobs.filter((job) => !(job.options || []).length).map((job) => ({
          job_id: job.id,
          reason: (job.flags || []).join(', ') || 'No crew available',
        })),
        summary: remote.summary,
        jobs: remote.jobs,
      };
    } else {
      const local = await ai.proposeSchedule(context, transcript || '');
      provider = local.provider;
      proposal = local.proposal;
      if (assistantClient.configured()) {
        notice = 'The assistant was unavailable, so this is the built-in scheduler.';
      }
    }
    const validated = validateProposal(proposal, context);
    const created = await AiProposal.create({
      for_date: forDate,
      transcript: transcript || null,
      provider,
      proposal: { ...proposal, suggested: proposal.jobs || proposal.assignments, assignments: validated.assignments },
      warnings: [...validated.warnings, ...validated.errors],
      created_by: req.user.id,
    });
    res.json({
      proposal_id: created.id,
      provider,
      for_date: forDate,
      assignments: validated.assignments,
      unassigned: proposal.unassigned || [],
      warnings: validated.warnings,
      errors: validated.errors,
      summary: proposal.summary,
      jobs: proposal.jobs || [],
      notice,
      context,
    });
  } catch (err) {
    res.status(500).json({ error: `Scheduling assistant failed: ${err.message}` });
  }
}));

router.post('/ai/approve', asyncHandler(async (req, res) => {
  const { proposal_id, assignments = [], confirm_conflicts } = req.body || {};
  const context = await buildContext(req.body.date || todayStr());
  const conflicts = proposalConflicts(assignments, context);
  if (conflicts.length && !confirm_conflicts) {
    return res.status(409).json({
      error: 'Some of this crew are on holiday or already booked',
      needs_confirm: true,
      conflicts,
    });
  }
  const { assignments: clean, errors } = validateProposal({ assignments }, context, {
    allowConflicts: !!confirm_conflicts,
  });
  if (errors.length) return res.status(400).json({ error: 'Some assignments failed validation', errors });

  for (const a of clean) {
    const day = a.work_date || context.forDate;
    if (day === context.forDate) continue;
    const blockers = await crewAvailability.holidayBlockers(day, a.user_ids);
    const booked = await crewAvailability.assignmentConflicts({ id: a.job_id }, day, a.user_ids);
    const extra = [...blockers, ...booked];
    if (extra.length && !confirm_conflicts) {
      return res.status(409).json({
        error: 'Some of this crew are on holiday or already booked',
        needs_confirm: true,
        conflicts: extra,
      });
    }
  }

  await sequelize.transaction(async (t) => {
    for (const a of clean) {
      const day = a.work_date || context.forDate;
      const job = await Job.findByPk(a.job_id, { transaction: t });
      await job.update({
        status: 'SCHEDULED',
        start_date: job.start_date || day,
        end_date: job.end_date || a.end_date || day,
        start_time: a.start_time || '08:00',
        end_time: a.end_time || '16:30',
      }, { transaction: t });
      await job.reload({ transaction: t });
      const dayResult = await jobDays.setDayCrew(job, day, a.user_ids, t);
      if (dayResult.error) throw new Error(dayResult.error);
      await crewNotifications.notifyCrewChange({
        job,
        workDate: dayResult.work_date,
        previousIds: dayResult.previous_user_ids,
        nextIds: dayResult.user_ids,
        transaction: t,
      });
      const cust = await Customer.findByPk(job.customer_id, { attributes: ['stage'], transaction: t });
      const lead = await resolveLeadForCustomer(job.customer_id, job.lead_id);
      if (canPromoteToScheduled(lead?.stage || cust?.stage)) {
        await setStage(job.customer_id, 'SCHEDULED', req.user.id, 'Scheduled via AI assistant', { leadId: lead?.id || job.lead_id });
      }
      await logActivity(job.customer_id, req.user.id, 'job_scheduled', `"${job.title}" scheduled via AI assistant for ${day}`, 'job', a.job_id);
    }
  });

  if (proposal_id) {
    const existing = await AiProposal.findByPk(proposal_id);
    const previous = existing && existing.proposal ? existing.proposal : {};
    await AiProposal.update(
      {
        status: 'approved',
        approved_at: new Date(),
        proposal: {
          ...previous,
          suggested: previous.suggested || previous.jobs || previous.assignments,
          chosen: clean,
          assignments: clean,
        },
      },
      { where: { id: proposal_id } },
    );
  }
  await Promise.all(clean.map((a) => calendarSync.syncJob(a.job_id)));
  res.json({ ok: true, scheduled: clean.length });
}));

router.get('/ai/proposals', asyncHandler(async (req, res) => {
  const rows = await AiProposal.findAll({ order: [['id', 'DESC']], limit: 30 });
  res.json({ proposals: plain(rows) });
}));

module.exports = router;
