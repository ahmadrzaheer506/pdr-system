import React from 'react';
import {
  Phone, Mail, MessageCircle, StickyNote, FileText, Briefcase, Receipt, Clock,
} from 'lucide-react';
import { fmtDateTime, fmtTimeAgo } from '../lib/api';
import { TIMELINE_LABELS, timelineChannelLabel, timelineStatusLabel } from '../lib/timeline';
import { websiteEnquiryView } from '../lib/websiteEnquiry.js';
import WebsiteEnquiryDetails from './WebsiteEnquiryDetails.jsx';
import ChannelIcon from './ChannelIcon.jsx';
import MessageMedia, { mediaKind, mediaUrl, shouldHideMediaCaption } from './MessageMedia.jsx';
import MessageReactionBadge from './MessageReactionBadge.jsx';
import { foldEditPlaceholders, isEditedMessage, reactionEmojis, friendlyWhatsAppBody } from '../lib/whatsappMessage.js';

const MEDIA_SUMMARY = {
  image: 'Photo',
  sticker: 'Sticker',
  video: 'Video',
  audio: 'Voice note',
  document: 'Document',
};

function humanMessageSummary(summary, meta) {
  const friendly = friendlyWhatsAppBody(summary, meta);
  if (friendly !== String(summary || '')) return friendly;
  const raw = String(summary || '').trim();
  const bracket = raw.match(/^\[(\w+)(?:\s+message)?\]$/i);
  if (bracket) {
    const key = bracket[1].toLowerCase();
    return MEDIA_SUMMARY[key] || raw;
  }
  return summary;
}

const ICONS = {
  message: MessageCircle,
  call: Phone,
  note: StickyNote,
  quote: FileText,
  job: Briefcase,
  invoice: Receipt,
};

const BADGE = {
  message: 'bg-sky-50 text-sky-700',
  call: 'bg-violet-50 text-violet-700',
  note: 'bg-amber-50 text-amber-800',
  quote: 'bg-indigo-50 text-indigo-700',
  job: 'bg-cyan-50 text-cyan-700',
  invoice: 'bg-orange-50 text-orange-700',
};

const BRANDED_CHANNELS = new Set(['whatsapp', 'facebook', 'facebook_lead', 'email', 'sms']);
const URL_SPLIT = /(https?:\/\/[^\s]+)/gi;

function MessageBody({ text, out }) {
  const parts = String(text).split(URL_SPLIT);
  return (
    <p className="min-w-0 break-words whitespace-pre-wrap">
      {parts.map((part, index) => (
        /^https?:\/\//i.test(part) ? (
          <a
            key={index}
            href={part.replace(/[),.]+$/, '')}
            target="_blank"
            rel="noreferrer"
            className={out ? 'font-medium text-white underline decoration-white/50 underline-offset-2' : 'font-medium text-sky-700 underline decoration-sky-300 underline-offset-2'}
          >
            {part}
          </a>
        ) : (
          <React.Fragment key={index}>{part}</React.Fragment>
        )
      ))}
    </p>
  );
}

