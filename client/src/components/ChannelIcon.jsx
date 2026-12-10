import React from 'react';
import { Facebook, Mail, MessageCircle, MessageSquare } from 'lucide-react';

/** White WhatsApp mark on the green circle. */
function WhatsAppGlyph() {
  return (
    <svg viewBox="0 0 24 24" className="h-[55%] w-[55%]" aria-hidden="true">
      <path
        fill="currentColor"
        d="M12.04 2C6.58 2 2.15 6.4 2.15 11.83c0 1.74.46 3.44 1.34 4.94L2 22l5.39-1.41a10 10 0 0 0 4.65 1.18h.01c5.46 0 9.89-4.4 9.89-9.83C21.94 6.4 17.5 2 12.04 2zm5.76 13.9c-.24.68-1.4 1.3-1.94 1.38-.5.08-1.12.12-1.81-.11-.41-.14-.95-.31-1.63-.61-2.87-1.24-4.74-4.13-4.88-4.32-.14-.19-1.16-1.54-1.16-2.94s.73-2.09 1-2.37c.24-.28.64-.41 1.02-.41.12 0 .23 0 .33.01.3.01.44.03.64.49.24.58.82 2 .89 2.15.07.14.12.32.02.51-.09.19-.14.31-.28.48-.14.16-.29.36-.42.49-.14.14-.28.28-.12.55.16.27.72 1.19 1.55 1.93 1.06.95 1.96 1.25 2.24 1.39.28.14.44.12.6-.07.16-.19.7-.81.88-1.09.19-.28.37-.23.62-.14.26.09 1.63.77 1.91.91.28.14.46.21.53.32.07.12.07.68-.17 1.36z"
      />
    </svg>
  );
}

const CHANNEL_ICON = {
  whatsapp: { label: 'WhatsApp', bg: 'bg-[#25D366]', Icon: WhatsAppGlyph },
  facebook: { label: 'Facebook', bg: 'bg-[#1877F2]', Icon: Facebook },
  facebook_lead: { label: 'Facebook', bg: 'bg-[#1877F2]', Icon: Facebook },
  email: { label: 'Email', bg: 'bg-indigo-500', Icon: Mail },
  sms: { label: 'SMS', bg: 'bg-sky-600', Icon: MessageSquare },
};

/** Channel mark used in Messages and on enquiry cards. */
export default function ChannelIcon({ channel, size = 40 }) {
  const mark = CHANNEL_ICON[channel] || { label: 'Message', bg: 'bg-slate-500', Icon: MessageCircle };
  const Glyph = mark.Icon;
  const glyphSize = Math.round(size * 0.5);
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center rounded-full text-white ${mark.bg}`}
      style={{ width: size, height: size }}
      role="img"
      aria-label={mark.label}
    >
      <Glyph size={glyphSize} strokeWidth={2.25} />
    </span>
  );
}
