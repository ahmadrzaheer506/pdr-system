/**
 * Parse inbound Cloud API WhatsApp message payloads (text, media, edits).
 * Edit webhooks must update the original stored bubble, not create "[edit message]".
 */
const WA_BODY_LABEL = Object.freeze({
  image: 'Photo',
  sticker: 'Sticker',
  video: 'Video',
  audio: 'Voice note',
  ptt: 'Voice note',
  document: 'Document',
  location: 'Location',
  contacts: 'Contact card',
  poll: 'Poll',
  album: 'Album',
  event: 'Event',
  order: 'Order',
  product: 'Product',
  catalog: 'Catalogue',
  view_once: 'View-once photo',
  view_once_media: 'View-once photo',
  view_once_video: 'View-once video',
  system: 'WhatsApp update',
  revoke: 'Message deleted',
  interactive: 'Reply',
  button: 'Button reply',
});

const GENERIC_UNSUPPORTED = 'This WhatsApp message isn’t available here';

function kindKey(value) {
  return String(value || '').trim().toLowerCase().replace(/\s+/g, '_');
}

function labelForWhatsAppKind(kind) {
  const key = kindKey(kind);
  return (key && WA_BODY_LABEL[key]) || null;
}

function webhookErrorBlob(msg) {
  const errors = Array.isArray(msg && msg.errors) ? msg.errors : [];
  return errors.map((err) => [
    err && err.code,
    err && err.title,
    err && err.message,
    err && err.error_data && err.error_data.details,
  ].filter(Boolean).join(' ')).join(' ').toLowerCase();
}

function unsupportedInnerType(msg) {
  if (!msg || typeof msg !== 'object') return '';
  return kindKey(
    msg.unsupported?.type
    || msg.unsupported?.message?.type
    || '',
  );
}

function inboundWhatsAppBody(msg) {
  if (!msg) return '';
  if (msg.type === 'text') return (msg.text && msg.text.body) || '';
  if (msg.type === 'button') return (msg.button && msg.button.text) || '';
  if (msg.type === 'interactive') {
    return msg.interactive?.button_reply?.title
      || msg.interactive?.list_reply?.title
      || msg.interactive?.nfm_reply?.name
      || 'Reply';
  }
  if (msg.type === 'contacts') {
    const names = Array.isArray(msg.contacts)
      ? msg.contacts.map((c) => c?.name?.formatted_name).filter(Boolean)
      : [];
    return names.join(', ') || 'Contact card';
  }
  if (msg.type === 'order') return 'Order';
  if (msg.type === 'system') return (msg.system && msg.system.body) || 'WhatsApp update';
  const caption = msg.image?.caption || msg.document?.caption || msg.video?.caption || msg.caption;
  if (caption) return String(caption);
  if (msg.type === 'document' && msg.document?.filename) return String(msg.document.filename);
  if (msg.type === 'location' && msg.location) {
    const loc = msg.location;
    return [loc.name, loc.address].filter(Boolean).join(', ') || 'Location';
  }
  if (msg.type === 'unsupported') {
    return labelForWhatsAppKind(unsupportedInnerType(msg)) || GENERIC_UNSUPPORTED;
  }
  return labelForWhatsAppKind(msg.type) || GENERIC_UNSUPPORTED;
}

function displayWhatsAppBody(body, meta) {
  const text = String(body || '').trim();
  const bracket = text.match(/^\[(.+?) message\]$/i);
  if (!bracket) return body == null ? '' : String(body);
  const kind = kindKey(bracket[1]);
  if (kind === 'edit' || kind === 'reaction') return text;
  const inner = meta && typeof meta === 'object'
    ? (meta.unsupported_type || meta.type)
    : '';
  return labelForWhatsAppKind(inner) || labelForWhatsAppKind(kind) || GENERIC_UNSUPPORTED;
}

function isWhatsAppEditEvent(msg) {
  if (!msg || typeof msg !== 'object') return false;
  if (msg.type === 'edit') return true;
  if (unsupportedInnerType(msg) === 'edit') return true;
  return kindKey(msg.type) === 'unsupported' && /\bedit(ed|ing)?\b/.test(webhookErrorBlob(msg));
}

function isWhatsAppReactionEvent(msg) {
  if (!msg || typeof msg !== 'object') return false;
  if (msg.type === 'reaction') return true;
  if (unsupportedInnerType(msg) === 'reaction') return true;
  return kindKey(msg.type) === 'unsupported' && /\breaction[s]?\b/.test(webhookErrorBlob(msg));
}

function isWhatsAppSkipEvent(msg) {
  if (!msg || typeof msg !== 'object') return false;
  const type = kindKey(msg.type);
  const inner = unsupportedInnerType(msg);
  return type === 'revoke' || inner === 'revoke';
}

function parseWhatsAppReaction(msg) {
  const payload = (msg && (msg.reaction || msg.unsupported?.reaction)) || {};
  const originalWaId = payload.message_id || msg?.unsupported?.message_id || null;
  return {
    originalWaId: originalWaId ? String(originalWaId) : null,
    emoji: payload.emoji != null ? String(payload.emoji).trim() : '',
    eventId: msg && msg.id ? String(msg.id) : null,
  };
}

