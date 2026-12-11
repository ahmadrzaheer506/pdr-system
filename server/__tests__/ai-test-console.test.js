'use strict';

jest.mock('../services/whatsappInbox', () => ({
  ingestWhatsAppMessage: jest.fn(async () => ({ threadId: 4, messageId: 9 })),
}));

jest.mock('../models', () => ({
  User: { findAll: jest.fn(async () => [{ id: 2, name: 'Hannah Douglas' }]) },
}));

const { ingestWhatsAppMessage } = require('../services/whatsappInbox');
const consoleApi = require('../services/aiTestConsole');

const ORIGINAL = {
  chat: process.env.AI_TEST_CHAT,
  whatsapp: process.env.AI_TEST_WHATSAPP,
};

afterEach(() => {
  if (ORIGINAL.chat === undefined) delete process.env.AI_TEST_CHAT;
  else process.env.AI_TEST_CHAT = ORIGINAL.chat;
  if (ORIGINAL.whatsapp === undefined) delete process.env.AI_TEST_WHATSAPP;
  else process.env.AI_TEST_WHATSAPP = ORIGINAL.whatsapp;
});

test('both screens are off unless the CRM env flag is on', async () => {
  delete process.env.AI_TEST_CHAT;
  delete process.env.AI_TEST_WHATSAPP;
  expect(consoleApi.flags()).toEqual({ chat: false, whatsapp: false, number: null });
  expect((await consoleApi.chat({ id: 1, role: 'ADMIN' }, [])).status).toBe(404);
  expect((await consoleApi.sendTestWhatsApp({ body: 'Hello' })).status).toBe(404);
  expect(ingestWhatsAppMessage).not.toHaveBeenCalled();
});

test('the WhatsApp test screen stores only the test number and does not call Meta', async () => {
  process.env.AI_TEST_WHATSAPP = '1';
  const rejected = await consoleApi.sendTestWhatsApp({ body: 'Real customer', phone: '+447911123456' });
  expect(rejected.status).toBe(400);
  expect(ingestWhatsAppMessage).not.toHaveBeenCalled();
  const saved = await consoleApi.sendTestWhatsApp({ name: 'Patel', body: 'Can you re-slate the roof at 12 High Street?' });
  expect(saved.status).toBe(200);
  expect(saved.body.sent_to_whatsapp).toBe(false);
  expect(saved.body.phone).toBe('+447700900999');
  expect(ingestWhatsAppMessage).toHaveBeenCalledWith(expect.objectContaining({
    phone: '+447700900999',
    meta: expect.objectContaining({ type: 'text', test: true }),
  }));
});

