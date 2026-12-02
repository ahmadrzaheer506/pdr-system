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

  it('offers a back control once a chat is open', async () => {
    const user = userEvent.setup();
    renderInbox();
    await user.click(await screen.findByText('Luigi'));
    expect(await screen.findByRole('button', { name: 'Back to chats' })).toBeInTheDocument();
  });
});
