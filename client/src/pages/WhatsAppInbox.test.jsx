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

  it('can mark a chat as not a lead', async () => {
    const user = userEvent.setup();
    renderInbox();
    await user.click(await screen.findByText('Luigi'));
    await user.click(await screen.findByRole('button', { name: 'Mark as not a lead' }));
    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith('/messages/threads/8/ignore', {});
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
});
