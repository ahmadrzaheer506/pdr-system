'use strict';

/** Test screens. Off unless the CRM env flag is on. No Meta calls. */

const crypto = require('crypto');
const jwt = require('jsonwebtoken');

const DEFAULT_TEST_NUMBER = '+447700900999';

function flagOn(name) {
  const value = String(process.env[name] || '').trim().toLowerCase();
  return value === '1' || value === 'true' || value === 'on';
}

function flags() {
  const whatsapp = flagOn('AI_TEST_WHATSAPP');
  return {
    chat: flagOn('AI_TEST_CHAT'),
    whatsapp,
    number: whatsapp ? testNumber() : null,
  };
}

function digits(value) {
  return String(value || '').replace(/\D/g, '');
}

function testNumber() {
  const configured = String(process.env.AI_TEST_WHATSAPP_NUMBER || DEFAULT_TEST_NUMBER).trim();
  return configured.startsWith('+') ? configured : `+${digits(configured)}`;
}

function samePhone(left, right) {
  const a = digits(left);
  const b = digits(right);
  if (a.length < 10 || b.length < 10) return false;
  return a.slice(-10) === b.slice(-10);
}

function assistantToken(user) {
  const secret = process.env.ASSISTANT_HMAC_SECRET || '';
  if (secret.length < 16) return null;
  return jwt.sign({
    sub: String(user.id),
    role: user.role,
    financials_restricted: !!user.financials_restricted,
    request_id: `crm-test-${user.id}-${Date.now()}`,
    aud: 'assistant',
  }, secret, { expiresIn: 60, algorithm: 'HS256' });
}

async function assistantUserRequest(method, path, user, payload, timeoutMs, signal) {
  const token = assistantToken(user);
  if (!token) return { status: 503, error: 'ASSISTANT_HMAC_SECRET is not set on the CRM' };
  if (signal?.aborted) return { status: 499, stopped: true, error: 'stopped' };
  const base = (process.env.ASSISTANT_BASE_URL || 'http://127.0.0.1:4002').replace(/\/$/, '');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const stop = () => ctrl.abort();
  signal?.addEventListener('abort', stop);
  try {
    const headers = { Authorization: `Bearer ${token}` };
    const init = { method, headers, signal: ctrl.signal };
    if (payload !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(payload || {});
    }
    const response = await fetch(`${base}${path}`, init);
    let body = {};
    try { body = await response.json(); } catch { body = { error: response.status >= 500 ? `The assistant hit an internal error (${response.status}). Press retry. If it repeats, check the assistant log.` : 'the assistant returned an empty response' }; }
    return { ...body, status: response.status >= 400 ? response.status : (body.status && typeof body.status === 'string' ? body.status : response.status) };
  } catch {
    if (signal?.aborted) return { status: 499, stopped: true, error: 'stopped' };
    return { status: 503, error: 'the assistant is not running on 127.0.0.1:4002' };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}

function assistantUserPost(path, user, payload, timeoutMs, signal) {
  return assistantUserRequest('POST', path, user, payload, timeoutMs, signal);
}

function cleanMessages(raw) {
  if (!Array.isArray(raw)) return { error: 'messages must be a list' };
  const messages = [];
  for (const item of raw.slice(-12)) {
    if (!item || (item.role !== 'user' && item.role !== 'assistant')) continue;
    const content = String(item.content || '').trim().slice(0, 4000);
    if (content) messages.push({ role: item.role, content });
  }
  if (!messages.some((item) => item.role === 'user')) return { error: 'a message is required' };
  return { messages };
}

function httpStatus(result) {
  return typeof result.status === 'number' && result.status >= 400 ? result.status : 200;
}

async function chat(user, input, signal) {
  if (!flags().chat) return { status: 404, body: { error: 'AI test chat is off' } };
  // A bare list is the old shape: the whole transcript, no saved history.
  if (Array.isArray(input)) {
    const parsed = cleanMessages(input);
    if (parsed.error) return { status: 400, body: { error: parsed.error } };
    const result = await assistantUserPost('/v1/test-chat', user, { messages: parsed.messages }, 60000, signal);
    if (result.stopped) return { status: 499, body: { stopped: true, error: 'stopped', session_id: result.session_id || null } };
    return { status: httpStatus(result), body: result };
  }
  const message = String((input || {}).message || '').trim().slice(0, 4000);
  if (!message) return { status: 400, body: { error: 'a message is required' } };
  const sessionId = String((input || {}).session_id || '').slice(0, 64);
  const result = await assistantUserPost('/v1/test-chat', user, { message, session_id: sessionId || undefined }, 60000, signal);
  if (result.stopped) return { status: 499, body: { stopped: true, error: 'stopped', session_id: result.session_id || null, user_message_id: result.user_message_id || null } };
  return { status: httpStatus(result), body: result };
}

/**
 * Same chat, answered as a stream of JSON lines (start, step, delta, reset, done).
 * Returns { status, body } for an early refusal, or { status: 200, stream, finish }.
 */
async function chatStream(user, input, signal) {
  if (!flags().chat) return { status: 404, body: { error: 'AI test chat is off' } };
  const message = String((input || {}).message || '').trim().slice(0, 4000);
  if (!message) return { status: 400, body: { error: 'a message is required' } };
  const token = assistantToken(user);
  if (!token) return { status: 503, body: { error: 'ASSISTANT_HMAC_SECRET is not set on the CRM' } };
  if (signal?.aborted) return { status: 499, body: { stopped: true, error: 'stopped' } };
  const sessionId = String((input || {}).session_id || '').slice(0, 64);
  const base = (process.env.ASSISTANT_BASE_URL || 'http://127.0.0.1:4002').replace(/\/$/, '');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 120000);
  const stop = () => ctrl.abort();
  signal?.addEventListener('abort', stop);
  const finish = () => { clearTimeout(timer); signal?.removeEventListener('abort', stop); };
  try {
    const response = await fetch(`${base}/v1/test-chat/stream`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, session_id: sessionId || undefined }),
      signal: ctrl.signal,
    });
    if (!response.ok || !response.body) {
      let body = {};
      try { body = await response.json(); } catch { body = { error: `The assistant hit an internal error (${response.status}). Press retry. If it repeats, check the assistant log.` }; }
      finish();
      return { status: response.status >= 400 ? response.status : 502, body };
    }
    return { status: 200, stream: response.body, finish };
  } catch {
    finish();
    if (signal?.aborted) return { status: 499, body: { stopped: true, error: 'stopped' } };
    return { status: 503, body: { error: 'the assistant is not running on 127.0.0.1:4002' } };
  }
}

