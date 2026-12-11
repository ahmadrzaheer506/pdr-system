'use strict';

/** Narrow write surface for the assistant, plus the office review actions. */
const crypto = require('crypto');
const express = require('express');
const { requireAuth, requireOffice, asyncHandler } = require('../auth');
const ai = require('../services/aiEnquiry');

const router = express.Router();
const hits = new Map();

function secretOk(got) {
  const expected = process.env.ASSISTANT_SERVICE_SECRET || '';
  if (!expected || expected === 'change-me') return false;
  const a = Buffer.from(String(got || ''));
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function requireService(req, res, next) {
  if (!secretOk(req.get('X-Assistant-Secret'))) {
    return res.status(503).json({ error: 'assistant sign-in is not configured' });
  }
  return next();
}

function rateLimit(req, res, next) {
  const key = req.ip || 'local';
  const now = Date.now();
  const recent = (hits.get(key) || []).filter((at) => now - at < 60000);
  if (recent.length >= 60) return res.status(429).json({ error: 'too many requests' });
  recent.push(now);
  hits.set(key, recent);
  const length = Number(req.get('content-length') || 0);
  if (length > 100000) return res.status(413).json({ error: 'payload is too large' });
  return next();
}

router.get('/mode', requireService, asyncHandler(async (_req, res) => {
  const { getSetting } = require('../db');
  res.json({
    mode: await ai.automationMode(),
    blocklist: (await getSetting('ai_sender_blocklist')) || [],
  });
}));

router.post('/enquiries', requireService, rateLimit, asyncHandler(async (req, res) => {
  const result = await ai.createEnquiry(req.body || {});
  res.status(result.status).json(result.body);
}));

router.post('/quotes', requireService, rateLimit, asyncHandler(async (req, res) => {
  const result = await ai.createQuote(req.body || {});
  res.status(result.status).json(result.body);
}));

router.put('/leads/:id/manual-action', requireService, rateLimit, asyncHandler(async (req, res) => {
  const result = await ai.setManualAction(Number(req.params.id), req.body || {});
  res.status(result.status).json(result.body);
}));

router.get('/activity', requireAuth, requireOffice, asyncHandler(async (_req, res) => {
  res.json({ leads: await ai.activity(), mode: await ai.automationMode() });
}));

router.post('/leads/:id/clear-manual-action', requireAuth, requireOffice, asyncHandler(async (req, res) => {
  const result = await ai.clearManualAction(Number(req.params.id), req.user.id);
  res.status(result.status).json(result.body);
}));

router.post('/leads/:id/discard', requireAuth, requireOffice, asyncHandler(async (req, res) => {
  const result = await ai.discardAiRecord(Number(req.params.id), req.user.id);
  res.status(result.status).json(result.body);
}));

router.get('/shadow', requireAuth, requireOffice, asyncHandler(async (_req, res) => {
  res.json(await require('../services/assistantClient').shadowReviews());
}));

router.post('/shadow/:id', requireAuth, requireOffice, asyncHandler(async (req, res) => {
  res.json(await require('../services/assistantClient').markShadow(req.params.id, req.body || {}));
}));

router.get('/test-console', requireAuth, requireOffice, (req, res) => {
  res.json(require('../services/aiTestConsole').flags());
});

router.post('/test-console/chat', requireAuth, requireOffice, asyncHandler(async (req, res) => {
  const ctrl = new AbortController();
  const onClose = () => { if (!res.writableFinished) ctrl.abort(); };
  res.on('close', onClose);
  try {
    const input = req.body && Array.isArray(req.body.messages) && !req.body.message ? req.body.messages : (req.body || {});
    const result = await require('../services/aiTestConsole').chat(req.user, input, ctrl.signal);
    if (!res.writableFinished && !ctrl.signal.aborted) res.status(result.status).json(result.body);
  } finally {
    res.removeListener('close', onClose);
  }
}));

router.post('/test-console/chat-stream', requireAuth, requireOffice, asyncHandler(async (req, res) => {
  const ctrl = new AbortController();
  const onClose = () => { if (!res.writableFinished) ctrl.abort(); };
  res.on('close', onClose);
  let result;
  try {
    result = await require('../services/aiTestConsole').chatStream(req.user, req.body || {}, ctrl.signal);
    if (!result.stream) {
      if (!res.writableFinished && !ctrl.signal.aborted) res.status(result.status).json(result.body);
      return;
    }
    res.status(200);
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    try {
      for await (const chunk of result.stream) {
        if (ctrl.signal.aborted) break;
        res.write(chunk);
      }
    } catch { /* the browser left or the assistant stopped: nothing more to send */ }
    if (!res.writableEnded) res.end();
  } finally {
    if (result && result.finish) result.finish();
    res.removeListener('close', onClose);
  }
}));

router.get('/test-console/sessions', requireAuth, requireOffice, asyncHandler(async (req, res) => {
  const result = await require('../services/aiTestConsole').sessions(req.user, req.query.scope);
  res.status(result.status).json(result.body);
}));

router.get('/test-console/sessions/:id', requireAuth, requireOffice, asyncHandler(async (req, res) => {
  const result = await require('../services/aiTestConsole').session(req.user, req.params.id);
  res.status(result.status).json(result.body);
}));

router.delete('/test-console/sessions/:id', requireAuth, requireOffice, asyncHandler(async (req, res) => {
  const result = await require('../services/aiTestConsole').removeSession(req.user, req.params.id);
  res.status(result.status).json(result.body);
}));

router.post('/test-console/messages/:id/feedback', requireAuth, requireOffice, asyncHandler(async (req, res) => {
  const result = await require('../services/aiTestConsole').feedback(req.user, req.params.id, req.body || {});
  res.status(result.status).json(result.body);
}));

router.get('/test-console/tool-calls', requireAuth, requireOffice, asyncHandler(async (req, res) => {
  const result = await require('../services/aiTestConsole').toolCalls(req.user, req.query || {});
  res.status(result.status).json(result.body);
}));

router.post('/test-console/confirm', requireAuth, requireOffice, asyncHandler(async (req, res) => {
  const result = await require('../services/aiTestConsole').confirm(req.user, req.body || {});
  res.status(result.status).json(result.body);
}));

router.post('/test-console/whatsapp', requireAuth, requireOffice, asyncHandler(async (req, res) => {
  const result = await require('../services/aiTestConsole').sendTestWhatsApp(req.body || {});
  res.status(result.status).json(result.body);
}));

router.post('/test-console/whatsapp/:threadId/analyse', requireAuth, requireOffice, asyncHandler(async (req, res) => {
  const result = await require('../services/aiTestConsole').analyseTestThread(Number(req.params.threadId));
  res.status(result.status).json(result.body);
}));

module.exports = router;
