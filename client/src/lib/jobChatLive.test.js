import { describe, it, expect, vi, afterEach } from 'vitest';
import { applyMessagesIfChanged, emitJobChatRefresh, messagesSignature, sameMessages, JOB_CHAT_REFRESH_EVENT } from './jobChatLive.js';

describe('jobChatLive', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('treats the same thread as unchanged', () => {
    const a = [{ id: 1, body: 'hi' }, { id: 2, body: 'ok' }];
    expect(sameMessages(a, [{ id: 1, body: 'hi' }, { id: 2, body: 'ok' }])).toBe(true);
    expect(sameMessages(a, [{ id: 1, body: 'hi' }, { id: 3, body: 'later' }])).toBe(false);
    expect(messagesSignature([])).toBe('0');
  });

  it('broadcasts unread Job Chat job ids so an open job can refresh', () => {
    const spy = vi.spyOn(window, 'dispatchEvent');
    emitJobChatRefresh([
      { kind: 'job_chat', job_id: 8, read_at: null },
      { kind: 'job_chat', job_id: '8', read_at: null },
      { kind: 'job_chat', job_id: 9, read_at: '2026-12-04' },
      { kind: 'quote_accepted', job_id: 8, read_at: null },
    ]);
    expect(spy).toHaveBeenCalledTimes(1);
    const event = spy.mock.calls[0][0];
    expect(event.type).toBe(JOB_CHAT_REFRESH_EVENT);
    expect(event.detail.jobIds).toEqual([8]);
  });

  it('does not wipe the thread if the poll payload has no messages array', () => {
    const setMessages = vi.fn();
    applyMessagesIfChanged(setMessages, undefined);
    expect(setMessages).not.toHaveBeenCalled();
  });

  it('does not broadcast when there is no unread Job Chat', () => {
    const spy = vi.spyOn(window, 'dispatchEvent');
    emitJobChatRefresh([{ kind: 'team_chat', read_at: null }]);
    expect(spy).not.toHaveBeenCalled();
  });
});
