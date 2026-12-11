/**
 * Shared inbound chat inbox (WhatsApp, Facebook Messenger, SMS, email).
 * Office converts a thread to a lead when it is a roofing enquiry.
 */
const fs = require('fs');
const path = require('path');
const { Op, literal } = require('sequelize');
const {
  WhatsAppThread,
  WhatsAppMessage,
  Message,
  Customer,
  Lead,
  User,
} = require('../models');
const { ingestInbound, matchCustomer } = require('./messenger');
const whatsapp = require('../integrations/whatsapp');
const meta = require('../integrations/meta');
const email = require('../integrations/email');

const INBOX_CHANNELS = Object.freeze(['whatsapp', 'facebook', 'sms', 'email']);

function normalizeChannel(raw) {
  const channel = String(raw || 'whatsapp').toLowerCase();
  return INBOX_CHANNELS.includes(channel) ? channel : 'whatsapp';
}
const customerFiles = require('../customerFiles');
const { DATA_DIR, plain } = require('../db');
const { normalisePhone } = require('../phone');
const { safeNotify, notifyOffice } = require('../notifications');
const whatsappConsent = require('./whatsappConsent');
const {
  isEditPlaceholder,
  isReactionPlaceholder,
  isPlaceholderEditBody,
  isPlaceholderReactionBody,
  foldWhatsAppEditPlaceholders,
  mergeMessageReactions,
  displayWhatsAppBody,
} = require('../whatsappInbound');

const STORE_MIME = Object.freeze({
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'application/pdf': 'pdf',
  'video/mp4': 'mp4',
  'video/3gpp': '3gp',
  'audio/ogg': 'ogg',
  'audio/opus': 'opus',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/aac': 'aac',
  'audio/amr': 'amr',
});

function displayPhone(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  return s.startsWith('+') ? s : `+${s.replace(/^\+/, '')}`;
}

function threadPhoneKey(raw) {
  return normalisePhone(raw) || whatsapp.waNumber(raw) || String(raw || '').replace(/\D/g, '');
}

function identityKey(channel, raw) {
  if (channel === 'facebook') return String(raw || '').trim();
  if (channel === 'email') return email.extractEmail(raw) || String(raw || '').trim().toLowerCase();
  return threadPhoneKey(raw);
}

function displayIdentity(channel, raw, name) {
  if (channel === 'facebook') return String(name || raw || 'Facebook contact').trim();
  if (channel === 'email') return email.extractEmail(raw) || String(raw || '').trim();
  return displayPhone(raw);
}

function matchArgs(channel, shown) {
  if (channel === 'facebook') return null;
  if (channel === 'email') return { email: shown };
  return { phone: shown };
}

function previewOf(body) {
  return String(body || '').replace(/\s+/g, ' ').trim().slice(0, 240);
}

function fallbackBody(body, meta) {
  const text = String(body || '').trim();
  if (text) return String(body);
  const type = meta && typeof meta === 'object' ? String(meta.type || '') : '';
  const mime = meta && typeof meta === 'object' ? String(meta.mime || '') : '';
  if (type === 'sticker') return 'Sticker';
  if (type === 'image' || mime.startsWith('image/')) return 'Photo';
  return 'Message';
}

function liveInboxChannels(connections) {
  if (!connections || typeof connections !== 'object' || !Object.keys(connections).length) return null;
  return INBOX_CHANNELS.filter((ch) => connections[ch] && connections[ch].connected);
}

async function matchedCustomerName(customerId) {
  if (!customerId) return null;
  const row = await Customer.findByPk(customerId, { attributes: ['id', 'name'] });
  return row ? { id: row.id, name: row.name } : null;
}

function serializeThread(row, extras = {}) {
  const o = plain(row);
  return {
    id: o.id,
    channel: o.channel || 'whatsapp',
    phone: o.display_phone,
    name: o.display_name,
    status: o.status,
    matched_customer_id: o.matched_customer_id || null,
    matched_customer_name: extras.matched_customer_name || null,
    customer_id: o.customer_id || null,
    lead_id: o.lead_id || null,
    last_message_at: o.last_message_at,
    last_preview: (isPlaceholderEditBody(o.last_preview) || isPlaceholderReactionBody(o.last_preview))
      ? ''
      : displayWhatsAppBody(o.last_preview, o.last_preview_meta || o.meta),
    unread_count: o.unread_count || 0,
    created_at: o.created_at,
  };
}

