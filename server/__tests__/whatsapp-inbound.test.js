const {
  inboundWhatsAppBody,
  displayWhatsAppBody,
  isWhatsAppEditEvent,
  isWhatsAppReactionEvent,
  isWhatsAppSkipEvent,
  parseWhatsAppEdit,
  parseWhatsAppReaction,
  isEditPlaceholder,
  foldWhatsAppEditPlaceholders,
  GENERIC_UNSUPPORTED,
} = require('../whatsappInbound');

describe('WhatsApp inbound edit parsing', () => {
  test('does not turn a Cloud API edit event into [edit message]', () => {
    const msg = {
      id: 'wamid.edit',
      type: 'edit',
      edit: {
        original_message_id: 'wamid.orig',
        message: { type: 'text', text: { body: 'Hi h' } },
      },
    };
    expect(isWhatsAppEditEvent(msg)).toBe(true);
    expect(parseWhatsAppEdit(msg)).toEqual({
      originalWaId: 'wamid.orig',
      inner: { type: 'text', text: { body: 'Hi h' } },
      body: 'Hi h',
      eventId: 'wamid.edit',
    });
  });

  test('treats unsupported.type edit as an edit event', () => {
    const msg = {
      id: 'wamid.edit',
      type: 'unsupported',
      unsupported: { type: 'edit', original_message_id: 'wamid.orig' },
    };
    expect(isWhatsAppEditEvent(msg)).toBe(true);
    expect(parseWhatsAppEdit(msg).originalWaId).toBe('wamid.orig');
    expect(parseWhatsAppEdit(msg).body).toBe('');
  });

  test('normal text and photos are unchanged', () => {
    expect(isWhatsAppEditEvent({ type: 'text', text: { body: 'Hi' } })).toBe(false);
    expect(inboundWhatsAppBody({ type: 'text', text: { body: 'Hi' } })).toBe('Hi');
    expect(inboundWhatsAppBody({ type: 'image', image: {} })).toBe('Photo');
  });

  test('unsupported Cloud API payloads are not stored as [unsupported message]', () => {
    expect(inboundWhatsAppBody({
      type: 'unsupported',
      errors: [{ code: 131051, title: 'Unsupported message type' }],
    })).toBe(GENERIC_UNSUPPORTED);
    expect(inboundWhatsAppBody({
      type: 'unsupported',
      unsupported: { type: 'poll' },
    })).toBe('Poll');
    expect(inboundWhatsAppBody({
      type: 'unsupported',
      unsupported: { type: 'view_once' },
    })).toBe('View-once photo');
    expect(displayWhatsAppBody('[unsupported message]')).toBe(GENERIC_UNSUPPORTED);
    expect(isWhatsAppEditEvent({
      type: 'unsupported',
      errors: [{ code: 131051, title: 'Unsupported message type' }],
    })).toBe(false);
    expect(isWhatsAppSkipEvent({ type: 'revoke' })).toBe(true);
    expect(isWhatsAppSkipEvent({ type: 'unsupported' })).toBe(false);
    expect(isWhatsAppEditEvent({
      type: 'text',
      text: { body: 'Please edit the quote' },
      errors: [{ title: 'edited elsewhere' }],
    })).toBe(false);
    expect(isWhatsAppReactionEvent({
      type: 'text',
      text: { body: 'Nice reaction' },
    })).toBe(false);
  });

  test('isEditPlaceholder matches leftover stored bubbles', () => {
    expect(isEditPlaceholder({ body: '[edit message]', meta: { type: 'edit' } })).toBe(true);
    expect(isEditPlaceholder({ body: 'Hi Thankyou', meta: { type: 'text' } })).toBe(false);
  });

  test('foldWhatsAppEditPlaceholders stamps Edited on the previous inbound message', () => {
    const folded = foldWhatsAppEditPlaceholders([
      { id: 1, direction: 'in', body: 'Hi Thankyou very much', meta: { type: 'text' }, created_at: '2026-12-02T17:49:00Z' },
      { id: 2, direction: 'in', body: '[edit message]', meta: { type: 'edit' }, created_at: '2026-12-02T17:50:00Z' },
    ]);
    expect(folded).toHaveLength(1);
    expect(folded[0].id).toBe(1);
    expect(folded[0].meta.edited).toBe(true);
  });

  test('parses a Cloud API reaction instead of [reaction message]', () => {
    const msg = {
      id: 'wamid.react',
      type: 'reaction',
      reaction: { message_id: 'wamid.orig', emoji: '👍' },
    };
    expect(isWhatsAppReactionEvent(msg)).toBe(true);
    expect(parseWhatsAppReaction(msg)).toEqual({
      originalWaId: 'wamid.orig',
      emoji: '👍',
      eventId: 'wamid.react',
    });
    expect(isWhatsAppReactionEvent({ type: 'text', text: { body: 'Hi' } })).toBe(false);
  });

  test('foldWhatsAppEditPlaceholders hides leftover [reaction message] bubbles', () => {
    const folded = foldWhatsAppEditPlaceholders([
      { id: 1, direction: 'in', body: 'Please send the invoice', meta: { type: 'text' } },
      { id: 2, direction: 'in', body: '[reaction message]', meta: { type: 'reaction' } },
    ]);
    expect(folded.map((m) => m.id)).toEqual([1]);
  });

  test('foldWhatsAppEditPlaceholders attaches a stored reaction emoji to the previous bubble', () => {
    const folded = foldWhatsAppEditPlaceholders([
      { id: 1, direction: 'in', body: 'Please send the invoice', meta: { type: 'text' } },
      { id: 2, direction: 'in', body: '[reaction message]', meta: { type: 'reaction', emoji: '👍' } },
    ]);
    expect(folded).toHaveLength(1);
    expect(folded[0].meta.reactions).toEqual([expect.objectContaining({ emoji: '👍' })]);
  });
});
