import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import WhatsAppConsent from './WhatsAppConsent.jsx';
import { api } from '../lib/api';
import { pickSelectOption } from '../test/selectMenu.js';

vi.mock('../lib/api', () => ({
  api: { put: vi.fn() },
}));

const PHONES = [
  { id: 21, value: '07700 900100', type: 'mobile', is_primary: true },
  { id: 22, value: '0118 496 0000', type: 'landline', is_primary: false },
];

function renderCard(props = {}) {
  const onChanged = vi.fn();
  const onError = vi.fn();
  const view = render(
    <WhatsAppConsent
      customerId={9}
      phones={PHONES}
      consent={[]}
      onChanged={onChanged}
      onError={onError}
      {...props}
    />,
  );
  return { onChanged, onError, ...view };
}

describe('WhatsApp permission card', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.put.mockResolvedValue({ ok: true });
  });

  it('shows nothing when the customer has no phone number', () => {
    const { container } = renderCard({ phones: [] });
    expect(container).toBeEmptyDOMElement();
  });

  it('lists every number as not recorded when nothing is saved', () => {
    renderCard({ consent: undefined });
    expect(screen.getByRole('heading', { name: 'WhatsApp permission' })).toBeInTheDocument();
    expect(screen.getByText('07700 900100')).toBeInTheDocument();
    expect(screen.getByText('0118 496 0000')).toBeInTheDocument();
    expect(screen.getAllByText('Has not messaged you on WhatsApp. Follow-ups go by email instead.')).toHaveLength(2);
    expect(screen.getByLabelText('WhatsApp permission for 07700 900100')).toHaveTextContent('Not recorded');
  });

  it('explains each saved state in plain words', () => {
    renderCard({
      consent: [
        { phone_id: 21, value: '07700 900100', status: 'opted_out', source: 'keyword', has_chat: true },
        { phone_id: 22, value: '0118 496 0000', status: 'opted_in', source: 'website', has_chat: false },
      ],
    });
    expect(screen.getByText('They replied STOP on WhatsApp.')).toBeInTheDocument();
    expect(screen.getByText('Agreed - website enquiry form.')).toBeInTheDocument();
    expect(screen.getByLabelText('WhatsApp permission for 07700 900100')).toHaveTextContent('Do not WhatsApp');
    expect(screen.getByLabelText('WhatsApp permission for 0118 496 0000')).toHaveTextContent('Agreed to WhatsApp');
  });

  it('says follow-ups can use WhatsApp once the customer has messaged there', () => {
    renderCard({
      consent: [{ phone_id: 21, value: '07700 900100', status: null, source: null, has_chat: true }],
    });
    expect(screen.getByText('Has messaged you on WhatsApp, so follow-ups can use it.')).toBeInTheDocument();
  });

  it('notes an office opt-out differently from a STOP reply', () => {
    renderCard({
      consent: [{ phone_id: 21, value: '07700 900100', status: 'opted_out', source: 'office', has_chat: false }],
    });
    expect(screen.getByText('Marked do not WhatsApp by the office.')).toBeInTheDocument();
  });

  it('saves "Do not WhatsApp" for the chosen number and reports the change', async () => {
    const user = userEvent.setup({ delay: null });
    const { onChanged, onError } = renderCard();
    await pickSelectOption(user, 'WhatsApp permission for 07700 900100', 'opted_out');
    await waitFor(() => {
      expect(api.put).toHaveBeenCalledWith('/customers/9/phones/21/whatsapp-consent', { status: 'opted_out' });
    });
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(onError).not.toHaveBeenCalled();
  });

  it('can clear a saved choice back to not recorded', async () => {
    const user = userEvent.setup({ delay: null });
    renderCard({
      consent: [{ phone_id: 22, value: '0118 496 0000', status: 'opted_in', source: 'office', has_chat: false }],
    });
    await pickSelectOption(user, 'WhatsApp permission for 0118 496 0000', 'unset');
    await waitFor(() => {
      expect(api.put).toHaveBeenCalledWith('/customers/9/phones/22/whatsapp-consent', { status: 'unset' });
    });
  });

  it('does not call the server when the same choice is picked again', async () => {
    const user = userEvent.setup({ delay: null });
    const { onChanged } = renderCard();
    await pickSelectOption(user, 'WhatsApp permission for 07700 900100', 'unset');
    expect(api.put).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('reports a failed save and leaves the card usable', async () => {
    api.put.mockRejectedValue(new Error('Could not save the WhatsApp permission. Please try again.'));
    const user = userEvent.setup({ delay: null });
    const { onChanged, onError } = renderCard();
    await pickSelectOption(user, 'WhatsApp permission for 07700 900100', 'opted_in');
    await waitFor(() => {
      expect(onError).toHaveBeenCalledWith('Could not save the WhatsApp permission. Please try again.');
    });
    expect(onChanged).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(screen.getByLabelText('WhatsApp permission for 07700 900100')).not.toBeDisabled();
    });
  });
});
