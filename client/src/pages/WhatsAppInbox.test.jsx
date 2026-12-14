import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import WhatsAppInbox from './WhatsAppInbox.jsx';
import { api } from '../lib/api';

vi.mock('../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn() },
  fmtDateTime: () => '1 Dec, 18:13',
  fmtTimeAgo: () => '5m ago',
}));

vi.mock('../components/ImageLightbox.jsx', () => ({
  default: () => null,
}));

const THREAD = {
  id: 8,
  phone: '+4475153720556',
  name: 'Luigi',
  channel: 'whatsapp',
  status: 'pending',
  matched_customer_id: null,
  matched_customer_name: null,
  last_preview: 'Hey Paul, it’s Luigi',
  last_message_at: '2026-12-01T18:13:00Z',
  unread_count: 1,
};

function renderInbox() {
  return render(
    <MemoryRouter initialEntries={['/messages']}>
      <Routes>
        <Route path="/messages" element={<WhatsAppInbox />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('WhatsApp inbox', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.get.mockImplementation(async (path) => {
      if (path.startsWith('/messages/threads?')) {
        return { threads: [THREAD], counts: { pending: 1, converted: 0, ignored: 0 } };
      }
      if (path === '/messages/threads/8') {
        return {
          thread: THREAD,
          messages: [{
            id: 1, direction: 'in', body: 'Hey Paul, it’s Luigi', meta: { type: 'text' },
            status: 'received', created_at: '2026-12-01T18:13:00Z',
          }],
        };
      }
      return {};
    });
    api.post.mockResolvedValue({ customerId: 9, leadId: 66 });
  });

  it('lists WhatsApp chats that are not leads yet', async () => {
    renderInbox();
    expect(await screen.findByRole('heading', { name: 'Messages' })).toBeInTheDocument();
    expect(screen.getByText(/land here first/i)).toBeInTheDocument();
    expect(screen.getByText('Luigi')).toBeInTheDocument();
    expect(screen.getAllByText('WhatsApp').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /needs review/i })).toHaveAttribute('aria-pressed', 'true');
    const chips = screen.getAllByRole('button').filter((el) => ['All', 'WhatsApp', 'Email', 'Facebook', 'SMS'].includes(el.textContent));
    expect(chips.map((el) => el.textContent)).toEqual(['All', 'WhatsApp', 'Email', 'Facebook', 'SMS']);
  });

  it('explains when Facebook is not connected and links to Integrations', async () => {
    const user = userEvent.setup();
    api.get.mockImplementation(async (path) => {
      if (path.startsWith('/messages/threads?')) {
        return {
          threads: [],
          counts: { pending: 0, converted: 0, ignored: 0 },
          connections: {
            whatsapp: { connected: true, name: 'WhatsApp' },
            facebook: { connected: false, name: 'Facebook', mode: 'simulated' },
            sms: { connected: false, name: 'SMS', mode: 'simulated' },
            email: { connected: true, name: 'Email' },
          },
        };
      }
      return {};
    });
    renderInbox();
    await user.click(await screen.findByRole('button', { name: /^facebook$/i }));
    expect(await screen.findAllByText('Facebook is not connected yet')).not.toHaveLength(0);
    const link = screen.getAllByRole('link', { name: /open integrations/i })[0];
    expect(link).toHaveAttribute('href', '/settings?tab=integrations');
    expect(screen.queryByRole('button', { name: /needs review/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /converted/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /not a lead/i })).not.toBeInTheDocument();
  });

  it('clears the unread badge when a chat is opened', async () => {
    const user = userEvent.setup();
    api.get.mockImplementation(async (path) => {
      if (path.startsWith('/messages/threads?')) {
        return { threads: [THREAD], counts: { pending: 1, converted: 0, ignored: 0 } };
      }
      if (path === '/messages/threads/8') {
        return {
          thread: { ...THREAD, unread_count: 0 },
          messages: [{
            id: 1, direction: 'in', body: 'Hey Paul, it’s Luigi', meta: { type: 'text' },
            status: 'received', created_at: '2026-12-01T18:13:00Z',
          }],
        };
      }
      return {};
    });
    renderInbox();
    expect(await screen.findByText('1 new')).toBeInTheDocument();
    await user.click(screen.getByText('Luigi'));
    expect(await screen.findByRole('button', { name: /convert to lead/i })).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByText('1 new', { hidden: true })).not.toBeInTheDocument();
    });
  });

  it('asks before converting a chat to a lead', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { assign });
    const user = userEvent.setup();
    renderInbox();
    await user.click(await screen.findByText('Luigi'));
    expect(await screen.findByRole('button', { name: /convert to lead/i })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /convert to lead/i }));
    expect(await screen.findByText(/staff, suppliers/i)).toBeInTheDocument();
    const confirm = screen.getAllByRole('button', { name: /convert to lead/i }).at(-1);
    await user.click(confirm);
    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith('/messages/threads/8/convert', {});
    });
    vi.unstubAllGlobals();
  });

  it('keeps Convert and Not a lead visible as full-width chat actions on tablet', async () => {
    const user = userEvent.setup();
    renderInbox();
    expect(await screen.findByRole('button', { name: /^Not a lead/ })).toBeInTheDocument();
    await user.click(await screen.findByText('Luigi'));
    const convert = await screen.findByRole('button', { name: /convert to lead/i });
    const notLead = screen.getByRole('button', { name: 'Mark as not a lead' });
    expect(convert.className).toMatch(/min-h-11/);
    expect(notLead.className).toMatch(/min-h-11/);
    expect(notLead.className).not.toMatch(/sm:flex-none/);
    expect(screen.getByRole('button', { name: 'Back to chats' }).className).toMatch(/lg:hidden/);
  });

  it('can mark a chat as not a lead', async () => {
    const user = userEvent.setup();
    renderInbox();
    await user.click(await screen.findByText('Luigi'));
    await user.click(await screen.findByRole('button', { name: 'Mark as not a lead' }));
    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith('/messages/threads/8/ignore', {});
    });
    expect(screen.getByRole('button', { name: /needs review/i })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /not a lead/i })).toHaveAttribute('aria-pressed', 'false');
  });

  it('stays on Needs review and opens the next chat after Not a lead', async () => {
    const user = userEvent.setup();
    const carl = {
      ...THREAD,
      id: 9,
      name: 'Carl Thompson',
      last_preview: 'Thanks Paul',
      unread_count: 0,
    };
    api.get.mockImplementation(async (path) => {
      if (path.startsWith('/messages/threads?')) {
        const ignoredLuigi = api.post.mock.calls.some((call) => String(call[0]).includes('/ignore'));
        return {
          threads: ignoredLuigi ? [carl] : [THREAD, carl],
          counts: { pending: ignoredLuigi ? 1 : 2, converted: 0, ignored: ignoredLuigi ? 1 : 0 },
        };
      }
      if (path === '/messages/threads/8' || path === '/messages/threads/9') {
        const id = Number(path.split('/').pop());
        const row = id === 9 ? carl : THREAD;
        return {
          thread: row,
          messages: [{
            id: 1, direction: 'in', body: row.last_preview, meta: { type: 'text' },
            status: 'received', created_at: '2026-12-01T18:13:00Z',
          }],
        };
      }
      return {};
    });
    renderInbox();
    await user.click(await screen.findByText('Luigi'));
    await user.click(await screen.findByRole('button', { name: 'Mark as not a lead' }));
    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith('/messages/threads/8/ignore', {});
    });
    expect(screen.getByRole('button', { name: /needs review/i })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /^Not a lead/ })).toHaveAttribute('aria-pressed', 'false');
    expect(await screen.findByRole('heading', { name: 'Carl Thompson' })).toBeInTheDocument();
  });

  it('does not keep a Needs review chat open when opening the Not a lead tab', async () => {
    const user = userEvent.setup();
    renderInbox();
    await user.click(await screen.findByText('Luigi'));
    expect(await screen.findByRole('heading', { name: 'Luigi' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Not a lead/ }));
    expect(screen.getByRole('button', { name: /^Not a lead/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('heading', { name: 'Luigi' })).not.toBeInTheDocument();
    expect(screen.getByText(/select a chat/i)).toBeInTheDocument();
  });

  it('can delete WhatsApp chats marked not a lead after confirm', async () => {
    const user = userEvent.setup();
    api.get.mockImplementation(async (path) => {
      if (path.startsWith('/messages/threads?')) {
        return { threads: [THREAD], counts: { pending: 1, converted: 0, ignored: 3 } };
      }
      if (path === '/messages/threads/8') {
        return {
          thread: THREAD,
          messages: [{
            id: 1, direction: 'in', body: 'Hey Paul, it’s Luigi', meta: { type: 'text' },
            status: 'received', created_at: '2026-12-01T18:13:00Z',
          }],
        };
      }
      return {};
    });
    api.post.mockResolvedValue({ deleted: 3, channel: 'whatsapp' });
    renderInbox();
    expect(await screen.findByRole('button', { name: /needs review/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /delete chats that are not leads/i })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Not a lead/ }));
    await user.click(await screen.findByRole('button', { name: /delete chats that are not leads/i }));
    expect(await screen.findByText(/permanently removes WhatsApp chats marked Not a lead/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /delete not-a-lead chats/i }));
    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith('/messages/threads/purge-not-leads', { channel: 'whatsapp' });
    });
  });

  it('shows Edited on the original bubble instead of a separate [edit message]', async () => {
    const user = userEvent.setup();
    api.get.mockImplementation(async (path) => {
      if (path.startsWith('/messages/threads?')) {
        return { threads: [THREAD], counts: { pending: 1, converted: 0, ignored: 0 } };
      }
      if (path === '/messages/threads/8') {
        return {
          thread: THREAD,
          messages: [
            {
              id: 1,
              direction: 'in',
              body: 'Hi Thankyou very much. I just need to discuss with other freehold owners',
              meta: { type: 'text' },
              status: 'received',
              created_at: '2026-12-02T17:49:00Z',
            },
            {
              id: 2,
              direction: 'in',
              body: '[edit message]',
              meta: { type: 'edit' },
              status: 'received',
              created_at: '2026-12-02T17:50:00Z',
            },
          ],
        };
      }
      return {};
    });
    renderInbox();
    await user.click(await screen.findByText('Luigi'));
    expect(await screen.findByText(/Hi Thankyou very much/)).toBeInTheDocument();
    expect(screen.getByText(/Edited/)).toBeInTheDocument();
    expect(screen.queryByText('[edit message]')).not.toBeInTheDocument();
  });

  it('shows a readable label instead of [unsupported message]', async () => {
    const user = userEvent.setup();
    api.get.mockImplementation(async (path) => {
      if (path.startsWith('/messages/threads?')) {
        return {
          threads: [{ ...THREAD, last_preview: '[unsupported message]' }],
          counts: { pending: 1, converted: 0, ignored: 0 },
        };
      }
      if (path === '/messages/threads/8') {
        return {
          thread: THREAD,
          messages: [{
            id: 1,
            direction: 'in',
            body: '[unsupported message]',
            meta: { type: 'unsupported' },
            status: 'received',
            created_at: '2026-12-02T21:02:00Z',
          }],
        };
      }
      return {};
    });
    renderInbox();
    expect(await screen.findByText(/isn’t available here/i)).toBeInTheDocument();
    await user.click(await screen.findByText('Luigi'));
    expect(screen.getAllByText(/isn’t available here/i).length).toBeGreaterThan(0);
    expect(screen.queryByText('[unsupported message]')).not.toBeInTheDocument();
  });

  it('shows a reaction emoji on the original bubble instead of [reaction message]', async () => {
    const user = userEvent.setup();
    api.get.mockImplementation(async (path) => {
      if (path.startsWith('/messages/threads?')) {
        return { threads: [THREAD], counts: { pending: 1, converted: 0, ignored: 0 } };
      }
      if (path === '/messages/threads/8') {
        return {
          thread: THREAD,
          messages: [
            {
              id: 1,
              direction: 'in',
              body: 'Hi Paul, James has just asked me to make contact for an invoice',
              meta: { type: 'text', reactions: [{ emoji: '👍', from: 'in' }] },
              status: 'received',
              created_at: '2026-12-03T15:38:00Z',
            },
            {
              id: 2,
              direction: 'in',
              body: '[reaction message]',
              meta: { type: 'reaction' },
              status: 'received',
              created_at: '2026-12-03T15:40:00Z',
            },
          ],
        };
      }
      return {};
    });
    renderInbox();
    await user.click(await screen.findByText('Luigi'));
    expect(await screen.findByText(/Hi Paul, James/)).toBeInTheDocument();
    expect(screen.getByLabelText('Reaction 👍')).toBeInTheDocument();
    expect(screen.queryByText('[reaction message]')).not.toBeInTheDocument();
  });

  it('offers a back control once a chat is open', async () => {
    const user = userEvent.setup();
    renderInbox();
    await user.click(await screen.findByText('Luigi'));
    expect(await screen.findByRole('button', { name: 'Back to chats' })).toBeInTheDocument();
  });

  describe('reply notice (24-hour window and opt-out)', () => {
    function openThreadWith(extra, channel = 'whatsapp') {
      const thread = { ...THREAD, channel, ...extra };
      api.get.mockImplementation(async (path) => {
        if (path.startsWith('/messages/threads?')) {
          return { threads: [thread], counts: { pending: 1, converted: 0, ignored: 0 } };
        }
        if (path === '/messages/threads/8') {
          return {
            thread,
            messages: [{
              id: 1, direction: 'in', body: 'Hey Paul, it’s Luigi', meta: { type: 'text' },
              status: 'received', created_at: '2026-12-01T18:13:00Z',
            }],
          };
        }
        return {};
      });
    }

    async function openChat() {
      const user = userEvent.setup();
      renderInbox();
      await user.click(await screen.findByText('Luigi'));
      await screen.findByPlaceholderText('Reply…');
      return user;
    }

    it('shows no notice while the customer messaged in the last 24 hours', async () => {
      openThreadWith({
        service_window: { open: true, last_inbound_at: '2026-12-01T18:13:00Z', expires_at: '2026-12-02T18:13:00Z' },
        whatsapp_opted_out: false,
      });
      await openChat();
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
    });

    it('shows no notice when the server sends no window info (older server)', async () => {
      await openChat();
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
    });

    it('warns that a typed reply may be refused once 24 hours have passed, but still lets the office send', async () => {
      openThreadWith({
        service_window: { open: false, last_inbound_at: '2026-12-01T18:13:00Z', expires_at: '2026-12-02T18:13:00Z' },
        whatsapp_opted_out: false,
      });
      api.post.mockResolvedValue({ message: { id: 2, direction: 'out', body: 'Hello', meta: {}, status: 'sent', created_at: '2026-12-09T10:00:00Z' } });
      const user = await openChat();
      const notice = screen.getByRole('status');
      expect(notice).toHaveTextContent('Their last WhatsApp message was 5m ago.');
      expect(notice).toHaveTextContent(/within 24 hours of the customer's last message/);
      expect(notice).not.toHaveTextContent(/asked to stop/);

      await user.type(screen.getByPlaceholderText('Reply…'), 'Hello');
      const send = screen.getByRole('button', { name: 'Send' });
      expect(send).toBeEnabled();
      await user.click(send);
      await waitFor(() => {
        expect(api.post).toHaveBeenCalledWith('/messages/threads/8/reply', { body: 'Hello' });
      });
    });

    it('says when the customer has never messaged on WhatsApp', async () => {
      openThreadWith({ service_window: { open: false, last_inbound_at: null, expires_at: null } });
      await openChat();
      expect(screen.getByRole('status')).toHaveTextContent('This customer has not messaged on WhatsApp yet.');
    });

    it('warns when the customer asked to stop WhatsApp messages', async () => {
      openThreadWith({
        service_window: { open: true, last_inbound_at: '2026-12-01T18:13:00Z', expires_at: '2026-12-02T18:13:00Z' },
        whatsapp_opted_out: true,
      });
      await openChat();
      const notice = screen.getByRole('status');
      expect(notice).toHaveTextContent('This customer asked to stop WhatsApp messages.');
      expect(notice).not.toHaveTextContent(/within 24 hours/);
    });

    it('shows both warnings together when both apply', async () => {
      openThreadWith({
        service_window: { open: false, last_inbound_at: '2026-12-01T18:13:00Z', expires_at: '2026-12-02T18:13:00Z' },
        whatsapp_opted_out: true,
      });
      await openChat();
      const notice = screen.getByRole('status');
      expect(notice).toHaveTextContent('This customer asked to stop WhatsApp messages.');
      expect(notice).toHaveTextContent(/within 24 hours/);
    });

    it('never shows the WhatsApp notice on an email chat', async () => {
      openThreadWith({
        service_window: { open: false, last_inbound_at: null, expires_at: null },
        whatsapp_opted_out: true,
      }, 'email');
      await openChat();
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
    });
  });
});
