/**
 * A stand-in for the course's streaming.csv: one row per user of a
 * streaming service, and whether they cancelled (churned). The course's file
 * is a separate download, so this one is generated, with the same kind of
 * columns and a churn that depends mostly on customer service interactions,
 * then on viewing hours, payment failures and tenure, so an analysis has
 * real drivers to find. A fixed seed makes the same file every time.
 */

export const STREAMING_CSV_NAME = 'streaming.csv';

const TIERS = [
  { name: 'Basic', fee: 8.99, share: 0.45 },
  { name: 'Standard', fee: 13.99, share: 0.35 },
  { name: 'Premium', fee: 19.99, share: 0.2 },
];

const COLUMNS = [
  'UserID',
  'SubscriptionTier',
  'MonthlyFee',
  'TenureMonths',
  'TotalViewingHoursLastMonth',
  'CustomerServiceInteractions',
  'PaymentFailures',
  'DevicesUsed',
  'Churned',
];

/** mulberry32: a small seeded generator, so the data is the same on every load. */
function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A count with the given mean (Poisson, by Knuth's method). */
function poisson(rand: () => number, mean: number): number {
  const limit = Math.exp(-mean);
  let k = 0;
  let p = rand();
  while (p > limit) {
    k++;
    p *= rand();
  }
  return k;
}

export function streamingCsv(users = 500, seed = 42): string {
  const rand = random(seed);
  const rows = [COLUMNS.join(',')];
  for (let i = 1; i <= users; i++) {
    const r = rand();
    const tier = r < TIERS[0].share ? TIERS[0] : r < TIERS[0].share + TIERS[1].share ? TIERS[1] : TIERS[2];
    const tenure = 1 + Math.floor(rand() ** 1.6 * 60);
    const hours = Math.round((rand() * 50 + (tier.name === 'Premium' ? 15 : 0)) * 10) / 10;
    const service = poisson(rand, 1.6);
    const failures = poisson(rand, 0.35);
    const devices = 1 + Math.floor(rand() * (tier.name === 'Basic' ? 2 : 4));
    // Log-odds of churning: service calls weigh most.
    const odds =
      -0.8 + 0.85 * service + 0.6 * failures - 0.045 * hours - 0.03 * tenure + (tier.name === 'Basic' ? 0.3 : 0);
    const churned = rand() < 1 / (1 + Math.exp(-odds));
    rows.push(
      [
        `USER_${String(i).padStart(5, '0')}`,
        tier.name,
        tier.fee.toFixed(2),
        tenure,
        hours.toFixed(1),
        service,
        failures,
        devices,
        churned ? 'Yes' : 'No',
      ].join(','),
    );
  }
  return rows.join('\n') + '\n';
}

export function streamingCsvFile(): File {
  return new File([streamingCsv()], STREAMING_CSV_NAME, { type: 'text/csv' });
}
