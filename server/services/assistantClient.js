'use strict';

/** Tells the assistant a message arrived. A failure here never blocks the CRM. */

function baseUrl() {
  return (process.env.ASSISTANT_BASE_URL || 'http://127.0.0.1:4002').replace(/\/$/, '');
}

function secret() {
  const value = process.env.ASSISTANT_SERVICE_SECRET || '';
  return value && value !== 'change-me' ? value : '';
}

function configured() {
  return !!secret();
}

async function post(path, payload, timeoutMs = 2500) {
  const key = secret();
  if (!key) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const response = await fetch(`${baseUrl()}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Assistant-Secret': key },
      body: JSON.stringify(payload || {}),
      signal: ctrl.signal,
    });
    if (!response.ok) return null;
    return response.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function get(path) {
  const key = secret();
  if (!key) return { reviews: [] };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 2500);
  try {
    const response = await fetch(`${baseUrl()}${path}`, {
      headers: { 'X-Assistant-Secret': key },
      signal: ctrl.signal,
    });
    if (!response.ok) return { reviews: [] };
    return response.json();
  } catch {
    return { reviews: [] };
  } finally {
    clearTimeout(timer);
  }
}

function scheduleThread(payload) {
  return post('/v1/conversations/schedule', payload);
}

function proposeSchedule(payload) {
  return post('/v1/scheduling/propose', payload, 8000);
}

function analyzeEnquiry(payload) {
  return post('/v1/enquiries/analyze', payload);
}

function shadowReviews() {
  return get('/v1/shadow/reviews');
}

function markShadow(id, body) {
  return post(`/v1/shadow/reviews/${id}`, body);
}

async function releaseTestThread(threadId) {
  const key = secret();
  if (!key) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20000);
  try {
    const response = await fetch(`${baseUrl()}/v1/conversations/release`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Assistant-Secret': key },
      body: JSON.stringify({ thread_id: threadId }),
      signal: ctrl.signal,
    });
    if (!response.ok) return null;
    return response.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { configured, scheduleThread, analyzeEnquiry, shadowReviews, markShadow, proposeSchedule, releaseTestThread };
