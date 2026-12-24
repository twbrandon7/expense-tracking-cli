const assert = require('node:assert/strict');
const { test } = require('node:test');
const { aggregateTransactions } = require('../src/classification/aggregator');

// Supply synthetic PDF text fragments to the real page renderer and parser.
// No bank statements, passwords or external services are needed.
const pdfModule = require.resolve('pdf-parse');
const pdfParse = require(pdfModule);
let fragments;
require.cache[pdfModule].exports = async (_, { pagerender }) => ({
  text: await pagerender({ getTextContent: async () => ({ items: fragments }) }),
});
const { EsunDebitPdfParser } = require('../src/parsers/esun');
require.cache[pdfModule].exports = pdfParse;

function parseLines(lines) {
  fragments = lines.flatMap((line, index) => line.map(([x, str]) => ({
    str, transform: [1, 0, 0, 1, x, 800 - index * 20],
  })));
  return new EsunDebitPdfParser().parse(__filename, {
    billingPeriod: { year: 2026, month: 8 },
    emailId: 'test', emailSubject: 'test', emailSender: 'test',
  });
}

const consumption = [[118, '本期消費明細']];
const dates = [[29, '08/07'], [79, '08/10']];

test('separates integer KRW amounts from TWD debits by column, including thousands', async () => {
  const rows = await parseLines([
    consumption,
    ...[['21,000', '480'], ['1,200', '27'], ['1,800', '41']].map(([krw, twd]) => [
      ...dates, [118, 'Seoul 08/09'], [437, 'KRW'], [500, krw], [564, twd],
    ]),
  ]);
  assert.deepEqual(rows.map(row => row.amount), [480, 27, 41]);
  assert.deepEqual(rows.map(row => row.note), [
    'Foreign: KRW 21,000, FX Date: 08/09',
    'Foreign: KRW 1,200, FX Date: 08/09',
    'Foreign: KRW 1,800, FX Date: 08/09',
  ]);
});

test('preserves USD decimals, TWD purchases, fees and cashback', async () => {
  const rows = await parseLines([
    [[118, '本期回饋金明細']],
    [...dates, [118, 'DEBIT 基本回饋'], [564, '-17']],
    consumption,
    [...dates, [118, 'Store 08/09'], [437, 'USD'], [509, '6.35'], [564, '205']],
    [...dates, [118, '國外交易服務費'], [573, '3']],
    [...dates, [118, 'Store 08/09'], [437, 'TWD'], [500, '5,200'], [564, '5,200']],
    [...dates, [118, '餐廳'], [564, '120']],
  ]);
  assert.deepEqual(rows.map(row => [row.type, row.amount]), [
    ['income', 17], ['expense', 205], ['expense', 3], ['expense', 5200], ['expense', 120],
  ]);
  assert.match(rows[1].note, /Foreign: USD 6\.35/);
  assert.equal(rows[2].description, '國外交易服務費');
  assert.equal(rows[4].description, '餐廳');
});

test('rejects an ambiguous foreign amount rather than recording a combined debit', async () => {
  await assert.rejects(parseLines([
    consumption,
    [...dates, [118, 'Seoul 08/09'], [437, 'KRW'], [500, '21,000480']],
  ]), /Cannot separate/);
});

test('summary uses the full original amount and pairs the fee exactly once', async () => {
  const base = { transaction_date: '2026-08-07', type: 'expense', currency: 'TWD', source_email_id: 'test' };
  const rows = [
    { ...base, description: 'Seoul', amount: 308, note: 'Card: 1234, Foreign: KRW 13,500.00, FX Date: 08/08' },
    { ...base, description: '國外交易手續費', amount: 5, note: 'Card: 1234' },
    { ...base, description: 'Store', amount: 205, note: 'Foreign: USD 6.35' },
  ];
  const summary = await aggregateTransactions(rows, {
    base_currency: 'TWD', llm_rules: [],
    user_rules: [{ pattern: 'Seoul|Store', is_regex: true, type: '非計畫', sub_type: '旅遊' }],
  });
  assert.equal(summary.length, 1);
  assert.equal(summary[0].amount, 518);
  assert.equal(summary[0].formula, '308 + 5 + 205');
  assert.match(summary[0].comment, /KRW 13,500 \(每 1,000 韓元約 NT\$22\.81\)/);
  assert.match(summary[0].comment, /USD 6\.35 \(匯率: 32\.28\)/);
});
