import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import AiTestChat from './AiTestChat.jsx';

const api = { get: vi.fn(), post: vi.fn(), del: vi.fn(), stream: vi.fn() };
let currentUser = { id: 1, role: 'OFFICE' };

vi.mock('../lib/api', () => ({
  api: { get: (...args) => api.get(...args), post: (...args) => api.post(...args), del: (...args) => api.del(...args), stream: (...args) => api.stream(...args) },
}));
vi.mock('../lib/auth.jsx', () => ({ useAuth: () => ({ user: currentUser }) }));
vi.mock('../components/ui.jsx', () => ({ PageLoading: () => <div>Loading</div> }));

const SESSION = { id: 's1', title: 'How many leads?', user_id: 1, own: true, user_name: 'Me', updated_at: '2026-12-08T10:00:00Z', thumbs_down: 0 };

function routes({ chat = true, sessions = [], loaded } = {}) {
  api.get.mockImplementation(async (path) => {
    if (path === '/ai/test-console') return { chat };
    if (path.startsWith('/ai/test-console/sessions?')) return { sessions, retention_days: 90 };
    if (path.startsWith('/ai/test-console/sessions/')) return loaded;
    if (path.startsWith('/ai/test-console/tool-calls')) return { calls: [{ id: 7, tool: 'query_data', client: 'mcp', user_name: 'Paul', row_count: 1, params: { entity: 'enquiries' }, result_meta: { definition_used: 'query_data enquiries', warnings: [] } }] };
    throw new Error(`unexpected GET ${path}`);
  });
}

