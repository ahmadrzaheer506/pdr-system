jest.mock('../models', () => ({
  logIntegrationEvent: jest.fn(),
  Message: { findOne: jest.fn() },
}));

const whatsapp = require('../integrations/whatsapp');

describe('WhatsApp send without keys', () => {
  const prevToken = process.env.WHATSAPP_ACCESS_TOKEN;
  const prevPhone = process.env.WHATSAPP_PHONE_NUMBER_ID;

  afterEach(() => {
    process.env.WHATSAPP_ACCESS_TOKEN = prevToken;
    process.env.WHATSAPP_PHONE_NUMBER_ID = prevPhone;
  });

  test('rejects outbound send when access token and phone number ID are missing', async () => {
    delete process.env.WHATSAPP_ACCESS_TOKEN;
    delete process.env.WHATSAPP_PHONE_NUMBER_ID;
    await expect(whatsapp.sendText('07700900100', 'Hi')).rejects.toThrow(whatsapp.NOT_CONNECTED_ERROR);
    await expect(whatsapp.sendDocument('07700900100', 'https://example/q.pdf', 'q.pdf')).rejects.toThrow(
      whatsapp.NOT_CONNECTED_ERROR,
    );
  });
});

describe('WhatsApp Graph errors', () => {
  test('explains the 24-hour re-engagement rule', () => {
    expect(whatsapp.friendlyGraphError(400, { code: 131047 })).toMatch(/24 hours/i);
  });

  test('explains a PDF media fetch failure without calling it localhost', () => {
    expect(whatsapp.friendlyGraphError(400, { code: 131053 })).toBe(whatsapp.MEDIA_FETCH_ERROR);
    expect(whatsapp.MEDIA_FETCH_ERROR).not.toMatch(/localhost/i);
  });

  test('treats token, allow-list, and 24h errors as fatal (no text fallback)', () => {
    expect(whatsapp.isFatalGraphError({ graphCode: 131047 })).toBe(true);
    expect(whatsapp.isFatalGraphError({ graphCode: 190 })).toBe(true);
    expect(whatsapp.isFatalGraphError({ graphCode: 131030 })).toBe(true);
    expect(whatsapp.isFatalGraphError({ graphCode: 132001 })).toBe(false);
  });

  test('ensureAppSubscription posts to the WABA subscribed_apps endpoint', async () => {
    process.env.WHATSAPP_ACCESS_TOKEN = 'token';
    process.env.WHATSAPP_PHONE_NUMBER_ID = '123';
    process.env.WHATSAPP_BUSINESS_ACCOUNT_ID = 'waba-9';
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ success: true }),
    });
    await expect(whatsapp.ensureAppSubscription()).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/waba-9\/subscribed_apps$/),
      expect.objectContaining({ method: 'POST' }),
    );
    fetchMock.mockRestore();
  });

  test('prefers language en then en_GB and en_US so UK templates match', () => {
    expect(whatsapp.templateLanguages()).toEqual(['en', 'en_GB', 'en_US']);
  });

  test('inboundMediaRef reads the Graph media id from an image payload', () => {
    expect(whatsapp.inboundMediaRef({ type: 'image', image: { id: '123', mime_type: 'image/jpeg' } })).toEqual({
      type: 'image',
      id: '123',
      mime: 'image/jpeg',
      filename: null,
      caption: null,
    });
    expect(whatsapp.inboundMediaRef({ type: 'text', text: { body: 'Hi' } })).toBeNull();
  });

  test('downloadMedia fetches the Graph URL then the file with the access token', async () => {
    const prevToken = process.env.WHATSAPP_ACCESS_TOKEN;
    const prevPhone = process.env.WHATSAPP_PHONE_NUMBER_ID;
    process.env.WHATSAPP_ACCESS_TOKEN = 'token';
    process.env.WHATSAPP_PHONE_NUMBER_ID = '123';
    const jpeg = Buffer.from([0xFF, 0xD8, 0xFF, 0x00]);
    const fetchMock = jest.spyOn(global, 'fetch')
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ url: 'https://lookaside.fbsbx.com/m', mime_type: 'image/jpeg' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        headers: { get: () => 'image/jpeg' },
        arrayBuffer: async () => jpeg,
      });
    await expect(whatsapp.downloadMedia('media-1')).resolves.toEqual({ buffer: jpeg, mime: 'image/jpeg' });
    expect(fetchMock).toHaveBeenNthCalledWith(1, expect.stringMatching(/\/media-1$/), expect.objectContaining({
      headers: { Authorization: 'Bearer token' },
    }));
    expect(fetchMock).toHaveBeenNthCalledWith(2, 'https://lookaside.fbsbx.com/m', expect.objectContaining({
      headers: { Authorization: 'Bearer token' },
    }));
    fetchMock.mockRestore();
    if (prevToken === undefined) delete process.env.WHATSAPP_ACCESS_TOKEN;
    else process.env.WHATSAPP_ACCESS_TOKEN = prevToken;
    if (prevPhone === undefined) delete process.env.WHATSAPP_PHONE_NUMBER_ID;
    else process.env.WHATSAPP_PHONE_NUMBER_ID = prevPhone;
  });

  test('rejects localhost PDF URLs that Meta cannot download', () => {
    expect(whatsapp.canMetaFetchMedia('http://localhost:4000/public-files/x/quote.pdf')).toBe(false);
    expect(whatsapp.canMetaFetchMedia('https://app.example.com/public-files/x/quote.pdf')).toBe(true);
    expect(whatsapp.canMetaFetchMedia('https://popliteal-minh-unperilous.ngrok-free.dev/public-files/x/quote.pdf')).toBe(true);
  });
});