function serializeMessage(row) {
  const o = plain(row);
  return {
    id: o.id,
    direction: o.direction,
    body: displayWhatsAppBody(o.body, o.meta),
    meta: o.meta && typeof o.meta === 'object' ? o.meta : {},
    status: o.status,
    user_name: o.User?.name || o.user_name || null,
    created_at: o.created_at,
  };
}

async function findStoredByWaId(waId) {
  if (!waId) return { waRow: null, crmRow: null };
  const waRow = await WhatsAppMessage.findOne({
    where: { meta: { [Op.contains]: { wa_id: waId } } },
    order: [['id', 'DESC']],
  });
  const crmRow = await Message.findOne({
    where: {
      channel: 'whatsapp',
      [Op.or]: [
        { meta: { [Op.contains]: { wa_id: waId } } },
        ...(waRow ? [{ meta: { [Op.contains]: { conversation_message_id: waRow.id } } }] : []),
      ],
    },
    order: [['id', 'DESC']],
  });
  return { waRow, crmRow };
}

/**
 * Customer edited a WhatsApp message. Update the original bubble in place
 * (WhatsApp shows "Edited" on the same message, not a new one).
 */
async function applyWhatsAppEdit({ name = null, phone = null, originalWaId = null, body = '', inner = null, eventId = null } = {}) {
  const text = String(body || '').trim();
  const placeholder = !text || isPlaceholderEditBody(text);
  const { waRow, crmRow } = await findStoredByWaId(originalWaId);

  if (!waRow) {
    if (placeholder) {
      whatsapp.logWhatsApp?.('info', 'edit_skipped', { reason: 'no_original', originalWaId });
      return { skipped: true };
    }
    const mediaRef = inner ? whatsapp.inboundMediaRef(inner) : null;
    return ingestWhatsAppMessage({
      name,
      phone,
      body: text,
      meta: {
        wa_id: originalWaId || eventId || null,
        type: (inner && inner.type) || 'text',
        edited: true,
        edited_at: new Date().toISOString(),
        ...(mediaRef ? { media_id: mediaRef.id } : {}),
      },
    });
  }

  const nextMeta = {
    ...(waRow.meta && typeof waRow.meta === 'object' ? waRow.meta : {}),
    edited: true,
    edited_at: new Date().toISOString(),
    ...(eventId ? { edit_wa_id: eventId } : {}),
  };
  if (inner && inner.type) nextMeta.type = inner.type;
  const patch = { meta: nextMeta };
  if (!placeholder) patch.body = text;
  if (typeof waRow.update === 'function') await waRow.update(patch);
  else await WhatsAppMessage.update(patch, { where: { id: waRow.id } });

  if (crmRow) {
    const crmMeta = {
      ...(crmRow.meta && typeof crmRow.meta === 'object' ? crmRow.meta : {}),
      edited: true,
      edited_at: nextMeta.edited_at,
    };
    const crmPatch = { meta: crmMeta };
    if (!placeholder) crmPatch.body = text;
    if (typeof crmRow.update === 'function') await crmRow.update(crmPatch);
    else await Message.update(crmPatch, { where: { id: crmRow.id } });
  }

  if (!placeholder) {
    const thread = await WhatsAppThread.findByPk(waRow.thread_id);
    if (thread) {
      const last = await WhatsAppMessage.findOne({
        where: { thread_id: thread.id },
        order: [['id', 'DESC']],
      });
      if (last && last.id === waRow.id) {
        await thread.update({ last_preview: previewOf(text) });
      }
    }
  }

  return {
    threadId: waRow.thread_id,
    messageId: waRow.id,
    customerMessageId: crmRow ? crmRow.id : null,
    edited: true,
  };
}

/**
 * Customer reacted to a WhatsApp message. Attach the emoji to the original
 * bubble (WhatsApp does not add a new "[reaction message]" row).
 */
