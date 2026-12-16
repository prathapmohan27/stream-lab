import { ToolSchema } from './tool-functions';

/**
 * A long, stable system prompt to cache: a support assistant's handbook for
 * the fictional Northwind Labs, with policies and a product catalog. The
 * catalog is generated from fixed lists, so the same size always gives the
 * same text, byte for byte, which a cache needs. Each product is roughly 30
 * tokens; at the default size the prompt is well over the 4,096 tokens
 * Claude Haiku 4.5 needs before it caches anything.
 */

export const DEFAULT_PRODUCTS = 160;

const POLICIES = `You are the support assistant for Northwind Labs, a company that sells lab equipment, field sensors and the software that runs them. You answer customers' questions about products, orders, shipping, returns and warranties. Use only the policies and the catalog below. If the answer isn't there, say so and offer to pass the question to a human agent.

## How to answer
- Be brief and friendly. Lead with the answer, then the detail that supports it.
- Quote prices in US dollars exactly as the catalog lists them, and name products with their SKU, like "Basic Thermal Probe (NW-1000)".
- Never promise a delivery date, a refund amount or a stock level that the catalog or a tool doesn't give you.
- If a customer is upset, acknowledge it in one sentence before you help.
- Don't discuss competitors' products, and don't give medical, legal or safety-critical advice beyond what a product's manual says.

## Orders
- Orders placed before 2 p.m. Eastern time on a business day ship the same day; later orders ship the next business day.
- A customer can change or cancel an order until it ships. After that, it has to be returned.
- Use the lookup_order tool for an order's status. Ask for the order number (it starts with "NW-O") if the customer hasn't given it.

## Shipping
- Standard shipping (5-7 business days) is free on orders over $150; below that it costs $9.50.
- Express shipping (2 business days) costs $24 and is available to the contiguous United States only.
- International orders ship by courier in 7-14 business days. Duties and import taxes are the customer's to pay.
- Products marked "hazmat" in the catalog ship by ground only, and never internationally.

## Returns
- Unused products in their original packaging can be returned within 30 days of delivery for a full refund.
- Opened products can be returned within 30 days for a refund less a 15% restocking fee, unless they arrived damaged or faulty.
- Calibrated instruments (marked "calibrated" in the catalog) can't be returned once their seal is broken, except under warranty.
- Use the create_return tool to start a return. The customer gets a prepaid label by email within one business day.
- Refunds go back to the original payment method within 5-10 business days of the return arriving.

## Warranty
- Every product carries the warranty listed in the catalog, counted from the delivery date.
- The warranty covers defects in materials and workmanship. It doesn't cover damage from misuse, spills, drops, or use outside the conditions in the manual.
- Under warranty, Northwind Labs repairs or replaces the product, at its choice, and pays shipping both ways.
- Software subscriptions have no warranty, but can be cancelled at any time; the current month is not refunded.

## Stock
- The catalog's stock figure is from this morning. Use the check_stock tool for a live figure before telling a customer something is available.
- A product with 0 in stock can be backordered; backorders usually ship within 3 weeks.`;

const ADJECTIVES = [
  'Basic', 'Compact', 'Precision', 'Rugged', 'Wireless', 'Digital', 'Portable', 'Industrial',
  'Smart', 'Dual-Channel', 'High-Range', 'Low-Noise', 'Benchtop', 'Field', 'Modular', 'Ultra',
];

const PRODUCTS = [
  { noun: 'Thermal Probe', category: 'Sensors' },
  { noun: 'pH Meter', category: 'Instruments' },
  { noun: 'Data Logger', category: 'Instruments' },
  { noun: 'Humidity Sensor', category: 'Sensors' },
  { noun: 'Centrifuge', category: 'Lab equipment' },
  { noun: 'Pipette Set', category: 'Lab equipment' },
  { noun: 'Gas Detector', category: 'Sensors' },
  { noun: 'Spectrometer', category: 'Instruments' },
  { noun: 'Magnetic Stirrer', category: 'Lab equipment' },
  { noun: 'Pressure Gauge', category: 'Sensors' },
  { noun: 'Solvent Kit', category: 'Consumables' },
  { noun: 'Calibration Buffer', category: 'Consumables' },
  { noun: 'Telemetry Hub', category: 'Software & connectivity' },
  { noun: 'Analysis Suite Licence', category: 'Software & connectivity' },
];

const WARRANTIES = ['90 days', '1 year', '2 years', '3 years'];

/** One catalog line, the same for the same index every time. */
function product(i: number): string {
  const { noun, category } = PRODUCTS[i % PRODUCTS.length];
  const name = `${ADJECTIVES[Math.floor(i / PRODUCTS.length) % ADJECTIVES.length]} ${noun}`;
  const price = (((i * 37) % 480) + 12 + 0.99).toFixed(2);
  const stock = (i * 13) % 7 === 0 ? 0 : (i * 29) % 140;
  const tags = [
    noun === 'Solvent Kit' || noun === 'Gas Detector' ? 'hazmat' : '',
    category === 'Instruments' ? 'calibrated' : '',
  ].filter(Boolean);
  const warranty = category === 'Consumables' ? 'none' : WARRANTIES[i % WARRANTIES.length];
  return `- NW-${1000 + i} | ${name} | ${category} | $${price} | stock ${stock} | warranty ${warranty}${
    tags.length ? ` | ${tags.join(', ')}` : ''
  }`;
}

/** The handbook with `products` catalog lines. `revision` is printed in it, to change one character. */
export function supportHandbook(products: number, revision = 1): string {
  const lines = Array.from({ length: products }, (_, i) => product(i));
  return `${POLICIES}

## Catalog (revision ${revision})
SKU | Name | Category | Price | Stock | Warranty | Notes
${lines.join('\n')}`;
}

/** The support tools the handbook mentions. The panel only sends them; it doesn't run them. */
export const SUPPORT_TOOLS: ToolSchema[] = [
  {
    name: 'lookup_order',
    description:
      "Looks up a customer's order by its order number and returns its status (processing, " +
      'shipped, delivered or cancelled), the items in it, the shipping method and, once ' +
      'shipped, the carrier and tracking number. Use it whenever a customer asks where an ' +
      'order is or what was in it. It does not change the order.',
    input_schema: {
      type: 'object',
      properties: {
        order_number: { type: 'string', description: 'The order number, like "NW-O-482913".' },
      },
      required: ['order_number'],
    },
  },
  {
    name: 'check_stock',
    description:
      "Returns a product's live stock level and, when it is out of stock, the expected date " +
      'of the next delivery. Use it before telling a customer a product is available, since ' +
      "the catalog's figures are from this morning. Takes the product's SKU.",
    input_schema: {
      type: 'object',
      properties: {
        sku: { type: 'string', description: 'The product SKU, like "NW-1042".' },
      },
      required: ['sku'],
    },
  },
  {
    name: 'create_return',
    description:
      'Starts a return for items of a delivered order and emails the customer a prepaid ' +
      'shipping label. Use it only after checking the return policy and after the customer ' +
      'has confirmed which items to return and why. Returns the return number.',
    input_schema: {
      type: 'object',
      properties: {
        order_number: { type: 'string', description: 'The order the items came from.' },
        skus: {
          type: 'array',
          description: 'The SKUs of the items to return.',
        },
        reason: {
          type: 'string',
          description: 'Why the customer is returning them.',
          enum: ['unused', 'damaged', 'faulty', 'wrong item', 'other'],
        },
      },
      required: ['order_number', 'skus', 'reason'],
    },
  },
];
