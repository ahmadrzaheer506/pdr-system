import React from 'react';
import { reactionEmojis } from '../lib/whatsappMessage.js';

export default function MessageReactionBadge({ meta, align = 'in' }) {
  const emojis = reactionEmojis(meta);
  if (!emojis.length) return null;
  return (
    <span
      className={`absolute z-10 -bottom-2.5 ${align === 'out' ? 'left-2' : 'right-2'} inline-flex items-center gap-0.5 rounded-full border border-slate-200 bg-white px-1.5 py-[3px] text-[13px] leading-none shadow-sm`}
      aria-label={`Reaction ${emojis.join(' ')}`}
    >
      {emojis.map((emoji) => (
        <span key={emoji}>{emoji}</span>
      ))}
    </span>
  );
}
