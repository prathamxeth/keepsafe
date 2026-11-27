// Canonical text of the four seed documents, in insert order. They are byte-for-byte the files in
// test/fixtures/receipts/ (a test keeps the two identical), so each seed row's file_sha256 is the
// SHA-256 of its fixture, and ingesting a fixture later is a duplicate of the seeded receipt.
//
// Per the design's Seed data note: the three steering scenarios (an electronics purchase with a
// printed warranty, a restaurant split bill, and a streaming bill with a price hike) plus the one
// earlier invoice of the same streaming series that the hike is detected against. The earlier
// invoice comes first, so dated order matches ingest order.

export type SeedName = 'electronics-warranty' | 'restaurant-split' | 'streaming-earlier' | 'streaming-latest';

export interface SeedDocument {
  name: SeedName;
  text: string;
}

export const SEED_DOCUMENTS: readonly SeedDocument[] = [
  {
    name: 'electronics-warranty',
    text: `BestBuy
Store #1042
123 Market Street, Wilmington DE
Date: 2024-03-14
Order #88123

Sony WH-1000XM5 Wireless Headphones   $349.99

Subtotal   $349.99
Sales Tax   $0.00
Total   $349.99

Visa ****4242   $349.99

Manufacturer's 1-year limited warranty included with this purchase.
Thank you for shopping at BestBuy
`,
  },
  {
    name: 'restaurant-split',
    text: `The Copper Kettle
Table 12   Server: Dana
Date: 2024-04-06

Guest 1
1 x Margherita Pizza   $14.00
1 x Caesar Salad   $9.50
Guest 1 subtotal   $23.50

Guest 2
1 x Linguine Vongole   $19.00
2 x Sparkling Water   $7.00
Guest 2 subtotal   $26.00

Subtotal   $49.50
Tax (8%)   $3.96
Gratuity (18%)   $8.91
Total   $62.37

Split evenly between 2 guests
Guest 1 owes   $31.19
Guest 2 owes   $31.18
`,
  },
  {
    name: 'streaming-earlier',
    text: `StreamFlix, Inc.
Subscription invoice
Invoice #SF-2024-02-0187
Invoice date: 2024-02-15
Billing period: Feb 15, 2024 - Mar 14, 2024
Next billing date: 2024-03-16

Premium Plan - Feb 2024   $15.49

Total   $15.49

Paid with Visa ****4242
Your subscription renews automatically each month. Cancel anytime.
`,
  },
  {
    name: 'streaming-latest',
    text: `StreamFlix, Inc.
Subscription invoice
Invoice #SF-2024-03-0187
Invoice date: 2024-03-16
Billing period: Mar 16, 2024 - Apr 15, 2024
Next billing date: 2024-04-16

Premium Plan - Mar 2024   $17.99

Total   $17.99

Paid with Visa ****4242
Your subscription renews automatically each month. Cancel anytime.
`,
  },
];