async function names(ids) {
  try {
    const { User } = require('../models');
    const users = await User.findAll({ where: { id: [...new Set(ids.filter(Boolean))] }, attributes: ['id', 'name'] });
    return new Map(users.map((u) => [u.id, u.name]));
  } catch {
    return new Map();
  }
}

async function sessions(user, scope) {
  if (!flags().chat) return { status: 404, body: { error: 'AI test chat is off' } };
  const wanted = scope === 'all' ? 'all' : 'mine';
  const result = await assistantUserRequest('GET', `/v1/test-chat/sessions?scope=${wanted}`, user, undefined, 15000);
  if (httpStatus(result) !== 200) return { status: httpStatus(result), body: result };
  const lookup = await names((result.sessions || []).map((item) => item.user_id));
  const rows = (result.sessions || []).map((item) => ({ ...item, user_name: lookup.get(item.user_id) || `User ${item.user_id}`, own: item.user_id === user.id }));
  return { status: 200, body: { sessions: rows, retention_days: result.retention_days, scope: wanted } };
}

async function session(user, id) {
  if (!flags().chat) return { status: 404, body: { error: 'AI test chat is off' } };
  const result = await assistantUserRequest('GET', `/v1/test-chat/sessions/${encodeURIComponent(String(id).slice(0, 64))}`, user, undefined, 15000);
  return { status: httpStatus(result), body: result };
}

async function removeSession(user, id) {
  if (!flags().chat) return { status: 404, body: { error: 'AI test chat is off' } };
  const result = await assistantUserRequest('DELETE', `/v1/test-chat/sessions/${encodeURIComponent(String(id).slice(0, 64))}`, user, undefined, 15000);
  return { status: httpStatus(result), body: result };
}