async function applyWhatsAppReaction({ originalWaId = null, emoji = '', eventId = null, from = 'in' } = {}) {
  const { waRow, crmRow } = await findStoredByWaId(originalWaId);
  if (!waRow) {
    whatsapp.logWhatsApp?.('info', 'reaction_skipped', { reason: 'no_original', originalWaId, emoji });
    return { skipped: true };
  }
  const nextMeta = mergeMessageReactions(
    waRow.meta && typeof waRow.meta === 'object' ? waRow.meta : {},
    { emoji, from, eventId },
  );
  if (typeof waRow.update === 'function') await waRow.update({ meta: nextMeta });
  else await WhatsAppMessage.update({ meta: nextMeta }, { where: { id: waRow.id } });

  if (crmRow) {
    const crmMeta = mergeMessageReactions(
      crmRow.meta && typeof crmRow.meta === 'object' ? crmRow.meta : {},
      { emoji, from, eventId },
    );
    if (typeof crmRow.update === 'function') await crmRow.update({ meta: crmMeta });
    else await Message.update({ meta: crmMeta }, { where: { id: crmRow.id } });
  }

  return {
    threadId: waRow.thread_id,
    messageId: waRow.id,
    customerMessageId: crmRow ? crmRow.id : null,
    reacted: true,
    emoji,
  };
}

async function existingCustomerId(id) {
  const n = Number(id);
  if (!Number.isInteger(n) || n < 1) return null;
  const row = await Customer.findByPk(n, { attributes: ['id'] });
  return row ? n : null;
}

/**
 * Meta re-delivers a webhook (for up to 7 days) when it does not get a 200 in
 * time. The WhatsApp message id is unique, so a second delivery of the same id
 * on the same chat is a repeat and must not create a second bubble, unread
 * count or notification. A failed lookup is treated as "not a repeat".
 * @param {number} threadId
 * @param {string|null|undefined} waId
 * @returns {Promise<object|null>}
 */
async function findDuplicateInbound(threadId, waId) {
  if (!threadId || !waId) return null;
  try {
    const row = await WhatsAppMessage.findOne({
      where: {
        thread_id: threadId,
        direction: 'in',
        meta: { [Op.contains]: { wa_id: String(waId) } },
      },
      attributes: ['id', 'thread_id', 'direction', 'meta'],
    });
    /** Trust the row only if it really carries this id. */
    return row && row.meta && row.meta.wa_id === String(waId) && row.direction === 'in' ? row : null;
  } catch (err) {
    whatsapp.logWhatsApp?.('error', 'duplicate_check_failed', { error: String(err.message) });
    return null;
  }
}

const SERVICE_WINDOW_MS = 24 * 3600 * 1000;

/**
 * Meta's customer service window: free-text replies are only delivered within
 * 24 hours of the customer's last WhatsApp message. Outside it, only an
 * approved template can be sent.
 * @param {Array<{ direction: string, created_at: string|Date, body?: string, meta?: object }>} rows
 * @param {number} [now]
 * @returns {{ open: boolean, last_inbound_at: string|null, expires_at: string|null }}
 */
function serviceWindow(rows, now = Date.now()) {
  let last = 0;
  for (const row of rows || []) {
    if (!row || row.direction !== 'in') continue;
    if (isEditPlaceholder(row) || isReactionPlaceholder(row)) continue;
    const at = new Date(row.created_at).getTime();
    if (Number.isFinite(at) && at > last) last = at;
  }
  if (!last) return { open: false, last_inbound_at: null, expires_at: null };
  const expires = last + SERVICE_WINDOW_MS;
  return {
    open: expires > now,
    last_inbound_at: new Date(last).toISOString(),
    expires_at: new Date(expires).toISOString(),
  };
}

