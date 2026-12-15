import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import InvoiceActionsMenu from './InvoiceActionsMenu.jsx';

const BASE = {
  id: 12,
  ref: 'INV-2026-0010',
  status: 'draft',
  can_whatsapp: true,
  can_email: true,
};

async function openMenu(user, invoice = BASE) {
  render(
    <InvoiceActionsMenu
      invoice={invoice}
      onEdit={() => {}}
      onPdf={() => {}}
      onSend={() => {}}
      onPay={() => {}}
    />,
  );
  await user.click(screen.getByRole('button', { name: /actions for inv-2026-0010/i }));
}

describe('InvoiceActionsMenu', () => {
  it('shows send and payment on a draft', async () => {
    const user = userEvent.setup();
    await openMenu(user);
    expect(screen.getByRole('menuitem', { name: /^edit$/i })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /download pdf/i })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /send whatsapp/i })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /send email/i })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /record payment/i })).toBeInTheDocument();
  });

  it('hides send and payment on a paid invoice', async () => {
    const user = userEvent.setup();
    await openMenu(user, { ...BASE, status: 'paid' });
    expect(screen.getByRole('menuitem', { name: /^edit$/i })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /download pdf/i })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /send email/i })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /send whatsapp/i })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /record payment/i })).toBeNull();
  });

  it('keeps payment on part-paid and overdue but not send', async () => {
    const user = userEvent.setup();
    const { unmount } = render(
      <InvoiceActionsMenu invoice={{ ...BASE, status: 'part_paid' }} onEdit={() => {}} onPdf={() => {}} onSend={() => {}} onPay={() => {}} />,
    );
    await user.click(screen.getByRole('button', { name: /actions for inv-2026-0010/i }));
    expect(screen.getByRole('menuitem', { name: /record payment/i })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /send email/i })).toBeNull();
    unmount();
    render(
      <InvoiceActionsMenu invoice={{ ...BASE, status: 'overdue' }} onEdit={() => {}} onPdf={() => {}} onSend={() => {}} onPay={() => {}} />,
    );
    await user.click(screen.getByRole('button', { name: /actions for inv-2026-0010/i }));
    expect(screen.getByRole('menuitem', { name: /record payment/i })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /send whatsapp/i })).toBeNull();
  });

  it('disables WhatsApp when the customer has no phone', async () => {
    const user = userEvent.setup();
    await openMenu(user, { ...BASE, can_whatsapp: false });
    expect(screen.getByRole('menuitem', { name: /send whatsapp/i })).toBeDisabled();
    expect(screen.getByRole('menuitem', { name: /send email/i })).not.toBeDisabled();
  });
});
