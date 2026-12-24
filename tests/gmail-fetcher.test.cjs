const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { google } = require('googleapis');
const { loadConfig } = require('../src/config');
const { fetchBankAttachments } = require('../src/gmail/fetcher');

const bank = loadConfig().banks.find(bank => bank.bank_id === 'esun');
const august = '玉山銀行簽帳金融卡電子對帳單 (11508)';
const july = '玉山銀行簽帳金融卡電子對帳單 (11507)';

function mockFetch(t, subjects, config = bank) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gmail-fetch-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const queries = [];
  const fullMessages = [];
  const messages = {
    async list({ q, pageToken }) {
      queries.push(q);
      const id = pageToken || 'first';
      return { data: { messages: [{ id }], nextPageToken: id === 'first' ? 'second' : undefined } };
    },
    async get({ id, format, metadataHeaders }) {
      if (format === 'metadata') {
        assert.deepEqual(metadataHeaders, ['Subject']);
        return { data: { payload: { headers: [{ name: 'Subject', value: subjects[id] }] } } };
      }
      assert.equal(format, 'full');
      fullMessages.push(id);
      return { data: { payload: { parts: [{ filename: 'bill.pdf', body: { attachmentId: 'pdf' } }] } } };
    },
    attachments: {
      async get() {
        return { data: { data: Buffer.from('test PDF').toString('base64url') } };
      },
    },
  };
  t.mock.method(google, 'gmail', () => ({ users: { messages } }));
  const result = fetchBankAttachments({}, config, { year: 2026, month: 8 }, undefined, dir);
  return { result, queries, fullMessages };
}

test('downloads only the second-page statement for the requested month', async t => {
  const { result, queries, fullMessages } = mockFetch(t, { first: july, second: august });
  const [bill] = await result;
  assert.equal(bill.context.emailSubject, august);
  assert.equal(fs.readFileSync(bill.filePath, 'utf8'), 'test PDF');
  assert.deepEqual(fullMessages, ['second']);
  assert.equal(queries.length, 2);
  assert.equal(queries[0], queries[1]);
  assert.match(queries[0], /subject:"玉山銀行簽帳金融卡電子對帳單"/);
});

test('rejects duplicate statements across pages before downloading', async t => {
  const { result, fullMessages } = mockFetch(t, { first: august, second: august });
  await assert.rejects(result, /Expected exactly 1/);
  assert.deepEqual(fullMessages, []);
});

test('supports older configurations without a title keyword', async t => {
  const { result, queries, fullMessages } = mockFetch(t, { first: august, second: july }, {
    ...bank, title_keyword: undefined,
  });
  assert.equal((await result).length, 1);
  assert.doesNotMatch(queries[0], /subject:/);
  assert.deepEqual(fullMessages, ['first']);
});