describe('AI test chat', () => {
  beforeEach(() => {
    api.get.mockReset();
    api.post.mockReset();
    api.stream.mockReset();
    api.del.mockReset();
    window.localStorage.clear();
    currentUser = { id: 1, role: 'OFFICE' };
  });

  it('stays hidden when the env flag is off', async () => {
    routes({ chat: false });
    render(<AiTestChat />);
    expect(await screen.findByText(/AI test chat is off/)).toBeInTheDocument();
  });

  it('shows the preview and confirms only when the button is pressed', async () => {
    routes();
    api.stream.mockResolvedValueOnce({
      type: 'done',
      reply: 'I have a preview.',
      session_id: 's1',
      message_id: 5,
      tools: ['prepare_create_customer'],
      previews: [{ tool: 'prepare_create_customer', status: 'ready', preview: 'Create Mrs Patel at 12 High Street. Draft only.', confirmation_token: 'tok-1' }],
    });
    const user = userEvent.setup();
    render(<AiTestChat />);
    await screen.findByRole('button', { name: 'Send' });
    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'New enquiry for Mrs Patel');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText(/Create Mrs Patel at 12 High Street/)).toBeInTheDocument();
    expect(api.stream).toHaveBeenCalledWith('/ai/test-console/chat-stream', { message: 'New enquiry for Mrs Patel', session_id: undefined }, expect.objectContaining({ signal: expect.any(AbortSignal), onEvent: expect.any(Function) }));
    api.post.mockResolvedValueOnce({ status: 'created', customer_id: 2, lead_id: 9, attributed_to: 1 });
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(api.post).toHaveBeenLastCalledWith('/ai/test-console/confirm', {
      tool: 'confirm_create_customer',
      confirmation_token: 'tok-1',
      session_id: 's1',
    });
    expect(await screen.findByText(/Attributed to user 1/)).toBeInTheDocument();
  });

  it('brings the last chat back after a refresh and keeps the session id', async () => {
    window.localStorage.setItem('ai-test-chat-session', 's1');
    routes({
      sessions: [SESSION],
      loaded: {
        own: true,
        session: SESSION,
        messages: [
          { id: 1, role: 'user', content: 'How many leads?' },
          { id: 2, role: 'assistant', content: '62 leads.\n\nBased on: Counted enquiries (no filters, all time).', details: { rounds: 2, elapsed_ms: 900, usage: { prompt_tokens: 100, completion_tokens: 20 }, verification: { ok: true, missing: [] }, calls: [{ tool: 'query_data', args: { entity: 'enquiries', select: ['count'] }, plain: 'Counted enquiries (no filters, all time)', row_count: 1 }] } },
        ],
      },
    });
    const user = userEvent.setup();
    render(<AiTestChat />);
    expect(await screen.findByText('62 leads.')).toBeInTheDocument();
    expect(screen.getByText(/Based on: Counted enquiries/)).toBeInTheDocument();
    expect(screen.getByText(/Every number in the answer was found/)).toBeInTheDocument();
    expect(screen.getByText(/2 model round/)).toBeInTheDocument();
    api.stream.mockResolvedValueOnce({ type: 'done', reply: '27 won.', session_id: 's1', message_id: 9, tools: [] });
    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'and won?');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByText('27 won.');
    expect(api.stream).toHaveBeenCalledWith('/ai/test-console/chat-stream', { message: 'and won?', session_id: 's1' }, expect.objectContaining({ signal: expect.any(AbortSignal), onEvent: expect.any(Function) }));
  });

  it('starts a new chat without a session id and records a wrong answer', async () => {
    window.localStorage.setItem('ai-test-chat-session', 's1');
    routes({ sessions: [SESSION], loaded: { own: true, session: SESSION, messages: [{ id: 2, role: 'assistant', content: 'Fifty leads.', details: { calls: [] } }] } });
    const user = userEvent.setup();
    render(<AiTestChat />);
    await screen.findByText('Fifty leads.');
    api.post.mockResolvedValue({ saved: true });
    await user.click(screen.getByRole('button', { name: 'Wrong answer' }));
    await user.type(screen.getByRole('textbox', { name: 'What was wrong' }), 'should be 62');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(api.post).toHaveBeenCalledWith('/ai/test-console/messages/2/feedback', { value: -1, note: 'should be 62' });
    await user.click(screen.getByRole('button', { name: 'New chat' }));
    expect(screen.queryByText('Fifty leads.')).not.toBeInTheDocument();
    expect(window.localStorage.getItem('ai-test-chat-session')).toBeNull();
  });

  it('shows another user\'s chat read only for an admin', async () => {
    currentUser = { id: 9, role: 'ADMIN' };
    window.localStorage.setItem('ai-test-chat-session', 's1');
    routes({
      sessions: [SESSION],
      loaded: { own: false, session: { ...SESSION, user_id: 1 }, messages: [{ id: 1, role: 'user', content: 'private' }] },
    });
    render(<AiTestChat />);
    expect(await screen.findByText(/Read only: this is/)).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Message' })).toBeDisabled();
    expect(screen.getByLabelText(/Show everyone's chats/)).toBeInTheDocument();
  });

  it('lists connector tool calls for an admin only', async () => {
    currentUser = { id: 9, role: 'ADMIN' };
    routes();
    const user = userEvent.setup();
    render(<AiTestChat />);
    await user.click(await screen.findByRole('tab', { name: 'Connector tool calls' }));
    const row = await screen.findByText('query_data', { selector: 'span' });
    expect(within(row.closest('li')).getByText('Paul')).toBeInTheDocument();
  });

  it('stops a reply, retries it, and copies the question', async () => {
    window.localStorage.setItem('ai-test-chat-session', 's1');
    routes({
      sessions: [SESSION],
      loaded: {
        own: true,
        session: SESSION,
        messages: [
          { id: 1, role: 'user', content: 'How many leads?' },
          { id: 2, role: 'assistant', content: '62 leads.', details: { calls: [] } },
        ],
      },
    });
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    render(<AiTestChat />);
    expect(await screen.findByText('62 leads.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Good' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Wrong' })).not.toBeInTheDocument();
    const details = screen.getByText('Details').closest('details');
    const bubble = details.closest('.rounded-2xl');
    expect(bubble).toHaveTextContent('62 leads.');
    expect(bubble.contains(screen.getByRole('button', { name: 'Retry' }))).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Copy message' }));
    expect(writeText).toHaveBeenCalledWith('How many leads?');

    api.stream.mockImplementation((path, body, options) => new Promise((resolve, reject) => {
      options?.onEvent?.({ type: 'step', text: 'Thinking' });
      options?.signal?.addEventListener('abort', () => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        reject(err);
      });
    }));
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('button', { name: 'Stop' })).toBeInTheDocument();
    expect(await screen.findByText(/Thinking/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Stop' }));
    expect(await screen.findByText('Stopped.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument();

    api.stream.mockResolvedValueOnce({ type: 'done', reply: '62 leads again.', session_id: 's1', message_id: 9, tools: [] });
    await user.click(screen.getAllByRole('button', { name: 'Retry' })[0]);
    expect(await screen.findByText('62 leads again.')).toBeInTheDocument();
    expect(api.stream).toHaveBeenCalledWith('/ai/test-console/chat-stream', { message: 'How many leads?', session_id: 's1' }, expect.objectContaining({ signal: expect.any(AbortSignal), onEvent: expect.any(Function) }));
  });

  it('says when this browser has no voice input', async () => {
    routes();
    delete window.SpeechRecognition;
    delete window.webkitSpeechRecognition;
    const user = userEvent.setup();
    render(<AiTestChat />);
    await user.click(await screen.findByRole('button', { name: 'Voice input' }));
    expect(await screen.findByText(/Voice input is not supported/)).toBeInTheDocument();
  });

  it('does not offer the connector tab to office users', async () => {
    routes();
    render(<AiTestChat />);
    await screen.findByRole('button', { name: 'Send' });
    expect(screen.queryByRole('tab', { name: 'Connector tool calls' })).not.toBeInTheDocument();
  });
});