async function feedback(user, messageId, body) {
  if (!flags().chat) return { status: 404, body: { error: 'AI test chat is off' } };
  const id = Number(messageId);
  if (!Number.isInteger(id) || id < 1) return { status: 400, body: { error: 'a message id is required' } };
  const value = Number((body || {}).value) > 0 ? 1 : Number((body || {}).value) < 0 ? -1 : 0;
  const note = String((body || {}).note || '').slice(0, 1000);
  const result = await assistantUserPost(`/v1/test-chat/messages/${id}/feedback`, user, { value, note }, 15000);
  return { status: httpStatus(result), body: result };
}

async function toolCalls(user, query) {
  if (!flags().chat) return { status: 404, body: { error: 'AI test chat is off' } };
  const params = new URLSearchParams();
  const client = String((query || {}).client || '').replace(/[^a-z-]/g, '').slice(0, 20);
  if (client) params.set('client', client);
  if (Number((query || {}).user_id) > 0) params.set('user_id', String(Number(query.user_id)));
  params.set('limit', String(Math.min(Math.max(Number((query || {}).limit) || 100, 1), 300)));
  const result = await assistantUserRequest('GET', `/v1/test-chat/tool-calls?${params}`, user, undefined, 15000);
  if (httpStatus(result) !== 200) return { status: httpStatus(result), body: result };
  const lookup = await names((result.calls || []).map((item) => item.user_id));
  return { status: 200, body: { calls: (result.calls || []).map((item) => ({ ...item, user_name: lookup.get(item.user_id) || `User ${item.user_id}` })) } };
}

async function confirm(user, body) {
  if (!flags().chat) return { status: 404, body: { error: 'AI test chat is off' } };
  const tool = String((body || {}).tool || '');
  const token = String((body || {}).confirmation_token || '');
  const sessionId = String((body || {}).session_id || '').slice(0, 64);
  if (!['confirm_create_customer', 'confirm_create_lead', 'confirm_create_draft_quote'].includes(tool)) {
    return { status: 400, body: { error: 'only a confirm tool can be used here' } };
  }
  const result = await assistantUserPost('/v1/test-chat/confirm', user, { tool, confirmation_token: token, session_id: sessionId || undefined }, 20000);
  return { status: httpStatus(result), body: result };
}

async function sendTestWhatsApp({ name, body, phone }) {
  if (!flags().whatsapp) return { status: 404, body: { error: 'WhatsApp test screen is off' } };
  const text = String(body || '').trim();
  if (text.length < 1 || text.length > 2000) return { status: 400, body: { error: 'a message up to 2000 characters is required' } };
  if (phone && !samePhone(phone, testNumber())) {
    return { status: 400, body: { error: 'This screen only sends from the test number' } };
  }
  const { ingestWhatsAppMessage } = require('./whatsappInbox');
  const result = await ingestWhatsAppMessage({
    name: String(name || 'WhatsApp test').trim().slice(0, 80) || 'WhatsApp test',
    phone: testNumber(),
    body: text,
    meta: { wa_id: `test:${crypto.randomUUID()}`, type: 'text', test: true },
  });
  return {
    status: 200,
    body: {
      thread_id: result.threadId,
      message_id: result.messageId,
      phone: testNumber(),
      stored: true,
      sent_to_whatsapp: false,
    },
  };
}

async function analyseTestThread(threadId) {
  if (!flags().whatsapp) return { status: 404, body: { error: 'WhatsApp test screen is off' } };
  const { WhatsAppThread } = require('../models');
  const thread = await WhatsAppThread.findByPk(threadId);
  const matches = thread && (samePhone(thread.phone, testNumber()) || samePhone(thread.display_phone, testNumber()));
  if (!matches) {
    return { status: 404, body: { error: 'that thread is not the test number' } };
  }
  const { releaseTestThread } = require('./assistantClient');
  const released = await releaseTestThread(thread.id);
  if (!released) {
    return { status: 503, body: { error: 'the assistant did not take the message. Set ASSISTANT_SERVICE_SECRET on the CRM and the assistant, then send again.' } };
  }
  return { status: 200, body: { thread_id: thread.id, review: released } };
}

module.exports = {
  flags, flagOn, testNumber, samePhone, cleanMessages, chat, chatStream, confirm, sessions, session, removeSession, feedback, toolCalls, sendTestWhatsApp, analyseTestThread,
};
