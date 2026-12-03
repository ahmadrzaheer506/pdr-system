const KIND_LABELS = {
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
  unsupported: 'This WhatsApp message isn’t available here',
  unknown: 'This WhatsApp message isn’t available here',
};

const GENERIC_UNSUPPORTED = 'This WhatsApp message isn’t available here';

export function friendlyWhatsAppBody(body, meta) {
  const text = String(body || '').trim();
  const bracket = text.match(/^\[(.+?) message\]$/i);
  if (!bracket) return body == null ? '' : String(body);
  const kind = String(bracket[1] || '').trim().toLowerCase().replace(/\s+/g, '_');
  if (kind === 'edit' || kind === 'reaction') return text;
  const inner = meta && typeof meta === 'object' ? String(meta.unsupported_type || meta.type || '') : '';
  const innerKey = inner.trim().toLowerCase().replace(/\s+/g, '_');
  return KIND_LABELS[innerKey] || KIND_LABELS[kind] || GENERIC_UNSUPPORTED;
}

/** Hide leftover Cloud API edit events stored as a fake bubble. */
export function isEditPlaceholder(row) {
  const text = String(row?.body || row?.summary || '').trim();
  return /^\[edit message\]$/i.test(text);
}

export function isReactionPlaceholder(row) {
  const text = String(row?.body || row?.summary || '').trim();
  return /^\[reaction message\]$/i.test(text);
}

export function isEditedMessage(meta) {
  if (!meta || typeof meta !== 'object') return false;
  return meta.edited === true || !!meta.edited_at;
}

export function reactionEmojis(meta) {
  if (!meta || !Array.isArray(meta.reactions)) return [];
  const seen = [];
  for (const row of meta.reactions) {
    const emoji = row && row.emoji ? String(row.emoji) : '';
    if (emoji && !seen.includes(emoji)) seen.push(emoji);
  }
  return seen;
}

function mergeReactions(meta, emoji, from = 'in') {
  const current = Array.isArray(meta.reactions)
    ? meta.reactions.filter((row) => row && row.from !== from)
    : [];
  if (emoji) current.push({ emoji, from });
  return { ...meta, reactions: current };
}

/**
 * Drop leftover "[edit message]" / "[reaction message]" bubbles.
 * Edits stamp Edited on the previous inbound message.
 * Reactions with a stored emoji attach to the previous bubble.
 */
function isChatBubble(row) {
  if (!row || row.type == null) return true;
  return row.type === 'message' || row.type === 'call' || row.type === 'note';
}

export function foldEditPlaceholders(messages) {
  const kept = [];
  for (const msg of messages || []) {
    if (isEditPlaceholder(msg)) {
      for (let i = kept.length - 1; i >= 0; i -= 1) {
        const prev = kept[i];
        if (!isChatBubble(prev)) continue;
        const dir = prev.direction || prev.meta?.direction;
        if (dir === 'out') continue;
        kept[i] = {
          ...prev,
          meta: {
            ...(prev.meta && typeof prev.meta === 'object' ? prev.meta : {}),
            edited: true,
            edited_at: prev.meta?.edited_at || msg.created_at || msg.at || true,
          },
        };
        break;
      }
      continue;
    }
    if (isReactionPlaceholder(msg)) {
      const emoji = String(msg.meta?.emoji || msg.meta?.reaction_emoji || msg.meta?.reaction?.emoji || '').trim();
      if (emoji && kept.length) {
        for (let i = kept.length - 1; i >= 0; i -= 1) {
          if (!isChatBubble(kept[i])) continue;
          const prev = kept[i];
          kept[i] = {
            ...prev,
            meta: mergeReactions(prev.meta && typeof prev.meta === 'object' ? prev.meta : {}, emoji),
          };
          break;
        }
      }
      continue;
    }
    kept.push(msg);
  }
  return kept;
}
