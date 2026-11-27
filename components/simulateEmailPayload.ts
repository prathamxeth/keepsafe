// The canned payload behind "Simulate email receipt". Every call gets a new receivedAt and a new
// order number, so every click stores a new receipt, while posting the same payload twice is a
// duplicate (design: API POST /api/ingest/email).
//
// The body is dated the day it is sent and prints a 14-day return policy and a 1-year warranty, so
// a fresh receipt shows an amber countdown (14 days left) and an emerald one. The date is printed in
// the body like any emailed receipt; the route never fills fields from receivedAt.

export interface SimulatedEmail {
  from: string;
  subject: string;
  body: string;
  bodyFormat: 'text';
  receivedAt: string;
}

let lastMs = 0;

/** `nowMs` is injectable for tests. Times strictly increase across calls, even within one millisecond. */
export function buildSimulatedEmail(nowMs: number = Date.now()): SimulatedEmail {
  const ms = Math.max(Math.trunc(nowMs), lastMs + 1);
  lastMs = ms;
  const receivedAt = new Date(ms).toISOString();
  const order = `NW-${ms.toString(36).toUpperCase()}`;
  const body = [
    'Northwind Electronics',
    'Order confirmation',
    `Order #${order}`,
    `Date: ${receivedAt.slice(0, 10)}`,
    '',
    'USB-C Docking Station   $129.99',
    '2 x HDMI Cable   $19.98',
    '',
    'Subtotal   $149.97',
    'Sales Tax   $12.37',
    'Total   $162.34',
    '',
    '14-day return policy. Returns accepted with receipt.',
    '1-year limited warranty.',
    'Thank you for shopping with Northwind.',
    '',
  ].join('\n');
  return {
    from: 'orders@northwind.example',
    subject: `Your Northwind order ${order}`,
    body,
    bodyFormat: 'text',
    receivedAt,
  };
}
