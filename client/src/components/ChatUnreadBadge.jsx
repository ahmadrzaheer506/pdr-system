import React from 'react';
import { unreadBadgeLabel } from '../lib/notifications.js';

/** Count of unread Job Chat messages on a job card or list row. */
export default function ChatUnreadBadge({ count, size = 'md' }) {
  const label = unreadBadgeLabel(count);
  if (!label) return null;
  const compact = size === 'sm';
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center rounded-full bg-brand-500 font-semibold leading-none text-white ${
        compact ? 'h-4 min-w-4 px-1 text-[9px]' : 'h-[18px] min-w-[18px] px-1 text-[10px]'
      }`}
      aria-label={`${label} unread Job Chat ${Number(count) === 1 ? 'message' : 'messages'}`}
    >
      {label}
    </span>
  );
}