async function ingestChannelMessage({ channel = 'whatsapp', name = null, phone = null, body = '', meta = {} }) {
  const ch = normalizeChannel(channel);
  const key = identityKey(ch, phone);
  if (!key) throw new Error('Message has no sender id');
  const shown = displayIdentity(ch, phone, name);
  const label = String(name || '').trim() || shown;
  const storedBody = fallbackBody(body, meta);
  const snippet = previewOf(storedBody);
  const match = matchArgs(ch, shown);
  const matchedId = match ? await existingCustomerId(await matchCustomer(match)) : null;

  let thread = await WhatsAppThread.findOne({ where: { channel: ch, phone: key } });
  if (thread && ch === 'whatsapp') {
    const repeat = await findDuplicateInbound(thread.id, meta && meta.wa_id);
    if (repeat) {
      return {
        duplicate: true,
        threadId: thread.id,
        messageId: repeat.id,
        customerMessageId: null,
        customerId: null,
        leadId: thread.lead_id || null,
        status: thread.status,
      };
    }
  }
  if (!thread) {
    thread = await WhatsAppThread.create({
      channel: ch,
      phone: key,
      display_phone: shown,
      display_name: label,
      status: 'pending',
      matched_customer_id: matchedId,
      last_message_at: new Date(),
      last_preview: snippet,
      unread_count: 1,
    });
  } else {
    const liveCustomer = await existingCustomerId(thread.customer_id);
    const liveMatched = await existingCustomerId(thread.matched_customer_id);
    const patch = {
      last_message_at: new Date(),
      last_preview: snippet,
      unread_count: thread.status === 'ignored' ? thread.unread_count : (Number(thread.unread_count) || 0) + 1,
    };
    if (label && thread.display_name === thread.display_phone) patch.display_name = label;
    if (thread.customer_id && !liveCustomer) {
      patch.customer_id = null;
      patch.lead_id = null;
      if (thread.status === 'converted') patch.status = 'pending';
    }
    if (thread.matched_customer_id && !liveMatched) patch.matched_customer_id = matchedId || null;
    else if (matchedId && !thread.matched_customer_id) patch.matched_customer_id = matchedId;
    await thread.update(patch);
    await thread.reload();
  }

  const incoming = meta && typeof meta === 'object' ? meta : {};
  if (incoming.type === 'edit' && incoming.original_wa_id) {
    const edited = await applyInboundEdit(thread, incoming.original_wa_id, storedBody);
    if (edited) {
      await scheduleAnalysis(thread, shown, incoming);
      return { threadId: thread.id, messageId: edited.id, edited: true, customerId: null, leadId: thread.lead_id || null, status: thread.status };
    }
  }
  let waMsg;
  try {
    waMsg = await WhatsAppMessage.create({
      thread_id: thread.id,
      direction: 'in',
      body: storedBody,
      meta: incoming,
      status: 'received',
    });
  } catch (err) {
    if (err.name === 'SequelizeUniqueConstraintError') {
      return { threadId: thread.id, messageId: null, duplicate: true, customerId: null, leadId: thread.lead_id || null, status: thread.status };
    }
    throw err;
  }

  let customerMessageId = null;
  const liveLinked = await existingCustomerId(thread.customer_id);
  const liveMatched = await existingCustomerId(thread.matched_customer_id);
  const crmCustomerId = thread.status === 'ignored'
    ? null
    : (liveLinked || matchedId || liveMatched || null);
  if (crmCustomerId) {
    const ingested = await ingestInbound({
      source: ch,
      channel: ch,
      name: label,
      phone: ch === 'facebook' || ch === 'email' ? null : shown,
      email: ch === 'email' ? shown : undefined,
      body: storedBody,
      meta: { ...meta, conversation_thread_id: thread.id, conversation_message_id: waMsg.id },
      customerId: crmCustomerId,
      createLead: false,
    });
    customerMessageId = ingested.messageId || null;
  }

  if (thread.status !== 'ignored') {
    await safeNotify(() => notifyOffice({
      kind: 'whatsapp_message',
      message: `${thread.display_name}: ${snippet}`,
      entity_type: 'conversation_thread',
      entity_id: thread.id,
    }));
  }

  if (thread.status !== 'ignored' && (thread.channel || 'whatsapp') === 'whatsapp' && !['reaction', 'sticker', 'video', 'unsupported'].includes(String(incoming.type || ''))) {
    await scheduleAnalysis(thread, shown, incoming);
  }

  return {
    threadId: thread.id,
    messageId: waMsg.id,
    customerMessageId,
    customerId: crmCustomerId,
    leadId: thread.lead_id || null,
    status: thread.status,
  };
}

