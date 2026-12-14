import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import StaffJobs from './StaffJobs.jsx';
import { api } from '../../lib/api';

vi.mock('../../lib/api', () => ({
  api: { get: vi.fn() },
  fmtDate: (d, opts) => new Date(`${d}T12:00:00`).toLocaleDateString('en-GB', opts),
}));

describe('StaffJobs (requirement 9.1)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 9, 2, 1, 19, 0));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('lists a job on the assigned work date, even when that day is not today', async () => {
    api.get.mockResolvedValue({
      jobs: [{
        id: 12,
        title: 'test',
        address: '25 Feet Bazaar, Gujranwala',
        start_date: '2026-10-04',
        end_date: '2026-10-04',
        start_time: '08:00',
        end_time: '16:30',
        priority: 'normal',
        crew: ['Liam Ozturk', 'newtest1122'],
        work_dates: ['2026-10-04'],
        job_chat_unread: 2,
      }],
    });
    render(
      <MemoryRouter>
        <StaffJobs />
      </MemoryRouter>,
    );
    expect(await screen.findByText('test')).toBeInTheDocument();
    expect(screen.getByText(/sunday 4 oct/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /4 oct/i })).toBeInTheDocument();
    expect(screen.queryByText(/^today$/i)).toBeNull();
    expect(screen.getByText(/with liam ozturk, newtest1122/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/2 unread job chat/i)).toBeInTheDocument();
  });

  it('lists an unfinished job whose booked day has already passed', async () => {
    api.get.mockResolvedValue({
      jobs: [{
        id: 25,
        title: 'M19 3FD',
        address: 'M19 3FD',
        start_date: '2026-09-20',
        end_date: '2026-09-20',
        start_time: '08:00',
        end_time: '16:30',
        status: 'IN_PROGRESS',
        priority: 'normal',
        crew: ['Ryan Campbell'],
        work_dates: ['2026-09-20'],
        job_chat_unread: 1,
      }],
    });
    render(
      <MemoryRouter>
        <StaffJobs />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('link', { name: /m19 3fd/i })).toBeInTheDocument();
    expect(screen.getByText(/^still to finish$/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /20/ })).toBeInTheDocument();
    expect(screen.getByLabelText(/1 unread job chat/i)).toBeInTheDocument();
  });

  it('does not list a paid job from a past day', async () => {
    api.get.mockResolvedValue({
      jobs: [{
        id: 25,
        title: 'M19 3FD',
        address: 'M19 3FD',
        start_date: '2026-09-20',
        end_date: '2026-09-20',
        start_time: '08:00',
        end_time: '16:30',
        status: 'PAID',
        priority: 'normal',
        crew: ['Ryan Campbell'],
        work_dates: ['2026-09-20'],
        invoice_paid: true,
      }],
    });
    render(
      <MemoryRouter>
        <StaffJobs />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/no jobs scheduled/i)).toBeInTheDocument();
    expect(screen.queryByText('M19 3FD')).toBeNull();
  });
});
