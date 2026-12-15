import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Schedule from './Schedule.jsx';
import { api } from '../lib/api';
import { addIsoDays, localIsoDate, startOfWeekMonday } from '../lib/schedule';

vi.mock('../lib/api', () => ({
  api: { get: vi.fn(), put: vi.fn(), post: vi.fn() },
}));

vi.mock('../components/AiAssistant.jsx', () => ({
  default: () => <div>AI assistant</div>,
}));

vi.mock('../components/UnscheduledQueue.jsx', () => ({
  default: () => <div>Unscheduled queue</div>,
}));

vi.mock('../components/JobModal.jsx', () => ({
  default: () => null,
}));

function otherDayInWeek() {
  const today = localIsoDate();
  const monday = localIsoDate(startOfWeekMonday(new Date()));
  return today === monday ? addIsoDays(monday, 1) : monday;
}

function openDayLabel(iso) {
  const [year, month, day] = iso.split('-').map(Number);
  const heading = new Date(year, month - 1, day).toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
  });
  return new RegExp(`open ${heading}`, 'i');
}

describe('Schedule page availability sync', () => {
  const pickIso = otherDayInWeek();

  beforeEach(() => {
    vi.clearAllMocks();
    api.get.mockImplementation(async (path) => {
      if (String(path).startsWith('/jobs?')) {
        return {
          jobs: [{
            id: 8,
            title: 'Guttering',
            customer_name: 'Helen',
            start_date: pickIso,
            end_date: pickIso,
            day_assignments: [{ work_date: pickIso, user_id: 2, name: 'Ryan' }],
          }],
        };
      }
      if (String(path).startsWith('/holidays/calendar')) return { holidays: [] };
      if (path === '/jobs/unscheduled') return { jobs: [] };
      if (path === '/settings/users') {
        return {
          users: [
            { id: 1, name: 'Callum Ashworth', role: 'STAFF', skills: ['labourer'] },
            { id: 2, name: 'Ryan Kaczmarek', role: 'STAFF', skills: ['roofer'] },
          ],
        };
      }
      if (path === '/skills') return { skills: [] };
      if (path === '/job-types') return { job_types: [] };
      return {};
    });
  });

  it('moves team availability onto the weekday that was opened', async () => {
    const user = userEvent.setup();
    render(<Schedule />);
    expect(await screen.findByRole('heading', { name: /team availability today/i })).toBeInTheDocument();
    expect(await screen.findByText('2 available')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: openDayLabel(pickIso) }));
    expect(await screen.findByRole('heading', { name: 'Day view' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /week view/i })).toBeInTheDocument();
    const [year, month, day] = pickIso.split('-').map(Number);
    const boardDate = new Date(year, month - 1, day).toLocaleDateString('en-GB', {
      weekday: 'long',
      day: 'numeric',
      month: 'short',
    });
    expect(screen.getByText(new RegExp(`${boardDate} - who can take work`, 'i'))).toBeInTheDocument();
    expect(screen.getByText('1 available')).toBeInTheDocument();
    expect(screen.getByText('1 on a job')).toBeInTheDocument();
    expect(screen.getAllByText('Guttering').length).toBeGreaterThan(0);
  });

  it('keeps availability on that day after returning to week view, then Today resets it', async () => {
    const user = userEvent.setup();
    render(<Schedule />);
    await screen.findByText('2 available');
    await user.click(screen.getByRole('button', { name: openDayLabel(pickIso) }));
    expect(await screen.findByText('1 on a job')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /week view/i }));
    expect(screen.getByRole('heading', { name: 'Week view' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: openDayLabel(pickIso) })).toHaveAttribute('aria-current', 'date');
    expect(screen.getByText('1 on a job')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^today$/i }));
    expect(await screen.findByRole('heading', { name: /team availability today/i })).toBeInTheDocument();
    expect(screen.getByText('2 available')).toBeInTheDocument();
  });

  it('jumps week view to a picked date from the heading icon', async () => {
    const user = userEvent.setup();
    render(<Schedule />);
    await screen.findByRole('heading', { name: 'Week view' });
    await user.click(screen.getByRole('button', { name: /^go to date$/i }));
    expect(await screen.findByRole('heading', { name: 'Go to date' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^close dialog$/i }));
    expect(screen.queryByRole('heading', { name: 'Go to date' })).toBeNull();

    await user.click(screen.getByRole('button', { name: /^go to date$/i }));
    const jumpIso = '2027-02-15';
    const panel = () => document.querySelector('[data-datepicker-panel]');
    for (let i = 0; i < 24; i += 1) {
      const current = panel()?.querySelector('[data-calendar-month]')?.getAttribute('data-calendar-month');
      if (current === '2027-02') break;
      const dir = !current || current < '2027-02' ? 'Next month' : 'Previous month';
      await user.click(screen.getByRole('button', { name: dir }));
    }
    await user.click(panel().querySelector('[data-date="2027-02-15"]'));
    expect(screen.queryByRole('heading', { name: 'Go to date' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Week view' })).toBeInTheDocument();
    const [year, month, day] = jumpIso.split('-').map(Number);
    const heading = new Date(year, month - 1, day).toLocaleDateString('en-GB', {
      weekday: 'short',
      day: 'numeric',
    });
    expect(screen.getByRole('button', { name: new RegExp(`open ${heading}`, 'i') })).toHaveAttribute('aria-current', 'date');
  });

  it('jumps day view to a picked date without returning to week view', async () => {
    const user = userEvent.setup();
    render(<Schedule />);
    await user.click(await screen.findByRole('button', { name: openDayLabel(pickIso) }));
    expect(await screen.findByRole('heading', { name: 'Day view' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^go to date$/i }));
    const panel = () => document.querySelector('[data-datepicker-panel]');
    for (let i = 0; i < 24; i += 1) {
      const current = panel()?.querySelector('[data-calendar-month]')?.getAttribute('data-calendar-month');
      if (current === '2027-02') break;
      const dir = !current || current < '2027-02' ? 'Next month' : 'Previous month';
      await user.click(screen.getByRole('button', { name: dir }));
    }
    await user.click(panel().querySelector('[data-date="2027-02-15"]'));
    expect(screen.queryByRole('heading', { name: 'Go to date' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Day view' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /week view/i })).toBeInTheDocument();
    const boardDate = new Date(2027, 1, 15).toLocaleDateString('en-GB', {
      weekday: 'long',
      day: 'numeric',
      month: 'short',
    });
    expect(screen.getAllByText(boardDate).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: `Go to date, ${boardDate}` })).toBeInTheDocument();
  });
});
