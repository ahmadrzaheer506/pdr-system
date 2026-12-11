import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import CustomerTimeline from './CustomerTimeline.jsx';

const ITEMS = [
  {
    id: 'message-1',
    type: 'message',
    at: '2026-01-02T10:00:00Z',
    summary: 'WhatsApp enquiry',
    user_name: null,
    meta: { channel: 'whatsapp', direction: 'in', status: 'received' },
  },
  {
    id: 'message-2',
    type: 'call',
    at: '2026-01-01T09:00:00Z',
    summary: 'Called about guttering',
    user_name: 'Lisa',
    meta: { channel: 'phone', direction: 'in', status: 'logged' },
  },
  {
    id: 'message-3',
    type: 'note',
    at: '2026-01-03T11:00:00Z',
    summary: 'Needs scaffold',
    user_name: 'Paul',
    meta: { channel: 'note', direction: 'out', status: 'logged' },
  },
  {
    id: 'activity-10',
    type: 'quote',
    at: '2026-01-02T12:00:00Z',
    summary: 'Quote Q-2026-0001 created - £1,200.00',
    user_name: 'Lisa',
    meta: { kind: 'quote_created' },
  },
  {
    id: 'activity-11',
    type: 'job',
    at: '2026-01-04T08:00:00Z',
    summary: 'Job "Re-roof" created',
    user_name: 'Lisa',
    meta: { kind: 'job_created' },
  },
  {
    id: 'activity-12',
    type: 'invoice',
    at: '2026-01-05T09:00:00Z',
    summary: 'Invoice INV-2026-0001 created - £1,200.00',
    user_name: 'Lisa',
    meta: { kind: 'invoice_created' },
  },
];