function MessageBubble({ item, customerId }) {
  const out = item.meta?.direction === 'out';
  const channel = item.meta?.channel || 'message';
  const status = item.meta?.status;
  const statusLabel = timelineStatusLabel(status);
  const failed = status === 'failed' || status === 'error';
  const icons = { whatsapp: MessageCircle, email: Mail, facebook: MessageCircle, note: StickyNote, phone: Phone, sms: Phone };
  const Icon = icons[channel] || MessageCircle;
  const lead = { source: item.meta?.channel, message: item.summary, meta: item.meta };
  const enquiry = websiteEnquiryView(lead);
  const summary = humanMessageSummary(item.summary, item.meta);
  const kind = mediaKind(item.meta, summary);
  const hasFile = Boolean(mediaUrl(customerId, item.meta));
  const wideMedia = hasFile && (kind === 'audio' || kind === 'document' || kind === 'video');
  const photo = hasFile && kind === 'image';
  const bubbleWidth = enquiry
    ? 'w-full max-w-full'
    : wideMedia
      ? 'w-[min(100%,22rem)]'
      : photo
        ? 'w-fit max-w-[min(100%,18rem)]'
        : 'w-fit max-w-[min(100%,26rem)]';
  const reacted = reactionEmojis(item.meta).length > 0;
  return (
    <div className={`flex ${out ? 'justify-end' : 'justify-start'} ${reacted ? 'mb-2' : ''}`}>
      <div className={`relative ${bubbleWidth} min-w-0 rounded-2xl px-3 py-2 text-sm shadow-sm sm:px-3.5 sm:py-2.5 ${out ? 'rounded-br-md bg-emerald-600 text-white' : 'rounded-bl-md border border-slate-200 bg-white text-slate-800'}`}>
        <div className={`mb-1 flex flex-wrap items-center gap-1.5 text-[11px] ${out ? 'text-white/75' : 'text-slate-500'}`}>
          {BRANDED_CHANNELS.has(channel) ? <ChannelIcon channel={channel} size={14} /> : <Icon size={11} />}
          <span className="font-medium">{timelineChannelLabel(item)}</span>
          {statusLabel && (
            <span className={failed ? (out ? 'text-red-200' : 'text-red-600') : ''}>· {statusLabel}</span>
          )}
          <span>· {fmtDateTime(item.at)}{isEditedMessage(item.meta) ? <span className="italic"> · Edited</span> : null}</span>
        </div>
        {enquiry ? (
          <WebsiteEnquiryDetails className="mt-1.5" lead={lead} />
        ) : (
          <>
            <MessageMedia customerId={customerId} meta={item.meta} summary={summary} dark={out} />
            {summary && !shouldHideMediaCaption(summary, item.meta, customerId) && (
              <MessageBody text={summary} out={out} />
            )}
          </>
        )}
        {failed && item.meta?.error && (
          <p className={`text-[11px] mt-1.5 whitespace-pre-wrap ${out ? 'text-red-100/90' : 'text-red-700'}`}>{item.meta.error}</p>
        )}
        <MessageReactionBadge meta={item.meta} align={out ? 'out' : 'in'} />
      </div>
    </div>
  );
}

function RecordEvent({ item }) {
  const Icon = ICONS[item.type] || Clock;
  return (
    <div className="flex gap-3 rounded-lg border border-slate-100 bg-white px-3 py-2.5">
      <div className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${BADGE[item.type] || 'bg-slate-100 text-slate-600'}`}>
        <Icon size={15} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 flex-wrap">
          <span className={`badge !text-[10px] ${BADGE[item.type] || ''}`}>{TIMELINE_LABELS[item.type]}</span>
          <span className="text-[11px] text-slate-400">{fmtDateTime(item.at)}</span>
          {item.user_name && <span className="text-[11px] text-slate-400">· {item.user_name}</span>}
        </div>
        <p className={`text-sm mt-1 ${item.meta?.kind === 'quote_send_failed' ? 'text-red-700' : 'text-slate-700'}`}>{item.summary}</p>
      </div>
      <span className="hidden shrink-0 self-start text-[11px] text-slate-400 sm:inline">{fmtTimeAgo(item.at)}</span>
    </div>
  );
}

/**
 * Unified activity feed for requirement 2.3.
 * Empty feed keeps a default panel height; a long history scrolls inside a max height.
 */
export default function CustomerTimeline({ items, customerId }) {
  if (!items?.length) {
    return (
      <div
        className="flex min-h-64 items-center justify-center rounded-lg border border-dashed border-slate-200 bg-slate-50/60"
        role="region"
        aria-label="Activity timeline"
      >
        <p className="text-sm text-slate-400">No activity yet.</p>
      </div>
    );
  }
  return (
    <div
      className="space-y-2.5 p-1.5 sm:max-h-[32rem] sm:overflow-y-auto sm:overscroll-contain sm:[scrollbar-width:thin]"
      role="region"
      aria-label="Activity timeline"
    >
      {foldEditPlaceholders(items).map((item) => (
        item.type === 'message' || item.type === 'call' || item.type === 'note'
          ? <MessageBubble key={item.id} item={item} customerId={customerId} />
          : <RecordEvent key={item.id} item={item} />
      ))}
    </div>
  );
}
