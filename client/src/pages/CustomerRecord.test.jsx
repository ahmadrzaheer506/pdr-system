import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import CustomerRecord from './CustomerRecord.jsx';
import { api } from '../lib/api';
import { pickSelectOption } from '../test/selectMenu.js';

vi.mock('../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), del: vi.fn() },
  fmtTimeAgo: () => '2h ago',
}));

const authState = { user: { id: 1, role: 'ADMIN', name: 'Paul' } };
vi.mock('../lib/auth.jsx', () => ({
  useAuth: () => authState,
}));

const DETAIL = {
  customer: {
    id: 37,
    name: 'Helen Ackroyd',
    notes: 'Prefers mornings',
    stage: 'WON',
    customer_type: 'domestic',
    company_name: null,
    vat_number: null,
    owner_id: 1,
    owner_name: 'Paul Douglas',
    phones: [{ id: 1, value: '07700 900100', type: 'mobile', is_primary: true }],
    emails: [{ id: 2, value: 'helen@example.com', type: 'personal', is_primary: true }],
    sites: [{ id: 3, address: '2 Priory Court', postcode: 'RG1 1AA', is_primary: true }],
  },
  leads: [
    {
      id: 11, ref: 'L-0011', source: 'whatsapp', status: 'CONVERTED', message: 'Leak in the porch',
      next_action: null, created_at: '2026-09-01T09:00:00Z',
    },
    {
      id: 22, ref: 'L-0022', source: 'phone', status: 'NEW', message: 'Called about a garage roof',
      next_action: 'Review & respond', created_at: '2026-09-20T10:00:00Z',
    },
  ],
};

