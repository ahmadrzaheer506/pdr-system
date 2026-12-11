const express = require('express');
const { requireAuth, requireOffice, asyncHandler } = require('../auth');
const inbox = require('../services/whatsappInbox');
const registry = require('../integrations/registry');

const router = express.Router();
router.use(requireAuth, requireOffice);

router.get('/threads', asyncHandler(async (req, res) => {
  const status = String(req.query.status || 'pending').trim().toLowerCase();
  const channel = String(req.query.channel || 'all').trim().toLowerCase();
  const allowed = new Set(['pending', 'converted', 'ignored', 'all']);
  const channels = new Set(['all', 'whatsapp', 'facebook', 'sms', 'email']);
  if (!allowed.has(status)) return res.status(400).json({ error: 'Unknown chat filter' });
  if (!channels.has(channel)) return res.status(400).json({ error: 'Unknown channel filter' });
  let connections = {};
  try {
    connections = await registry.inboxConnections(req.user.id);
  } catch (err) {
    console.error('[messages] connections failed', err.message);
  }
  const data = await inbox.listThreads(status, channel, connections);
  res.json({ ...data, connections });
}));

router.get('/threads/:id', asyncHandler(async (req, res) => {
  const result = await inbox.getThread(Number(req.params.id));
  if (result.error) return res.status(result.status || 404).json({ error: result.error });
  res.json(result);
}));

router.post('/threads/:id/convert', asyncHandler(async (req, res) => {
  try {
    const result = await inbox.convertThread(Number(req.params.id), {
      name: req.body && req.body.name,
      customerId: req.body && req.body.customer_id,
    });
    if (result.error) return res.status(result.status || 400).json({ error: result.error });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message || 'Could not convert to a lead' });
  }
}));

router.post('/threads/purge-not-leads', asyncHandler(async (req, res) => {
  const channel = String((req.body && req.body.channel) || req.query.channel || 'whatsapp').trim().toLowerCase();
  const result = await inbox.deleteNotLeadThreads(channel);
  res.json({ ok: true, ...result });
}));

router.post('/threads/:id/ignore', asyncHandler(async (req, res) => {
  const result = await inbox.setThreadStatus(Number(req.params.id), 'ignored');
  if (result.error) return res.status(result.status || 400).json({ error: result.error });
  res.json(result);
}));

router.post('/threads/:id/restore', asyncHandler(async (req, res) => {
  const result = await inbox.setThreadStatus(Number(req.params.id), 'pending');
  if (result.error) return res.status(result.status || 400).json({ error: result.error });
  res.json(result);
}));

router.post('/threads/:id/reply', asyncHandler(async (req, res) => {
  try {
    const result = await inbox.replyOnThread(Number(req.params.id), req.body && req.body.body, req.user && req.user.id);
    if (result.error) return res.status(result.status || 400).json({ error: result.error });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message || 'Could not send message' });
  }
}));

module.exports = router;