describe('CustomerTimeline (requirement 2.3)', () => {
  it('renders all six timeline types', () => {
    render(<CustomerTimeline items={ITEMS} />);
    expect(screen.getByText('WhatsApp enquiry')).toBeInTheDocument();
    expect(screen.getByText('Called about guttering')).toBeInTheDocument();
    expect(screen.getByText('Needs scaffold')).toBeInTheDocument();
    expect(screen.getByText(/Quote Q-2026-0001/)).toBeInTheDocument();
    expect(screen.getByText(/Job "Re-roof"/)).toBeInTheDocument();
    expect(screen.getByText(/Invoice INV-2026-0001/)).toBeInTheDocument();
    expect(screen.getAllByText('WhatsApp').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/Received/)).toBeInTheDocument();
    expect(screen.getAllByText('Call').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Note').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Quote').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Job').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Invoice').length).toBeGreaterThanOrEqual(1);
  });

  it('shows outbound email body on the dark bubble', () => {
    render(<CustomerTimeline items={[{
      id: 'message-email-out',
      type: 'message',
      at: '2026-10-21T00:47:00Z',
      summary: 'Hi Sahil,\n\nThank you for the opportunity to quote.',
      meta: { channel: 'email', direction: 'out', status: 'sent' },
    }]} />);
    expect(screen.getByText(/thank you for the opportunity to quote/i)).toBeInTheDocument();
    expect(screen.getByText(/hi sahil/i)).toBeInTheDocument();
    expect(screen.getByText('Email')).toBeInTheDocument();
    expect(screen.getByText(/Sent/)).toBeInTheDocument();
  });

  it('shows a failed WhatsApp reply with the error', () => {
    render(<CustomerTimeline items={[{
      id: 'message-wa-fail',
      type: 'message',
      at: '2026-10-21T00:47:00Z',
      summary: 'Thanks for your enquiry',
      meta: {
        channel: 'whatsapp',
        direction: 'out',
        status: 'failed',
        error: 'WhatsApp blocked this send because the customer has not messaged your business number',
      },
    }]} />);
    expect(screen.getByText('WhatsApp')).toBeInTheDocument();
    expect(screen.getByText(/Failed/)).toBeInTheDocument();
    expect(screen.getByText(/has not messaged your business number/i)).toBeInTheDocument();
  });

  it('shows empty state when there are no items', () => {
    render(<CustomerTimeline items={[]} />);
    expect(screen.getByText(/no activity yet/i)).toBeInTheDocument();
  });

  it('keeps a default height when empty and scrolls a long feed', () => {
    const { rerender } = render(<CustomerTimeline items={[]} />);
    const empty = screen.getByRole('region', { name: /activity timeline/i });
    expect(empty.className).toMatch(/min-h-64/);
    expect(empty.className).not.toMatch(/overflow-y-auto/);

    rerender(<CustomerTimeline items={ITEMS} />);
    const feed = screen.getByRole('region', { name: /activity timeline/i });
    expect(feed.className).toMatch(/sm:overflow-y-auto/);
    expect(feed.className).toMatch(/sm:max-h-\[32rem\]/);
  });

  it('renders an inbound WhatsApp photo when the message has a stored file', () => {
    render(<CustomerTimeline customerId={9} items={[{
      id: 'message-photo',
      type: 'message',
      at: '2026-12-01T18:13:00Z',
      summary: 'Photo',
      meta: {
        channel: 'whatsapp',
        direction: 'in',
        status: 'received',
        type: 'image',
        file_id: 41,
        mime: 'image/jpeg',
      },
    }]} />);
    const img = screen.getByRole('button', { name: /open photo/i }).querySelector('img');
    expect(img).toHaveAttribute('src', '/api/customers/9/files/41');
    expect(screen.queryByText('Photo')).not.toBeInTheDocument();
  });

  it('keeps a real caption under a WhatsApp photo', () => {
    render(<CustomerTimeline customerId={9} items={[{
      id: 'message-photo-caption',
      type: 'message',
      at: '2026-12-01T18:14:00Z',
      summary: 'Think it is under the tiles here',
      meta: {
        channel: 'whatsapp',
        direction: 'in',
        status: 'received',
        type: 'image',
        file_id: 41,
        mime: 'image/jpeg',
      },
    }]} />);
    expect(screen.getByText('Think it is under the tiles here')).toBeInTheDocument();
  });

  it('does not show the old [image message] placeholder on the timeline', () => {
    render(<CustomerTimeline customerId={9} items={[{
      id: 'message-old-photo',
      type: 'message',
      at: '2026-12-01T19:17:00Z',
      summary: '[image message]',
      meta: {
        channel: 'whatsapp',
        direction: 'in',
        status: 'received',
        type: 'image',
        stored_name: 'wa-8-51.jpg',
        mime: 'image/jpeg',
      },
    }]} />);
    expect(screen.queryByText('[image message]')).not.toBeInTheDocument();
    const img = screen.getByRole('button', { name: /open photo/i }).querySelector('img');
    expect(img).toHaveAttribute('src', '/api/files/wa-8-51.jpg');
  });

  it('plays an inbound WhatsApp video when the file is stored', () => {
    render(<CustomerTimeline customerId={9} items={[{
      id: 'message-video',
      type: 'message',
      at: '2026-12-01T19:00:00Z',
      summary: 'Video',
      meta: {
        channel: 'whatsapp',
        direction: 'in',
        status: 'received',
        type: 'video',
        stored_name: 'wa-8-52.mp4',
        mime: 'video/mp4',
      },
    }]} />);
    const video = screen.getByLabelText('Video');
    expect(video).toHaveAttribute('src', '/api/files/wa-8-52.mp4');
    expect(screen.queryByText('Video')).not.toBeInTheDocument();
  });

  it('plays an inbound voice note when the file is stored', () => {
    render(<CustomerTimeline customerId={9} items={[{
      id: 'message-audio',
      type: 'message',
      at: '2026-12-01T19:00:00Z',
      summary: '[audio message]',
      meta: {
        channel: 'whatsapp',
        direction: 'in',
        status: 'received',
        type: 'audio',
        stored_name: 'wa-8-53.ogg',
        mime: 'audio/ogg',
      },
    }]} />);
    expect(screen.queryByText('[audio message]')).not.toBeInTheDocument();
    const player = screen.getByLabelText('Voice note');
    expect(player.querySelector('audio')).toHaveAttribute('src', '/api/files/wa-8-53.ogg');
    expect(screen.getByRole('button', { name: /play voice note/i })).toBeInTheDocument();
  });

  it('offers a download for an inbound document', () => {
    render(<CustomerTimeline customerId={9} items={[{
      id: 'message-doc',
      type: 'message',
      at: '2026-12-01T19:00:00Z',
      summary: 'survey.pdf',
      meta: {
        channel: 'whatsapp',
        direction: 'in',
        status: 'received',
        type: 'document',
        stored_name: 'wa-8-54.pdf',
        mime: 'application/pdf',
        filename: 'survey.pdf',
      },
    }]} />);
    const link = screen.getByRole('link', { name: /download survey.pdf/i });
    expect(link).toHaveAttribute('href', '/api/files/wa-8-54.pdf?download=1');
    expect(screen.getByText(/pdf · tap to download/i)).toBeInTheDocument();
    expect(screen.getAllByText('survey.pdf')).toHaveLength(1);
  });

  it('labels a historic image placeholder as Photo when the file is gone', () => {
    render(<CustomerTimeline customerId={9} items={[{
      id: 'message-lost-photo',
      type: 'message',
      at: '2026-12-01T19:17:00Z',
      summary: '[image message]',
      meta: { channel: 'whatsapp', direction: 'in', status: 'received', type: 'image' },
    }]} />);
    expect(screen.queryByText('[image message]')).not.toBeInTheDocument();
    expect(screen.getByText('Photo')).toBeInTheDocument();
  });

  it('stamps Edited on the original WhatsApp bubble and hides leftover [edit message]', () => {
    render(<CustomerTimeline items={[
      {
        id: 'message-1',
        type: 'message',
        at: '2026-12-02T17:49:00Z',
        summary: 'Hi Thankyou very much',
        meta: { channel: 'whatsapp', direction: 'in', status: 'received' },
      },
      {
        id: 'message-2',
        type: 'message',
        at: '2026-12-02T17:50:00Z',
        summary: '[edit message]',
        meta: { channel: 'whatsapp', direction: 'in', status: 'received', type: 'edit' },
      },
    ]} />);
    expect(screen.getByText('Hi Thankyou very much')).toBeInTheDocument();
    expect(screen.getByText(/Edited/)).toBeInTheDocument();
    expect(screen.queryByText('[edit message]')).not.toBeInTheDocument();
  });

  it('does not stamp Edited on quote or job rows when an edit placeholder is leftover', () => {
    render(<CustomerTimeline items={[
      {
        id: 'activity-10',
        type: 'quote',
        at: '2026-12-02T12:00:00Z',
        summary: 'Quote Q-2026-0061 created - £16,255.20',
        meta: { kind: 'quote_created' },
      },
      {
        id: 'message-edit',
        type: 'message',
        at: '2026-12-02T17:50:00Z',
        summary: '[edit message]',
        meta: { channel: 'whatsapp', direction: 'in', type: 'edit' },
      },
    ]} />);
    expect(screen.getByText(/Quote Q-2026-0061/)).toBeInTheDocument();
    expect(screen.queryByText(/Edited/)).not.toBeInTheDocument();
    expect(screen.queryByText('[edit message]')).not.toBeInTheDocument();
  });

  it('shows a readable label instead of [unsupported message]', () => {
    render(<CustomerTimeline items={[{
      id: 'message-unsup',
      type: 'message',
      at: '2026-12-02T21:02:00Z',
      summary: '[unsupported message]',
      meta: { channel: 'whatsapp', direction: 'in', status: 'received', type: 'unsupported' },
    }]} />);
    expect(screen.getByText(/isn’t available here/i)).toBeInTheDocument();
    expect(screen.queryByText('[unsupported message]')).not.toBeInTheDocument();
  });

  it('shows a WhatsApp reaction on the original bubble and hides leftover [reaction message]', () => {
    render(<CustomerTimeline items={[
      {
        id: 'message-1',
        type: 'message',
        at: '2026-12-03T15:38:00Z',
        summary: 'Please send the invoice',
        meta: {
          channel: 'whatsapp',
          direction: 'in',
          status: 'received',
          reactions: [{ emoji: '👍', from: 'in' }],
        },
      },
      {
        id: 'message-2',
        type: 'message',
        at: '2026-12-03T15:40:00Z',
        summary: '[reaction message]',
        meta: { channel: 'whatsapp', direction: 'in', status: 'received', type: 'reaction' },
      },
    ]} />);
    expect(screen.getByText('Please send the invoice')).toBeInTheDocument();
    expect(screen.getByLabelText('Reaction 👍')).toBeInTheDocument();
    expect(screen.queryByText('[reaction message]')).not.toBeInTheDocument();
  });

  it('labels property type and roof type on a website enquiry', () => {
    render(<CustomerTimeline items={[{
      id: 'message-web',
      type: 'message',
      at: '2026-10-20T23:02:00Z',
      summary: 'Fascias · House · Pitched, slate · Emergency\nThis is developer testing,',
      meta: {
        channel: 'website',
        direction: 'in',
        service: 'Fascias, Soffits & Guttering',
        property_type: 'House',
        roof_type: 'Pitched, slate',
        urgency: 'Emergency',
        enquiry_message: 'This is developer testing,',
      },
    }]} />);
    expect(screen.getByText('Property type')).toBeInTheDocument();
    expect(screen.getByText('House')).toBeInTheDocument();
    expect(screen.getByText('Roof type')).toBeInTheDocument();
    expect(screen.getByText('Pitched, slate')).toBeInTheDocument();
    expect(screen.queryByText(/Fascias · House/)).not.toBeInTheDocument();
  });
});
