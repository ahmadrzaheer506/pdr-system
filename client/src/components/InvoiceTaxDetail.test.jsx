import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import InvoiceTaxDetail from './InvoiceTaxDetail.jsx';
import { api } from '../lib/api';
import { pickSelectOption } from '../test/selectMenu.js';

vi.mock('../lib/api', () => ({
  api: { put: vi.fn(), post: vi.fn(), download: vi.fn() },
  money: (n) => `£${n}`,
  fmtDate: (d) => d || '',
}));

const DRAFT = {
  id: 12,
  ref: 'INV-2026-0010',
  status: 'draft',
  customer_id: 25,
  lead_id: 14,
  customer_name: 'Fiona Whitmore',
  vat_treatment: 'reverse_charge',
  vat_amount: 0,
  cis_applies: true,
  cis_rate: 20,
  cis_deduction: 109.6,
  due_now: 548,
  reverse_charge_vat: 109.6,
  reverse_charge_notice: 'Reverse charge: VAT Act 1994 Section 55A applies. Customer to pay the VAT to HMRC. VAT to be accounted for by the customer: £109.60.',
  items: [{ description: 'Slipped slates', qty: 1, unit_price: 445, vat_code: 'standard', kind: 'labour' }],
};

function renderDetail(ui) {
  return render(<MemoryRouter>{ui}</MemoryRouter>);
}