async function applyInboundEdit(thread, originalWaId, body) {
  const sequelize = WhatsAppMessage.sequelize;
  const original = await WhatsAppMessage.findOne({
    where: sequelize.and(
      { thread_id: thread.id, direction: 'in' },
      sequelize.literal(`meta->>'wa_id' = ${sequelize.escape(String(originalWaId))}`),
    ),
  });
  if (!original) return null;
  const prev = original.meta && typeof original.meta === 'object' ? original.meta : {};
  await original.update({ body, meta: { ...prev, edited: true } });
  return original;
}

async function scheduleAnalysis(thread, phone, meta) {
  try {
    const { getSetting } = require('../db');
    const { scheduleThread } = require('./assistantClient');
    const mode = (await getSetting('ai_enquiry_automation')) || 'shadow';
    await scheduleThread({
      thread_id: thread.id,
      channel: thread.channel || 'whatsapp',
      mode,
      sender: { name: thread.display_name, phone },
      message: {
        type: meta.type || 'text',
        body: thread.last_preview,
        transcript: meta.transcript || null,
        transcript_failed: !!meta.transcript_error,
      },
    });
  } catch {
    /* the inbox still has the message */
  }
}

function ingestWhatsAppMessage(payload) {
  return ingestChannelMessage({ ...payload, channel: 'whatsapp' });
}

async function attachInboundMedia(msg, result) {
  const ref = whatsapp.inboundMediaRef(msg);
  if (!ref || !result?.messageId) return;
  if (typeof WhatsAppMessage.count === 'function') {
    const recent = await WhatsAppMessage.count({
      where: {
        thread_id: result.threadId,
        [Op.and]: [
          literal("meta->>'media_id' IS NOT NULL"),
          literal("created_at > now() - interval '1 hour'"),
        ],
      },
    });
    if (recent >= 30) {
      whatsapp.logWhatsApp('info', 'inbound_media_skipped', { reason: 'hourly_cap', thread_id: result.threadId });
      return;
    }
  }
  if (!whatsapp.isConfigured()) {
    whatsapp.logWhatsApp('info', 'inbound_media_skipped', { reason: 'not_configured', type: ref.type });
    return;
  }
  try {
    const downloaded = await whatsapp.downloadMedia(ref.id);
    const mime = String(downloaded.mime || ref.mime || '').split(';')[0].trim().toLowerCase();
    const ext = STORE_MIME[mime];
    if (!ext) {
      whatsapp.logWhatsApp('info', 'inbound_media_skipped', { reason: 'unsupported_mime', mime, type: ref.type });
      return;
    }
    const stored_name = `wa-${result.threadId}-${result.messageId}.${ext}`;
    const filesDir = path.join(DATA_DIR, 'files');
    fs.mkdirSync(filesDir, { recursive: true });
    fs.writeFileSync(path.join(filesDir, stored_name), downloaded.buffer);

    const waRow = await WhatsAppMessage.findByPk(result.messageId);
    const nextMeta = {
      ...(waRow && waRow.meta && typeof waRow.meta === 'object' ? waRow.meta : {}),
      media_id: ref.id,
      mime,
      stored_name,
      type: ref.type,
      ...(ref.filename ? { filename: ref.filename } : {}),
    };

    if (result.customerId && customerFiles.ALLOWED_MIME[mime]) {
      const stored = await customerFiles.addFile(result.customerId, null, {
        buffer: downloaded.buffer,
        mimetype: mime,
        originalname: ref.filename || stored_name,
        size: downloaded.buffer.length,
      }, { source: 'customer', leadId: result.leadId });
      if (stored.file) nextMeta.file_id = stored.file.id;
    }

    if (String(ref.type || '').startsWith('audio') || String(mime).startsWith('audio')) {
      if (downloaded.buffer.length > 750000) {
        nextMeta.transcript_error = 'longer than 3 minutes';
      } else {
        try {
          const heard = await require('../integrations/ai').transcribe(downloaded.buffer, mime);
          if (heard && heard.text) nextMeta.transcript = heard.text;
          else nextMeta.transcript_error = 'transcription unavailable';
        } catch (err) {
          nextMeta.transcript_error = 'transcription failed';
        }
      }
    }
    await WhatsAppMessage.update({ meta: nextMeta }, { where: { id: result.messageId } });
    if (result.customerMessageId) {
      const crmRow = await Message.findByPk(result.customerMessageId);
      const prev = crmRow && crmRow.meta && typeof crmRow.meta === 'object' ? crmRow.meta : {};
      await Message.update({
        meta: {
          ...prev,
          ...nextMeta,
          conversation_thread_id: result.threadId,
          conversation_message_id: result.messageId,
        },
        body: fallbackBody(crmRow && crmRow.body, nextMeta),
      }, { where: { id: result.customerMessageId } });
    }
    whatsapp.logWhatsApp('info', 'inbound_media_saved', { thread_id: result.threadId, type: ref.type });
  } catch (err) {
    whatsapp.logWhatsApp('error', 'inbound_media_failed', { error: String(err.message), type: ref.type });
  }
}

