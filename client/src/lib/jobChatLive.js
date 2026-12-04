import { useEffect } from 'react';
import { api } from './api';

export const JOB_CHAT_POLL_MS = 5000;
export const JOB_CHAT_REFRESH_EVENT = 'pdr:job-chat-refresh';

export function messagesSignature(messages) {
  if (!Array.isArray(messages) || !messages.length) return '0';
  const last = messages[messages.length - 1];
  return `${messages.length}:${last?.id ?? ''}:${last?.body ?? ''}`;
}

export function sameMessages(current, next) {
  return messagesSignature(current) === messagesSignature(next);
}

/** Tell an open job card to pull Job Chat without closing the modal. */
export function emitJobChatRefresh(notifications) {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  const jobIds = [...new Set(
    (Array.isArray(notifications) ? notifications : [])
      .filter((row) => row && row.kind === 'job_chat' && !row.read_at && row.job_id)
      .map((row) => Number(row.job_id))
      .filter((id) => Number.isInteger(id) && id > 0),
  )];
  if (!jobIds.length) return;
  window.dispatchEvent(new CustomEvent(JOB_CHAT_REFRESH_EVENT, { detail: { jobIds } }));
}

export function applyMessagesIfChanged(setMessages, next) {
  if (!Array.isArray(next)) return;
  setMessages((prev) => (sameMessages(prev, next) ? prev : next));
}

/**
 * Keep Job Chat current while the job is already open. Polls a light
 * messages endpoint, and also refreshes when the bell sees a Job Chat
 * alert for this job or the window is focused.
 */
export function useLiveJobMessages(jobId, path, setMessages) {
  useEffect(() => {
    if (!jobId || !path) return undefined;
    let cancelled = false;
    const refresh = async () => {
      try {
        const data = await api.get(path);
        if (cancelled) return;
        applyMessagesIfChanged(setMessages, data.messages);
      } catch {
        /* keep the thread already on screen */
      }
    };
    const onBell = (event) => {
      const ids = event?.detail?.jobIds || [];
      if (ids.length && !ids.includes(Number(jobId))) return;
      refresh();
    };
    window.addEventListener(JOB_CHAT_REFRESH_EVENT, onBell);
    window.addEventListener('focus', refresh);
    const timer = window.setInterval(refresh, JOB_CHAT_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener(JOB_CHAT_REFRESH_EVENT, onBell);
      window.removeEventListener('focus', refresh);
    };
  }, [jobId, path, setMessages]);
}