describe('InvoiceTaxDetail (requirement 11.2)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('opens the enquiry workspace for this invoice from the modal header', () => {
    renderDetail(<InvoiceTaxDetail invoice={DRAFT} from="invoices" onClose={() => {}} onSaved={() => {}} onError={() => {}} />);
    const link = screen.getByRole('link', { name: /open lead/i });
    expect(link).toHaveAttribute('href', '/leads/25?from=invoices&lead=14');
  });

  it('shows the reverse-charge notice without the VAT summary block', () => {
    renderDetail(<InvoiceTaxDetail invoice={DRAFT} onClose={() => {}} onSaved={() => {}} onError={() => {}} />);
    expect(screen.queryByText('Due now')).toBeNull();
    expect(screen.queryByText('VAT amount')).toBeNull();
    expect(screen.getByRole('note')).toHaveTextContent(/VAT Act 1994 Section 55A/);
    expect(screen.getByRole('button', { name: /save vat & cis/i })).toBeInTheDocument();
  });

  it('saves treatment on a draft', async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    api.put.mockResolvedValue({
      invoice: { ...DRAFT, vat_treatment: 'standard', vat_amount: 109.6, reverse_charge_notice: null },
    });
    renderDetail(<InvoiceTaxDetail invoice={DRAFT} onClose={() => {}} onSaved={onSaved} onError={() => {}} />);
    await pickSelectOption(user, /vat treatment/i, 'standard');
    await user.click(screen.getByRole('button', { name: /save vat & cis/i }));
    expect(api.put).toHaveBeenCalledWith('/invoices/12/tax', {
      vat_treatment: 'standard',
      cis_applies: true,
      cis_rate: 20,
    });
    expect(onSaved).toHaveBeenCalled();
  });

  it('lets office rewrite a draft line description without changing qty or price', async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    api.put.mockResolvedValue({
      invoice: {
        ...DRAFT,
        items: [{ ...DRAFT.items[0], description: 'Installed x3 slates\nTower scaffolding erected' }],
      },
      synced: { quote: true, variations: 0 },
    });
    renderDetail(<InvoiceTaxDetail invoice={DRAFT} onClose={() => {}} onSaved={onSaved} onError={() => {}} />);
    const field = screen.getByLabelText(/invoice item 1 description/i);
    expect(field).toHaveValue('Slipped slates');
    await user.clear(field);
    await user.type(field, 'Installed x3 slates{enter}Tower scaffolding erected');
    await user.click(screen.getByRole('button', { name: /save changes/i }));
    expect(api.put).toHaveBeenCalledWith('/invoices/12/lines', {
      items: [expect.objectContaining({
        description: 'Installed x3 slates\nTower scaffolding erected',
        qty: 1,
        unit_price: 445,
      })],
    });
    expect(onSaved).toHaveBeenCalled();
    expect(onSaved.mock.calls[0][0].items[0].description).toContain('Installed x3 slates');
    expect(onSaved.mock.calls[0][1]).toEqual({ kind: 'lines', synced: { quote: true, variations: 0 } });
  });

  it('lets office change qty and unit price on a draft invoice', async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    api.put.mockResolvedValue({
      invoice: { ...DRAFT, items: [{ ...DRAFT.items[0], qty: 2, unit_price: 200 }], total: 480 },
      synced: { quote: true, variations: 0 },
    });
    renderDetail(<InvoiceTaxDetail invoice={DRAFT} onClose={() => {}} onSaved={onSaved} onError={() => {}} />);
    const qty = screen.getByLabelText(/quantity 1/i);
    const price = screen.getByLabelText(/unit price 1/i);
    await user.clear(qty);
    await user.type(qty, '2');
    await user.clear(price);
    await user.type(price, '200');
    await user.click(screen.getByRole('button', { name: /save changes/i }));
    expect(api.put).toHaveBeenCalledWith('/invoices/12/lines', {
      items: [expect.objectContaining({ description: 'Slipped slates', qty: 2, unit_price: 200 })],
    });
    expect(onSaved).toHaveBeenCalled();
  });

  it('shows line wording as read-only once the invoice is sent', () => {
    renderDetail(
      <InvoiceTaxDetail
        invoice={{ ...DRAFT, status: 'sent' }}
        onClose={() => {}}
        onSaved={() => {}}
        onError={() => {}}
      />,
    );
    expect(screen.getByText('Slipped slates')).toBeInTheDocument();
    expect(screen.queryByLabelText(/invoice item 1 description/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /save changes/i })).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent(/line items, vat and cis are locked/i);
  });

  it('does not offer save when the invoice is sent', () => {
    renderDetail(
      <InvoiceTaxDetail
        invoice={{ ...DRAFT, status: 'sent' }}
        onClose={() => {}}
        onSaved={() => {}}
        onError={() => {}}
      />,
    );
    expect(screen.getByRole('status')).toHaveTextContent(/invoice sent/i);
    expect(screen.getByRole('status')).toHaveTextContent(/already been sent to the customer/i);
    expect(screen.queryByRole('button', { name: /save vat & cis/i })).toBeNull();
  });

  it('downloads a PDF from the drawer without sending (requirement 11.3)', async () => {
    const user = userEvent.setup();
    api.post.mockResolvedValue({ pdf: 'inv.pdf' });
    api.download.mockResolvedValue();
    renderDetail(<InvoiceTaxDetail invoice={DRAFT} onClose={() => {}} onSaved={() => {}} onError={() => {}} />);
    await user.click(screen.getByRole('button', { name: /download pdf/i }));
    expect(api.post).toHaveBeenCalledWith('/invoices/12/pdf');
    expect(api.download).toHaveBeenCalledWith('/files/inv.pdf?download=1', 'INV-2026-0010.pdf');
    expect(api.post).not.toHaveBeenCalledWith('/invoices/12/send');
  });

  it('emails from the drawer and calls onSent (requirement 11.3)', async () => {
    const user = userEvent.setup();
    const onSent = vi.fn();
    api.post.mockResolvedValue({ ok: true });
    renderDetail(
      <InvoiceTaxDetail invoice={DRAFT} onClose={() => {}} onSaved={() => {}} onError={() => {}} onSent={onSent} />,
    );
    await user.click(screen.getByRole('button', { name: /send email/i }));
    expect(api.post).toHaveBeenCalledWith('/invoices/12/send', { channels: ['email'] });
    expect(onSent).toHaveBeenCalled();
  });

  it('sends WhatsApp from the drawer', async () => {
    const user = userEvent.setup();
    const onSent = vi.fn();
    api.post.mockResolvedValue({ ok: true, whatsapp: { waId: 'wamid.1' } });
    renderDetail(
      <InvoiceTaxDetail invoice={DRAFT} onClose={() => {}} onSaved={() => {}} onError={() => {}} onSent={onSent} />,
    );
    await user.click(screen.getByRole('button', { name: /send whatsapp/i }));
    expect(api.post).toHaveBeenCalledWith('/invoices/12/send', { channels: ['whatsapp'] });
    expect(onSent).toHaveBeenCalled();
  });

  it('shows sending until the email request finishes', async () => {
    let resolvePost;
    api.post.mockImplementation(() => new Promise((resolve) => { resolvePost = resolve; }));
    const user = userEvent.setup();
    renderDetail(
      <InvoiceTaxDetail invoice={DRAFT} onClose={() => {}} onSaved={() => {}} onError={() => {}} />,
    );
    await user.click(screen.getByRole('button', { name: /send email/i }));
    expect(await screen.findByText('Sending…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /send email/i })).toBeDisabled();
    resolvePost({ ok: true });
    await waitFor(() => expect(screen.queryByText('Sending…')).not.toBeInTheDocument());
  });

  it('offers resend on sent invoices but not paid (requirement 11.3)', () => {
    const { unmount } = renderDetail(
      <InvoiceTaxDetail invoice={{ ...DRAFT, status: 'sent' }} onClose={() => {}} onSaved={() => {}} onError={() => {}} />,
    );
    expect(screen.getByRole('button', { name: /send email/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /send whatsapp/i })).toBeInTheDocument();
    unmount();
    renderDetail(
      <InvoiceTaxDetail invoice={{ ...DRAFT, status: 'paid' }} onClose={() => {}} onSaved={() => {}} onError={() => {}} />,
    );
    expect(screen.queryByRole('button', { name: /send email/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /send whatsapp/i })).toBeNull();
    expect(screen.getByRole('button', { name: /download pdf/i })).toBeInTheDocument();
  });

  it('does not offer record payment in the edit drawer', () => {
    renderDetail(
      <InvoiceTaxDetail
        invoice={{ ...DRAFT, status: 'sent', amount_paid: 0, outstanding: 548, payments: [] }}
        onClose={() => {}}
        onSaved={() => {}}
        onError={() => {}}
      />,
    );
    expect(screen.getByText('No payments recorded.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^record payment$/i })).toBeNull();
    expect(screen.queryByLabelText(/amount received/i)).toBeNull();
  });
});