async function listThreads(status = 'pending', channel = 'all', connections = null) {
  const live = liveInboxChannels(connections);
  const empty = {
    threads: [],
    counts: { pending: 0, converted: 0, ignored: 0 },
  };
  if (live && live.length === 0) return empty;
  if (channel && channel !== 'all') {
    const ch = normalizeChannel(channel);
    if (live && !live.includes(ch)) return empty;
  }
  const where = {};
  if (status && status !== 'all') where.status = status;
  if (channel && channel !== 'all') where.channel = normalizeChannel(channel);
  else if (live) where.channel = { [Op.in]: live };
  const rows = await WhatsAppThread.findAll({
    where,
    order: [['last_message_at', 'DESC'], ['id', 'DESC']],
    limit: 200,
  });
  if (!channel || channel === 'all') {
    const rank = { whatsapp: 0, email: 1, facebook: 2, sms: 3 };
    rows.sort((a, b) => {
      const byChannel = (rank[a.channel] ?? 9) - (rank[b.channel] ?? 9);
      if (byChannel !== 0) return byChannel;
      const aAt = a.last_message_at ? new Date(a.last_message_at).getTime() : 0;
      const bAt = b.last_message_at ? new Date(b.last_message_at).getTime() : 0;
      return bAt - aAt;
    });
  }
  const countWhere = {};
  if (channel && channel !== 'all') countWhere.channel = normalizeChannel(channel);
  else if (live) countWhere.channel = { [Op.in]: live };
  const counts = {
    pending: await WhatsAppThread.count({ where: { ...countWhere, status: 'pending' } }),
    converted: await WhatsAppThread.count({ where: { ...countWhere, status: 'converted' } }),
    ignored: await WhatsAppThread.count({ where: { ...countWhere, status: 'ignored' } }),
  };
  const names = {};
  const ids = [...new Set(rows.map((r) => r.matched_customer_id || r.customer_id).filter(Boolean))];
  if (ids.length) {
    const customers = await Customer.findAll({ where: { id: { [Op.in]: ids } }, attributes: ['id', 'name'] });
    for (const c of customers) names[c.id] = c.name;
  }
  return {
    threads: rows.map((row) => serializeThread(row, {
      matched_customer_name: names[row.matched_customer_id] || names[row.customer_id] || null,
    })),
    counts,
  };
}

function parseThreadId(threadId) {
  const id = Number(threadId);
  if (!Number.isInteger(id) || id <= 0) return null;
  return id;
}

