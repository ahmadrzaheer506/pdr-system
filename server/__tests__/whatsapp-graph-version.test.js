jest.mock('../models', () => ({
  logIntegrationEvent: jest.fn(),
  Message: { findOne: jest.fn() },
}));

const whatsapp = require('../integrations/whatsapp');

describe('WhatsApp Graph API version', () => {
  const saved = {};
  const KEYS = ['WHATSAPP_GRAPH_VERSION', 'WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_BUSINESS_ACCOUNT_ID'];
  let fetchMock;

  beforeEach(() => {
    for (const key of KEYS) saved[key] = process.env[key];
    delete process.env.WHATSAPP_GRAPH_VERSION;
    process.env.WHATSAPP_ACCESS_TOKEN = 'token';
    process.env.WHATSAPP_PHONE_NUMBER_ID = '123';
    process.env.WHATSAPP_BUSINESS_ACCOUNT_ID = 'waba-9';
    jest.spyOn(console, 'info').mockImplementation(() => {});
    fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ messages: [{ id: 'wamid.sent' }] }),
    });
  });

  afterEach(() => {
    fetchMock.mockRestore();
    console.info.mockRestore();
    for (const key of KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  test('stays on v21.0 when nothing is configured', async () => {
    expect(whatsapp.graphVersion()).toBe('v21.0');
    await whatsapp.sendText('07700900100', 'Hi');
    expect(fetchMock).toHaveBeenCalledWith(
      'https://graph.facebook.com/v21.0/123/messages',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  test('WHATSAPP_GRAPH_VERSION moves every call to the newer version', async () => {
    process.env.WHATSAPP_GRAPH_VERSION = 'v23.0';
    expect(whatsapp.graphVersion()).toBe('v23.0');
    await whatsapp.sendText('07700900100', 'Hi');
    expect(fetchMock).toHaveBeenLastCalledWith(
      'https://graph.facebook.com/v23.0/123/messages',
      expect.anything(),
    );
    await whatsapp.ensureAppSubscription();
    expect(fetchMock).toHaveBeenLastCalledWith(
      'https://graph.facebook.com/v23.0/waba-9/subscribed_apps',
      expect.anything(),
    );
  });

  test('anything that is not a version string falls back to the default', () => {
    for (const bad of ['23', 'latest', 'v23', 'v23.0/../me', ' ', 'https://evil.example/v1.0']) {
      process.env.WHATSAPP_GRAPH_VERSION = bad;
      expect(whatsapp.graphVersion()).toBe('v21.0');
    }
    process.env.WHATSAPP_GRAPH_VERSION = ' v22.0 ';
    expect(whatsapp.graphVersion()).toBe('v22.0');
  });
});