function mergeMessageReactions(meta = {}, { emoji = '', from = 'in', eventId = null } = {}) {
  const current = Array.isArray(meta.reactions)
    ? meta.reactions.filter((row) => row && row.from !== from)
    : [];
  if (emoji) {
    current.push({
      emoji,
      from,
      ...(eventId ? { wa_id: eventId } : {}),
    });
  }
  return { ...meta, reactions: current };
}

function reactionEmojis(meta) {
  if (!meta || !Array.isArray(meta.reactions)) return [];
  const seen = [];
  for (const row of meta.reactions) {
    const emoji = row && row.emoji ? String(row.emoji) : '';
    if (emoji && !seen.includes(emoji)) seen.push(emoji);
  }
  return seen;
}

function editedInnerMessage(msg) {
  if (!msg || typeof msg !== 'object') return null;
  if (msg.edit?.message && typeof msg.edit.message === 'object') return msg.edit.message;
  if (msg.edit?.text && typeof msg.edit.text === 'object') return { type: 'text', text: msg.edit.text };
  if (msg.unsupported?.message && typeof msg.unsupported.message === 'object') return msg.unsupported.message;
  return null;
}

function originalWaIdFromEdit(msg) {
  if (!msg || typeof msg !== 'object') return null;
  const id = msg.edit?.original_message_id
    || msg.unsupported?.original_message_id
    || msg.edit?.message?.context?.id
    || null;
  return id ? String(id) : null;
}

function isPlaceholderEditBody(body) {
  return /^\[edit message\]$/i.test(String(body || '').trim());
}

function isPlaceholderReactionBody(body) {
  return /^\[reaction message\]$/i.test(String(body || '').trim());
}

function rowBody(row) {
  return row && (row.body != null ? row.body : row.summary);
}

function isEditPlaceholder(row) {
  if (!row) return false;
  const body = rowBody(row);
  if (isPlaceholderEditBody(body)) return true;
  const type = row.meta && typeof row.meta === 'object' ? String(row.meta.type || '') : '';
  return type === 'edit' && isPlaceholderEditBody(body);
}

function isReactionPlaceholder(row) {
  if (!row) return false;
  const body = rowBody(row);
  if (isPlaceholderReactionBody(body)) return true;
  const type = row.meta && typeof row.meta === 'object' ? String(row.meta.type || '') : '';
  return type === 'reaction' && isPlaceholderReactionBody(body);
}

function messageDirection(row) {
  return row?.direction || (row?.meta && row.meta.direction) || 'in';
}

function reactionEmojiFromRow(row) {
  const meta = row && row.meta && typeof row.meta === 'object' ? row.meta : {};
  return meta.emoji || meta.reaction_emoji || (meta.reaction && meta.reaction.emoji) || '';
}

/**
 * Drop leftover edit/reaction placeholder bubbles.
 * Edits stamp Edited on the previous inbound message.
 * Reactions with a stored emoji attach to the previous bubble.
 */
function isChatRow(row) {
  const channel = row && row.channel;
  if (channel === 'note') return false;
  return true;
}

function foldWhatsAppEditPlaceholders(messages) {
  const kept = [];
  for (const raw of messages || []) {
    if (isEditPlaceholder(raw)) {
      for (let i = kept.length - 1; i >= 0; i -= 1) {
        if (!isChatRow(kept[i])) continue;
        if (messageDirection(kept[i]) === 'out') continue;
        const prev = kept[i];
        const meta = prev.meta && typeof prev.meta === 'object' && !Array.isArray(prev.meta)
          ? { ...prev.meta }
          : {};
        meta.edited = true;
        if (!meta.edited_at) meta.edited_at = raw.created_at || raw.at || new Date().toISOString();
        kept[i] = { ...prev, meta };
        break;
      }
      continue;
    }
    if (isReactionPlaceholder(raw)) {
      const emoji = String(reactionEmojiFromRow(raw) || '').trim();
      if (emoji && kept.length) {
        const i = kept.length - 1;
        kept[i] = {
          ...kept[i],
          meta: mergeMessageReactions(kept[i].meta, { emoji, from: 'in' }),
        };
      }
      continue;
    }
    kept.push(raw);
  }
  return kept;
}

/**
 * @returns {{ originalWaId: string|null, inner: object|null, body: string, eventId: string|null }}
 */
function parseWhatsAppEdit(msg) {
  const inner = editedInnerMessage(msg);
  const body = inner ? inboundWhatsAppBody(inner) : '';
  return {
    originalWaId: originalWaIdFromEdit(msg),
    inner,
    body,
    eventId: msg && msg.id ? String(msg.id) : null,
  };
}

module.exports = {
  WA_BODY_LABEL,
  GENERIC_UNSUPPORTED,
  inboundWhatsAppBody,
  displayWhatsAppBody,
  isWhatsAppEditEvent,
  isWhatsAppReactionEvent,
  isWhatsAppSkipEvent,
  parseWhatsAppReaction,
  mergeMessageReactions,
  reactionEmojis,
  editedInnerMessage,
  originalWaIdFromEdit,
  isPlaceholderEditBody,
  isPlaceholderReactionBody,
  isEditPlaceholder,
  isReactionPlaceholder,
  foldWhatsAppEditPlaceholders,
  parseWhatsAppEdit,
};