async function getThread(threadId) {
  const id = parseThreadId(threadId);
  if (!id) return { error: 'Chat not found', status: 404 };
  const thread = await WhatsAppThread.findByPk(id);
  if (!thread) return { error: 'Chat not found', status: 404 };
  const messages = await WhatsAppMessage.findAll({
    where: { thread_id: thread.id },
    include: [{ model: User, attributes: ['name'], required: false }],
    order: [['created_at', 'ASC'], ['id', 'ASC']],
  });
  if (thread.unread_count) await thread.update({ unread_count: 0 });
  const matched = await matchedCustomerName(thread.matched_customer_id || thread.customer_id);
  const serialized = serializeThread(thread, { matched_customer_name: matched && matched.name });
  serialized.unread_count = 0;
  const plainMessages = messages.map(plain);
  if (normalizeChannel(thread.channel) === 'whatsapp') {
    serialized.service_window = serviceWindow(plainMessages);
    serialized.whatsapp_opted_out = await whatsappConsent.isOptedOut(thread.phone);
  }
  return {
    thread: serialized,
    messages: foldWhatsAppEditPlaceholders(plainMessages).map(serializeMessage),
  };
}

async function setThreadStatus(threadId, status) {
  const thread = await WhatsAppThread.findByPk(threadId);
  if (!thread) return { error: 'Chat not found', status: 404 };
  if (thread.status === 'converted' && status === 'ignored') {
    return { error: 'This chat is already a lead', status: 409 };
  }
  await thread.update({ status, unread_count: status === 'ignored' ? 0 : thread.unread_count });
  return getThread(threadId);
}

/**
 * Permanently remove chats marked Not a lead. Converted leads and Needs
 * review chats are never deleted.
 */
async function deleteNotLeadThreads(channel = 'whatsapp') {
  const ch = channel && channel !== 'all' ? normalizeChannel(channel) : 'whatsapp';
  const threads = await WhatsAppThread.findAll({
    where: { status: 'ignored', channel: ch },
    attributes: ['id'],
  });
  const ids = threads.map((row) => Number(row.id)).filter((id) => Number.isInteger(id) && id > 0);
  if (!ids.length) return { deleted: 0, channel: ch };
  await WhatsAppMessage.destroy({ where: { thread_id: { [Op.in]: ids } } });
  const deleted = await WhatsAppThread.destroy({
    where: { id: { [Op.in]: ids }, status: 'ignored', channel: ch },
  });
  try {
    const { Notification } = require('../models');
    await Notification.destroy({
      where: {
        kind: 'whatsapp_message',
        entity_type: 'conversation_thread',
        entity_id: { [Op.in]: ids },
      },
    });
  } catch (err) {
    console.error('[messages] could not clear chat notifications', err.message);
  }
  return { deleted: Number(deleted) || ids.length, channel: ch };
}

async function copyThreadMessagesToCustomer(thread, customerId, leadId) {
  const rows = await WhatsAppMessage.findAll({
    where: { thread_id: thread.id },
    order: [['created_at', 'ASC'], ['id', 'ASC']],
  });
  const existing = await Message.findAll({
    where: { customer_id: customerId, channel: thread.channel || 'whatsapp' },
    attributes: ['id', 'meta'],
  });
  const copiedIds = new Set(
    existing
      .map((row) => row.meta && typeof row.meta === 'object' ? Number(row.meta.conversation_message_id) : null)
      .filter((id) => Number.isFinite(id)),
  );
  for (const row of rows) {
    if (copiedIds.has(Number(row.id))) continue;
    const copied = plain(row);
    if (isEditPlaceholder(copied) || isReactionPlaceholder(copied)) continue;
    const meta = row.meta && typeof row.meta === 'object' ? { ...row.meta } : {};
    if (meta.stored_name && !meta.file_id) {
      const disk = path.join(DATA_DIR, 'files', meta.stored_name);
      if (fs.existsSync(disk) && meta.mime && customerFiles.ALLOWED_MIME[meta.mime]) {
        const buffer = fs.readFileSync(disk);
        const stored = await customerFiles.addFile(customerId, null, {
          buffer,
          mimetype: meta.mime,
          originalname: meta.stored_name,
          size: buffer.length,
        }, { source: 'customer', leadId });
        if (stored.file) meta.file_id = stored.file.id;
      }
    }
    await Message.create({
      customer_id: customerId,
      direction: row.direction,
      channel: thread.channel || 'whatsapp',
      body: row.body,
      meta: { ...meta, conversation_thread_id: thread.id, conversation_message_id: row.id },
      status: row.status || 'received',
      user_id: row.user_id || null,
      created_at: row.created_at,
    });
  }
}

