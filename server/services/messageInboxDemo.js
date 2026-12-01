/**
 * Local sample chats for the Messages inbox.
 * Only inserts into channels that are actually live (Mailgun / WhatsApp Cloud).
 */
const { WhatsAppThread, WhatsAppMessage } = require('../models');
const whatsapp = require('../integrations/whatsapp');
const email = require('../integrations/email');

function minutesAgo(mins) {
  return new Date(Date.now() - mins * 60 * 1000);
}

const WHATSAPP_DEMOS = [
  {
    phone: '447700900221',
    display_phone: '+447700900221',
    display_name: 'Helen Cooper',
    at: minutesAgo(12),
    last_preview: 'Valley gutter is leaking onto the landing in Pudsey. Can you quote?',
    messages: [
      { direction: 'in', body: 'Hi, is this Paul Douglas Roofing?', status: 'received' },
      { direction: 'in', body: 'Valley gutter is leaking onto the landing in Pudsey. Can you quote?', status: 'received' },
    ],
  },
  {
    phone: '447700900222',
    display_phone: '+447700900222',
    display_name: 'Dales Roofing Supplies',
    at: minutesAgo(18),
    last_preview: 'Pallet of 20x10 slates ready for collection tomorrow.',
    messages: [
      { direction: 'in', body: 'Pallet of 20x10 slates ready for collection tomorrow.', status: 'received' },
    ],
  },
  {
    phone: '447700900231',
    display_phone: '+447700900231',
    display_name: 'Tom Bradley',
    at: minutesAgo(25),
    last_preview: 'Chimney stack is smoking into the loft after last night’s rain.',
    messages: [
      { direction: 'in', body: 'Chimney stack is smoking into the loft after last night’s rain.', status: 'received' },
    ],
  },
  {
    phone: '447700900232',
    display_phone: '+447700900232',
    display_name: 'Aisha Khan',
    at: minutesAgo(40),
    last_preview: 'Need a price for a full slate roof in Horsforth please.',
    messages: [
      { direction: 'in', body: 'Need a price for a full slate roof in Horsforth please.', status: 'received' },
    ],
  },
  {
    phone: '447700900233',
    display_phone: '+447700900233',
    display_name: 'Leeds Scaffold Ltd',
    at: minutesAgo(55),
    last_preview: 'Tower is booked for Thursday 8am — confirm access?',
    messages: [
      { direction: 'in', body: 'Tower is booked for Thursday 8am — confirm access?', status: 'received' },
    ],
  },
  {
    phone: '447700900234',
    display_phone: '+447700900234',
    display_name: 'Mark Whittaker',
    at: minutesAgo(70),
    last_preview: 'Garage roof felt is torn. Can you look this week?',
    messages: [
      { direction: 'in', body: 'Garage roof felt is torn. Can you look this week?', status: 'received' },
    ],
  },
  {
    phone: '447700900235',
    display_phone: '+447700900235',
    display_name: 'Sophie Ellis',
    at: minutesAgo(95),
    last_preview: 'Following up on the quote for the rear dormer.',
    messages: [
      { direction: 'in', body: 'Following up on the quote for the rear dormer.', status: 'received' },
    ],
  },
  {
    phone: '447700900236',
    display_phone: '+447700900236',
    display_name: 'James O’Neill',
    at: minutesAgo(140),
    last_preview: 'Storm took tiles off the front elevation in Farsley.',
    messages: [
      { direction: 'in', body: 'Storm took tiles off the front elevation in Farsley.', status: 'received' },
    ],
  },
];

function emailDemo(name, addr, subject, body, mins) {
  return {
    phone: addr,
    display_phone: addr,
    display_name: name,
    at: minutesAgo(mins),
    last_preview: `${subject}\n\n${body}`,
    messages: [{
      direction: 'in',
      body: `${subject}\n\n${body}`,
      status: 'received',
      meta: { email: addr, subject, demo: true },
    }],
  };
}

const EMAIL_DEMOS = [
  emailDemo('Priya Nair', 'priya.nair@example.co.uk', 'Roof quote', 'Please call about a leaking rear extension in Headingley.', 20),
  emailDemo('Oak & Stone Builders', 'office@example-builder.co.uk', 'Subcontract enquiry', 'Can you price a small lead bay on a listed terrace?', 35),
  emailDemo('Rachel Hurst', 'rachel.hurst@example.co.uk', 'Insurance claim', 'Insurer asked for a spec after the storm damage on Otley Road.', 50),
  emailDemo('Slate & Co', 'billing@slateandco.example.co.uk', 'Delivery note', 'Invoice 4412 attached for last week’s York stone ridge.', 80),
  emailDemo('Nigel Park', 'nigel.park@example.co.uk', 'New build roof', 'Can you quote a cut roof on a four-bed in Rawdon?', 110),
  emailDemo('Kirkstall Homes', 'enquiries@kirkstall-homes.example.co.uk', 'Site package', 'Looking for a labour-only price on plots 4–7.', 165),
];

async function insertChannelDemos(channel, items) {
  const created = [];
  for (const item of items) {
    const existing = await WhatsAppThread.findOne({ where: { channel, phone: item.phone } });
    if (existing) continue;
    const thread = await WhatsAppThread.create({
      channel,
      phone: item.phone,
      display_phone: item.display_phone,
      display_name: item.display_name,
      status: 'pending',
      last_message_at: item.at || new Date(),
      last_preview: item.last_preview,
      unread_count: item.messages.length,
    });
    for (const msg of item.messages) {
      await WhatsAppMessage.create({
        thread_id: thread.id,
        direction: msg.direction,
        body: msg.body,
        meta: msg.meta && typeof msg.meta === 'object' ? msg.meta : { demo: true },
        status: msg.status || 'received',
      });
    }
    created.push({ channel, id: thread.id, name: item.display_name });
  }
  return created;
}

/**
 * Insert sample WhatsApp / email threads when those integrations are live.
 * Facebook and SMS stay empty until they are connected.
 */
async function seedConnectedInboxDemos() {
  const created = [];
  const skipped = [];
  if (whatsapp.isConfigured()) {
    created.push(...await insertChannelDemos('whatsapp', WHATSAPP_DEMOS));
  } else {
    skipped.push('whatsapp');
  }
  if (email.isConfigured()) {
    created.push(...await insertChannelDemos('email', EMAIL_DEMOS));
  } else {
    skipped.push('email');
  }
  skipped.push('facebook', 'sms');
  return { created, skipped };
}

module.exports = { seedConnectedInboxDemos };