function renderRecord(path = '/customers/37') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/customers/:id" element={<CustomerRecord />} />
        <Route path="/leads/:id" element={<div>Lead workspace</div>} />
        <Route path="/customers" element={<div>Customers list</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('Customer master record', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authState.user = { id: 1, role: 'ADMIN', name: 'Paul' };
    api.get.mockImplementation((path) => {
      if (String(path).includes('/settings/users')) {
        return Promise.resolve({
          users: [
            { id: 1, name: 'Paul Douglas', role: 'ADMIN', active: true },
            { id: 2, name: 'Lisa Grant', role: 'OFFICE', active: true },
          ],
        });
      }
      return Promise.resolve(DETAIL);
    });
    api.put.mockResolvedValue({ ok: true });
  });

  it('shows the customer form, contacts, and every lead', async () => {
    renderRecord();
    expect(await screen.findByRole('heading', { name: 'Helen Ackroyd' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Customer details' })).toBeInTheDocument();
    expect(screen.getByLabelText(/^name$/i)).toHaveValue('Helen Ackroyd');
    expect(screen.getByRole('button', { name: /^update$/i })).toBeDisabled();
    expect(screen.getByText('Sites, phones & emails')).toBeInTheDocument();
    expect(screen.getAllByText('2 Priory Court, RG1 1AA').length).toBeGreaterThan(0);
    expect(screen.getByRole('heading', { name: 'Leads' })).toBeInTheDocument();
    expect(screen.getByText('2 leads')).toBeInTheDocument();
    expect(screen.getByText('Leak in the porch')).toBeInTheDocument();
    expect(screen.getByText('Called about a garage roof')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'L-0011 - Helen Ackroyd' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'L-0022 - Helen Ackroyd' })).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /^open$/i })[0]).toHaveAttribute('href', '/leads/37?from=customer&lead=11');
    expect(screen.getByRole('button', { name: /another lead/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^delete$/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /back to customers/i })).toBeInTheDocument();
  });

  it('opens a create-lead modal and posts a new enquiry on this customer', async () => {
    const user = userEvent.setup({ delay: null });
    api.post.mockResolvedValue({ customerId: 37, leadId: 99 });
    renderRecord();
    await screen.findByRole('heading', { name: 'Helen Ackroyd' });
    const loadsBefore = api.get.mock.calls.filter(([path]) => path === '/customers/37').length;
    await user.click(screen.getByRole('button', { name: /another lead/i }));
    expect(await screen.findByRole('heading', { name: 'Create lead' })).toBeInTheDocument();
    await user.type(screen.getByLabelText(/what do they need/i), 'Garage roof at another property');
    await user.click(screen.getAllByRole('button', { name: /create lead/i }).at(-1));
    expect(api.post).toHaveBeenCalledWith('/leads', expect.objectContaining({
      customer_id: 37,
      source: 'manual',
      message: 'Garage roof at another property',
      site_id: 3,
      phone_id: 1,
      email_id: 2,
    }));
    expect(await screen.findByText('Lead created')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Create lead' })).toBeNull();
    expect(api.get.mock.calls.filter(([path]) => path === '/customers/37').length).toBeGreaterThan(loadsBefore);
  });

  it('lets office add a lead without offering lead delete', async () => {
    authState.user = { id: 2, role: 'OFFICE', name: 'Lisa' };
    const user = userEvent.setup({ delay: null });
    api.post.mockResolvedValue({ customerId: 37, leadId: 100 });
    renderRecord();
    expect(await screen.findByRole('button', { name: /another lead/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /delete lead/i })).toBeNull();
    await user.click(screen.getByRole('button', { name: /another lead/i }));
    expect(await screen.findByRole('heading', { name: 'Create lead' })).toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: /create lead/i }).at(-1));
    expect(api.post).toHaveBeenCalledWith('/leads', expect.objectContaining({ customer_id: 37 }));
  });

  it('closes the create-lead modal without posting when cancelled', async () => {
    const user = userEvent.setup({ delay: null });
    renderRecord();
    await user.click(await screen.findByRole('button', { name: /another lead/i }));
    expect(await screen.findByRole('heading', { name: 'Create lead' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^cancel$/i }));
    expect(screen.queryByRole('heading', { name: 'Create lead' })).toBeNull();
    expect(api.post).not.toHaveBeenCalled();
  });

  it('keeps the modal open and does not reload when creating a lead fails', async () => {
    const user = userEvent.setup({ delay: null });
    api.post.mockRejectedValue(new Error('Could not create this lead'));
    renderRecord();
    await screen.findByRole('heading', { name: 'Helen Ackroyd' });
    const loadsBefore = api.get.mock.calls.filter(([path]) => path === '/customers/37').length;
    await user.click(screen.getByRole('button', { name: /another lead/i }));
    await user.click(screen.getAllByRole('button', { name: /create lead/i }).at(-1));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not create this lead');
    expect(screen.getByRole('heading', { name: 'Create lead' })).toBeInTheDocument();
    expect(screen.queryByText('Lead created')).toBeNull();
    expect(api.get.mock.calls.filter(([path]) => path === '/customers/37').length).toBe(loadsBefore);
  });

  it('posts a lead with no contacts when the customer has none on file', async () => {
    const user = userEvent.setup({ delay: null });
    api.get.mockImplementation((path) => {
      if (String(path).includes('/settings/users')) return Promise.resolve({ users: [] });
      return Promise.resolve({
        ...DETAIL,
        customer: { ...DETAIL.customer, phones: [], emails: [], sites: [] },
      });
    });
    api.post.mockResolvedValue({ customerId: 37, leadId: 101 });
    renderRecord();
    await user.click(await screen.findByRole('button', { name: /another lead/i }));
    await user.click(screen.getAllByRole('button', { name: /create lead/i }).at(-1));
    expect(api.post).toHaveBeenCalledWith('/leads', expect.objectContaining({
      customer_id: 37,
      site_id: null,
      phone_id: null,
      email_id: null,
    }));
  });

  it('keeps the typed enquiry if a contact is added while the modal is open', async () => {
    const user = userEvent.setup({ delay: null });
    api.post.mockImplementation((path) => {
      if (String(path).includes('/sites')) {
        return Promise.resolve({
          site: { id: 9, address: '99 New Lane', postcode: null, is_primary: false },
        });
      }
      return Promise.resolve({ customerId: 37, leadId: 99 });
    });
    renderRecord();
    await user.click(await screen.findByRole('button', { name: /another lead/i }));
    const notes = await screen.findByLabelText(/what do they need/i);
    await user.type(notes, 'Keep this note');
    await user.click(screen.getByRole('button', { name: 'Add site' }));
    await user.type(screen.getByLabelText('New site address'), '99 New Lane');
    await user.click(screen.getByRole('button', { name: 'Save site' }));
    expect(await screen.findByLabelText(/what do they need/i)).toHaveValue('Keep this note');
    expect(screen.getByRole('heading', { name: 'Create lead' })).toBeInTheDocument();
  });

  it('saves identity fields with Update', async () => {
    const user = userEvent.setup({ delay: null });
    renderRecord();
    const name = await screen.findByLabelText(/^name$/i);
    await user.clear(name);
    await user.type(name, 'Helen A');
    await user.click(screen.getByRole('button', { name: /^update$/i }));
    expect(api.put).toHaveBeenCalledWith('/customers/37', expect.objectContaining({
      name: 'Helen A',
      customer_type: 'domestic',
    }));
  });

  it('switches a domestic customer to commercial with a company name', async () => {
    const user = userEvent.setup({ delay: null });
    renderRecord();
    expect(await screen.findByLabelText(/^customer type$/i)).toHaveAttribute('data-value', 'domestic');
    await pickSelectOption(user, /^customer type$/i, 'commercial');
    await user.type(screen.getByLabelText(/company name/i), 'Whitfield Roofing');
    await user.click(screen.getByRole('button', { name: /^update$/i }));
    expect(api.put).toHaveBeenCalledWith('/customers/37', expect.objectContaining({
      customer_type: 'commercial',
      company_name: 'Whitfield Roofing',
      vat_number: null,
    }));
  });

  it('lets office reassign the owner (requirement 4.4)', async () => {
    const user = userEvent.setup({ delay: null });
    renderRecord();
    expect(await screen.findByLabelText(/^owner$/i)).toHaveAttribute('data-value', '1');
    await pickSelectOption(user, /^owner$/i, '2');
    await user.click(screen.getByRole('button', { name: /^update$/i }));
    expect(api.put).toHaveBeenCalledWith('/customers/37', expect.objectContaining({ owner_id: 2 }));
  });

  it('shows the WhatsApp permission for each phone number', async () => {
    api.get.mockImplementation((path) => {
      if (String(path).includes('/settings/users')) return Promise.resolve({ users: [] });
      return Promise.resolve({
        ...DETAIL,
        whatsapp_consent: [
          { phone_id: 1, value: '07700 900100', status: 'opted_out', source: 'keyword', has_chat: true },
        ],
      });
    });
    renderRecord();
    expect(await screen.findByRole('heading', { name: 'WhatsApp permission' })).toBeInTheDocument();
    expect(screen.getByText('They replied STOP on WhatsApp.')).toBeInTheDocument();
    expect(screen.getByLabelText('WhatsApp permission for 07700 900100')).toHaveAttribute('data-value', 'opted_out');
  });

  it('still opens the record when the server sends no WhatsApp permission list', async () => {
    renderRecord();
    expect(await screen.findByRole('heading', { name: 'WhatsApp permission' })).toBeInTheDocument();
    expect(screen.getByLabelText('WhatsApp permission for 07700 900100')).toHaveAttribute('data-value', 'unset');
  });

  it('saves a WhatsApp permission change, reloads and confirms it', async () => {
    const user = userEvent.setup({ delay: null });
    renderRecord();
    await screen.findByRole('heading', { name: 'WhatsApp permission' });
    const loadsBefore = api.get.mock.calls.filter(([path]) => path === '/customers/37').length;
    await pickSelectOption(user, 'WhatsApp permission for 07700 900100', 'opted_out');
    expect(api.put).toHaveBeenCalledWith('/customers/37/phones/1/whatsapp-consent', { status: 'opted_out' });
    expect(await screen.findByText('WhatsApp permission updated')).toBeInTheDocument();
    expect(api.get.mock.calls.filter(([path]) => path === '/customers/37').length).toBeGreaterThan(loadsBefore);
  });

  it('shows the server message when a WhatsApp permission change fails', async () => {
    const user = userEvent.setup({ delay: null });
    api.put.mockRejectedValue(new Error('Could not save the WhatsApp permission. Please try again.'));
    renderRecord();
    await screen.findByRole('heading', { name: 'WhatsApp permission' });
    await pickSelectOption(user, 'WhatsApp permission for 07700 900100', 'opted_in');
    expect(await screen.findByText('Could not save the WhatsApp permission. Please try again.')).toBeInTheDocument();
  });

  it('redirects legacy inbox query strings onto the lead workspace', async () => {
    renderRecord('/customers/37?from=inbox');
    expect(await screen.findByText('Lead workspace')).toBeInTheDocument();
  });

  it('loads a delete warning that names leads and related records', async () => {
    const user = userEvent.setup();
    api.get.mockImplementation((path) => {
      if (String(path).includes('/delete-preview')) {
        return Promise.resolve({
          warning: 'This customer has 2 leads. Deleting this customer also deletes related records (3 messages). This cannot be undone.',
        });
      }
      if (String(path).includes('/settings/users')) {
        return Promise.resolve({ users: [] });
      }
      return Promise.resolve(DETAIL);
    });
    api.del.mockResolvedValue({ ok: true });
    renderRecord();
    await user.click(await screen.findByRole('button', { name: /^delete$/i }));
    expect(await screen.findByText(/this customer has 2 leads/i)).toBeInTheDocument();
    expect(screen.getByText(/3 messages/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Delete customer' }));
    expect(api.del).toHaveBeenCalledWith('/customers/37');
    expect(await screen.findByText('Customers list')).toBeInTheDocument();
  });

  it('lets admin delete one accidental lead and keeps the others', async () => {
    const user = userEvent.setup();
    api.get.mockImplementation((path) => {
      if (String(path).includes('/leads/22/delete-preview')) {
        return Promise.resolve({
          blocked: false,
          warning: 'Delete lead L-0022? The customer and any other leads stay. This cannot be undone.',
        });
      }
      if (String(path).includes('/settings/users')) {
        return Promise.resolve({ users: [] });
      }
      return Promise.resolve(DETAIL);
    });
    api.del.mockResolvedValue({ ok: true, customer_id: 37 });
    renderRecord();
    const deleteLead = await screen.findAllByRole('button', { name: /delete lead/i });
    expect(deleteLead).toHaveLength(2);
    await user.click(deleteLead[1]);
    expect(await screen.findByText(/delete lead L-0022/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Delete this lead' }));
    expect(api.del).toHaveBeenCalledWith('/leads/22');
    expect(api.del).not.toHaveBeenCalledWith('/leads/11');
    expect(api.del).not.toHaveBeenCalledWith('/customers/37');
  });

  it('hides lead delete for office users', async () => {
    authState.user = { id: 2, role: 'OFFICE', name: 'Lisa' };
    renderRecord();
    await screen.findByRole('heading', { name: 'Leads' });
    expect(screen.queryByRole('button', { name: /delete lead/i })).toBeNull();
  });

  it('does not delete a lead that already has a job', async () => {
    const user = userEvent.setup();
    api.get.mockImplementation((path) => {
      if (String(path).includes('/leads/11/delete-preview')) {
        return Promise.resolve({
          blocked: true,
          warning: 'This lead L-0011 has a job. Keep the lead so that job stays on the pipeline, or deal with the job first. Other leads on this customer are not affected.',
        });
      }
      if (String(path).includes('/settings/users')) {
        return Promise.resolve({ users: [] });
      }
      return Promise.resolve(DETAIL);
    });
    renderRecord();
    await user.click((await screen.findAllByRole('button', { name: /delete lead/i }))[0]);
    expect(await screen.findByText(/has a job/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete this lead' })).toBeNull();
    expect(api.del).not.toHaveBeenCalled();
  });

  it('shows an empty leads state when the customer has none', async () => {
    api.get.mockImplementation((path) => {
      if (String(path).includes('/settings/users')) {
        return Promise.resolve({ users: [] });
      }
      return Promise.resolve({ ...DETAIL, leads: [] });
    });
    renderRecord();
    expect(await screen.findByText(/no leads yet/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /another lead/i })).toBeInTheDocument();
  });
});