async function convertThread(threadId, { name = null, customerId = null } = {}) {
  const id = parseThreadId(threadId);
  if (!id) return { error: 'Chat not found', status: 404 };
  const thread = await WhatsAppThread.findByPk(id);
  if (!thread) return { error: 'Chat not found', status: 404 };
  if (thread.status === 'converted') {
    return { already: true, customerId: thread.customer_id, leadId: thread.lead_id };
  }

  const knownId = await existingCustomerId(customerId || thread.customer_id || thread.matched_customer_id);
  const first = await WhatsAppMessage.findOne({
    where: { thread_id: thread.id, direction: 'in' },
    order: [['id', 'ASC']],
  });
  const channel = normalizeChannel(thread.channel);
  const body = (first && first.body) || thread.last_preview || 'Message enquiry';

  const ingested = await ingestInbound({
    source: channel,
    channel,
    name: String(name || thread.display_name || thread.display_phone),
    phone: channel === 'facebook' || channel === 'email' ? null : thread.display_phone,
    email: channel === 'email' ? (email.extractEmail(thread.display_phone) || thread.display_phone) : undefined,
    subject: channel === 'email' ? ((first && first.meta && first.meta.subject) || null) : undefined,
    body,
    createLead: true,
    forceNewLead: true,
    recordMessage: false,
    customerId: knownId || undefined,
    meta: {
      conversation_thread_id: thread.id,
      ...(channel === 'facebook' ? { psid: thread.phone } : {}),
    },
  });

  await copyThreadMessagesToCustomer(thread, ingested.customerId, ingested.leadId);
  await thread.update({
    status: 'converted',
    customer_id: ingested.customerId,
    lead_id: ingested.leadId,
    matched_customer_id: thread.matched_customer_id || ingested.customerId,
    unread_count: 0,
    display_name: String(name || thread.display_name),
  });

  return { already: false, customerId: ingested.customerId, leadId: ingested.leadId };
}

async function replyOnThread(threadId, body, userId) {
  const text = String(body || '').trim();
  if (!text) return { error: 'Message required', status: 400 };
  const thread = await WhatsAppThread.findByPk(threadId);
  if (!thread) return { error: 'Chat not found', status: 404 };
  const channel = normalizeChannel(thread.channel);
  let sent = { simulated: false };
  if (channel === 'whatsapp') {
    sent = await whatsapp.sendText(thread.display_phone, text);
  } else if (channel === 'facebook') {
    sent = await meta.sendPageMessage(thread.phone, text);
  } else if (channel === 'email') {
    sent = await email.send(thread.display_phone, 'Message from Paul Douglas Roofing', text);
  } else {
    return { error: 'SMS replies are not connected yet. Convert this to a lead to keep it on the customer record.', status: 400 };
  }
  const waMsg = await WhatsAppMessage.create({
    thread_id: thread.id,
    direction: 'out',
    body: text,
    meta: { wa_id: sent.wa_id || sent.id || null, psid: sent.psid || null },
    status: sent.simulated ? 'simulated' : 'sent',
    user_id: userId || null,
  });
  await thread.update({
    last_message_at: new Date(),
    last_preview: previewOf(text),
  });
  if (thread.customer_id) {
    await Message.create({
      customer_id: thread.customer_id,
      direction: 'out',
      channel,
      body: text,
      meta: {
        wa_id: sent.wa_id || sent.id || null,
        conversation_thread_id: thread.id,
        conversation_message_id: waMsg.id,
      },
      status: sent.simulated ? 'simulated' : 'sent',
      user_id: userId || null,
    });
  }
  return { message: serializeMessage(waMsg), simulated: !!sent.simulated };
}

module.exports = {
  INBOX_CHANNELS,
  ingestChannelMessage,
  ingestWhatsAppMessage,
  applyWhatsAppEdit,
  applyWhatsAppReaction,
  attachInboundMedia,
  listThreads,
  getThread,
  setThreadStatus,
  deleteNotLeadThreads,
  convertThread,
  replyOnThread,
  serializeThread,
  serviceWindow,
};