describe('saved chat history', () => {
  const realFetch = global.fetch;
  const savedSecret = process.env.ASSISTANT_HMAC_SECRET;
  let calls;

  beforeEach(() => {
    process.env.AI_TEST_CHAT = '1';
    process.env.ASSISTANT_HMAC_SECRET = 'a-test-secret-of-sufficient-length';
    calls = [];
    global.fetch = jest.fn(async (url, init) => {
      calls.push({ url, init });
      let body = {};
      if (String(url).includes('/sessions?')) body = { sessions: [{ id: 's1', user_id: 2, title: 'How many leads?' }], retention_days: 90 };
      else if (String(url).includes('/tool-calls')) body = { calls: [{ id: 1, user_id: 2, tool: 'query_data' }] };
      else if (String(url).endsWith('/v1/test-chat')) body = { reply: '62', session_id: 's1', message_id: 5 };
      else body = { saved: true };
      return { status: 200, ok: true, json: async () => body };
    });
  });

  afterEach(() => {
    global.fetch = realFetch;
    if (savedSecret === undefined) delete process.env.ASSISTANT_HMAC_SECRET;
    else process.env.ASSISTANT_HMAC_SECRET = savedSecret;
  });

  test('a message and its session id go to the assistant, which keeps the history', async () => {
    const result = await consoleApi.chat({ id: 1, role: 'OFFICE' }, { message: ' How many leads? ', session_id: 's1' });
    expect(result.status).toBe(200);
    expect(JSON.parse(calls[0].init.body)).toEqual({ message: 'How many leads?', session_id: 's1' });
    expect(result.body.session_id).toBe('s1');
    expect((await consoleApi.chat({ id: 1, role: 'OFFICE' }, { message: '   ' })).status).toBe(400);
  });

  test('stopping the request aborts the call to the assistant', async () => {
    global.fetch = jest.fn((url, init) => new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        reject(err);
      });
    }));
    const ctrl = new AbortController();
    const pending = consoleApi.chat({ id: 1, role: 'OFFICE' }, { message: 'How many leads?' }, ctrl.signal);
    ctrl.abort();
    const result = await pending;
    expect(result.status).toBe(499);
    expect(result.body.stopped).toBe(true);
  });

  test('the stream is passed through and refused cleanly when off or empty', async () => {
    const lines = ['{"type":"start"}\n', '{"type":"done","reply":"ok"}\n'];
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      body: (async function* () { for (const l of lines) yield Buffer.from(l); })(),
    }));
    const result = await consoleApi.chatStream({ id: 1, role: 'OFFICE' }, { message: 'How many leads?', session_id: 's1' });
    expect(result.status).toBe(200);
    expect(global.fetch.mock.calls[0][0]).toContain('/v1/test-chat/stream');
    let text = '';
    for await (const chunk of result.stream) text += chunk.toString();
    result.finish();
    expect(text).toContain('"type":"done"');
    expect((await consoleApi.chatStream({ id: 1, role: 'OFFICE' }, { message: '  ' })).status).toBe(400);
    global.fetch = jest.fn(async () => ({ ok: false, status: 404, json: async () => ({ error: 'that chat was not found' }) }));
    const missing = await consoleApi.chatStream({ id: 1, role: 'OFFICE' }, { message: 'hi', session_id: 'gone' });
    expect(missing).toMatchObject({ status: 404, body: { error: 'that chat was not found' } });
    process.env.AI_TEST_CHAT = '';
    expect((await consoleApi.chatStream({ id: 1, role: 'OFFICE' }, { message: 'hi' })).status).toBe(404);
  });

  test('the session list carries owner names and who it belongs to', async () => {
    const mine = await consoleApi.sessions({ id: 1, role: 'ADMIN' }, 'all');
    expect(calls[0].url).toContain('scope=all');
    expect(mine.body.sessions[0]).toMatchObject({ user_name: 'Hannah Douglas', own: false });
    const narrowed = await consoleApi.sessions({ id: 1, role: 'OFFICE' }, 'anything-else');
    expect(calls[1].url).toContain('scope=mine');
    expect(narrowed.status).toBe(200);
  });

  test('feedback is normalised and tool calls are listed', async () => {
    await consoleApi.feedback({ id: 1, role: 'OFFICE' }, 5, { value: -7, note: 'wrong number' });
    expect(JSON.parse(calls[0].init.body)).toEqual({ value: -1, note: 'wrong number' });
    expect((await consoleApi.feedback({ id: 1, role: 'OFFICE' }, 'x', {})).status).toBe(400);
    const listed = await consoleApi.toolCalls({ id: 1, role: 'ADMIN' }, { client: 'mcp', limit: '9999' });
    expect(calls[1].url).toContain('client=mcp');
    expect(calls[1].url).toContain('limit=300');
    expect(listed.body.calls[0].user_name).toBe('Hannah Douglas');
  });

  test('every history call is refused while the chat flag is off', async () => {
    delete process.env.AI_TEST_CHAT;
    expect((await consoleApi.sessions({ id: 1 }, 'mine')).status).toBe(404);
    expect((await consoleApi.session({ id: 1 }, 's1')).status).toBe(404);
    expect((await consoleApi.removeSession({ id: 1 }, 's1')).status).toBe(404);
    expect((await consoleApi.toolCalls({ id: 1 }, {})).status).toBe(404);
    expect(global.fetch).not.toHaveBeenCalled();
  });
});
