/* global Buffer */
import fs from 'fs';
import path from 'path';

jest.mock('expo-auth-session', () => ({}));
jest.mock('expo-web-browser', () => ({ maybeCompleteAuthSession: jest.fn() }));
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(),
  deleteItemAsync: jest.fn(),
}));
jest.mock('../components/RealSmsReader', () => ({ scanBankSms: jest.fn() }));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

const sample = (name) => fs.readFileSync(path.join(__dirname, '../__fixtures__/emails', name), 'utf8');
const ist = (d, h, mi = 0) => Date.UTC(2026, 11, d, h, mi) - 330 * 60000;
const NOW = ist(17, 20);

const memory = () => {
  const m = new Map();
  return {
    m,
    getItem: async (k) => (m.has(k) ? m.get(k) : null),
    setItem: async (k, v) => void m.set(k, String(v)),
    removeItem: async (k) => void m.delete(k),
  };
};
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
const message = (id, file, internalDate, from) => ({
  id,
  internalDate: String(internalDate),
  payload: {
    mimeType: 'text/plain',
    headers: [
      { name: 'From', value: from },
      { name: 'Subject', value: 'Transaction alert' },
    ],
    body: { data: b64(sample(file)) },
  },
});
const MAILBOX = [
  message('card1', 'axis-card.txt', ist(17, 16, 17), '"Axis Bank Alerts" <alerts@axisbank.com>'),
  message('acct1', 'axis-account-debit.txt', ist(16, 18, 23), 'Axis Bank <alerts@axisbank.com>'),
  message('sbi1', 'sbi-card.txt', ist(16, 21, 5), 'SBI Card <onlinesbicard@sbicard.com>'),
  message('promo', 'sbi-card.txt', ist(16, 9), 'SBI Card <offers@sbicard.com>'),
];
MAILBOX[3].payload.body.data = b64('Exclusive offer! Flexipay EMIs. Apply now.');

const fakeGmail = (box = MAILBOX) => {
  const calls = [];
  const fetchJson = jest.fn(async (p) => {
    calls.push(p);
    if (p.startsWith('messages?')) return { messages: box.map((x) => ({ id: x.id })) };
    return box.find((x) => p.startsWith(`messages/${x.id}?`));
  });
  return { fetchJson, calls };
};

let tracker, missed;
beforeAll(() => {
  process.env.EXPO_PUBLIC_GOOGLE_CLIENT_ID = 'test-client';
  process.env.EXPO_PUBLIC_ENABLE_GMAIL = 'true';
  tracker = require('../utils/GmailTracker');
  missed = require('../utils/MissedSms');
});
afterAll(() => {
  delete process.env.EXPO_PUBLIC_GOOGLE_CLIENT_ID;
  delete process.env.EXPO_PUBLIC_ENABLE_GMAIL;
});

const deps = (storage, stored = [], gmail = fakeGmail()) => ({
  storage,
  all: async () => stored,
  fetchJson: gmail.fetchJson,
  connected: async () => true,
  now: () => NOW,
});

// The ₹50 metro payment already came in by SMS; the SBI one too, but at another merchant name.
const storedSms = [
  {
    id: 's1',
    smsId: 'sms:AX-AXISBK:1:50.00',
    amount: 50,
    type: 'expense',
    fullDate: new Date(ist(16, 18, 22)).toISOString(),
    account: 'Axis Savings',
    bankName: 'Axis Bank',
    last4: '5678',
    merchant: 'CITY METRO RAIL',
    category: 'Transport',
  },
  {
    id: 's2',
    smsId: 'sms:SBICRD:2:1307.96',
    amount: 1307.96,
    type: 'expense',
    fullDate: new Date(ist(16, 11)).toISOString(),
    account: 'SBI Card',
    bankName: 'SBI',
    cardLast4: '2468',
    last4: '2468',
    merchant: 'PAYU*SOMETHING',
    category: 'Bills',
  },
  {
    id: 's3',
    smsId: 'sms:AXIS:3',
    amount: 99,
    type: 'expense',
    fullDate: new Date(ist(2, 10)).toISOString(),
    account: 'Axis Card',
    cardLast4: '4321',
    merchant: 'TEA STALL ENTERPRISES',
    category: 'Food',
  },
];

test('reads from the chosen start date and lists only what is new, nothing is stored', async () => {
  const storage = memory();
  await tracker.setGmailStartDate(new Date(ist(10, 12)), storage);
  const gmail = fakeGmail();
  const r = await tracker.findMissedEmails({}, deps(storage, storedSms, gmail));
  expect(r).toEqual({ status: 'ok', read: 4, found: 2 });
  // query: the bank senders, after the start date (local midnight of the chosen day)
  const q = decodeURIComponent(gmail.calls[0]);
  expect(q).toContain('from:axisbank.com');
  const after = Number(q.match(/after:(\d+)/)[1]) * 1000;
  expect(after).toBe(Date.parse(storage.m.get(tracker.GMAIL_START_KEY)));

  const state = await missed.loadMissed({ storage });
  const byId = Object.fromEntries(state.items.map((x) => [x.gmailMsgId, x]));
  // metro: same payment as the stored SMS (exact time, 1 minute apart) → not offered
  expect(byId.acct1).toBeUndefined();
  // card: new, ticked, category from the earlier SMS for the same (truncated) merchant
  expect(byId.card1).toMatchObject({
    id: 'missed_gmail_card1',
    amount: 10,
    type: 'expense',
    merchant: 'TEA STALL ENT',
    category: 'Food',
    account: 'Axis Bank',
    cardLast4: '4321',
    ticked: true,
    tags: ['gmail'],
    sms: { kind: 'email', sender: 'Axis Bank Alerts' },
  });
  expect(byId.card1.sms.body).toMatch(/^Here's the summary of your Axis Bank Credit Card Transaction/);
  // SBI: same amount and card that day but another merchant name → listed, unticked, with why
  expect(byId.sbi1).toMatchObject({ ticked: false, likelyDuplicateOf: 's2' });
  expect(byId.sbi1.duplicateReason).toMatch(/^Same as ₹1,307\.96 PAYU\*SOMETHING from SMS at/);
  expect(state.gmail).toMatchObject({ at: NOW, read: 4 });
});

test('a second scan does not list the same emails again; ignored ones never come back', async () => {
  const storage = memory();
  await tracker.setGmailStartDate(new Date(ist(10, 12)), storage);
  await tracker.findMissedEmails({}, deps(storage, storedSms));
  await missed.ignoreMissed(['missed_gmail_sbi1'], { storage });
  expect(JSON.parse(storage.m.get('rejected_sources'))).toContain('gmail:sbi1');
  const r = await tracker.findMissedEmails({}, deps(storage, storedSms));
  expect(r.found).toBe(0);
  const ids = (await missed.loadMissed({ storage })).items.map((x) => x.gmailMsgId);
  expect(ids).toEqual(['card1']);
});

test('an email already stored, or whose SMS arrived meanwhile, leaves the list', async () => {
  const storage = memory();
  await tracker.setGmailStartDate(new Date(ist(10, 12)), storage);
  await tracker.findMissedEmails({}, deps(storage, storedSms));
  const later = [
    ...storedSms,
    {
      id: 's9',
      smsId: 'sms:AXIS:9',
      amount: 10,
      type: 'expense',
      fullDate: new Date(ist(17, 16, 17)).toISOString(),
      account: 'Axis Card',
      cardLast4: '4321',
      merchant: 'TEA STALL ENT',
      category: 'Food',
    },
  ];
  await tracker.findMissedEmails({ since: new Date(ist(10, 12)).toISOString() }, deps(storage, later));
  const ids = (await missed.loadMissed({ storage })).items.map((x) => x.gmailMsgId);
  expect(ids).not.toContain('card1');
});

test('an email for a payment still waiting as a missed SMS is listed unticked', async () => {
  const storage = memory();
  await tracker.setGmailStartDate(new Date(ist(10, 12)), storage);
  await storage.setItem(
    missed.MISSED_KEY,
    JSON.stringify({
      items: [{ ...storedSms[0], id: 'missed_sms1', ticked: true }],
      unreadable: [],
      dropped: [],
    })
  );
  await tracker.findMissedEmails({}, deps(storage, []));
  const items = (await missed.loadMissed({ storage })).items;
  expect(items.find((x) => x.id === 'missed_sms1').ticked).toBe(true);
  expect(items.find((x) => x.gmailMsgId === 'acct1')).toMatchObject({
    ticked: false,
    likelyDuplicateOf: 'missed_sms1',
  });
});

test('not connected: says whether it was set up (Reconnect) or never connected', async () => {
  const storage = memory();
  const d = { ...deps(storage), connected: async () => false };
  expect(await tracker.findMissedEmails({}, d)).toEqual({ status: 'not_connected', wasConnected: false });
  await tracker.setGmailStartDate(new Date(ist(10, 12)), storage);
  expect(await tracker.findMissedEmails({}, d)).toEqual({ status: 'not_connected', wasConnected: true });
});

test('scanFrom: start date, last scan minus 2 days, "since", and the 180-day cap', () => {
  const DAY = 86400000;
  const now = NOW;
  expect(tracker.scanFrom({ start: null, last: null, now })).toBe(now - 7 * DAY);
  expect(tracker.scanFrom({ start: now - 20 * DAY, last: now - DAY, now })).toBe(now - 3 * DAY);
  expect(tracker.scanFrom({ start: now - 20 * DAY, last: now - 30 * DAY, now })).toBe(now - 20 * DAY);
  expect(tracker.scanFrom({ start: now - 20 * DAY, since: new Date(now - 40 * DAY), now })).toBe(
    now - 20 * DAY
  );
  expect(tracker.scanFrom({ start: now - 400 * DAY, now })).toBe(now - 180 * DAY);
});

test('changing the start date re-reads from it', async () => {
  const storage = memory();
  await storage.setItem('gmail_last_sync_time', String(NOW));
  await tracker.setGmailStartDate(new Date(ist(1, 12)), storage);
  expect(storage.m.has('gmail_last_sync_time')).toBe(false);
});

test('senderName', () => {
  expect(tracker.senderName('"Axis Bank Alerts" <alerts@axisbank.com>')).toBe('Axis Bank Alerts');
  expect(tracker.senderName('<alerts@axisbank.com>')).toBe('alerts@axisbank.com');
});

test('maybeCheckEmails waits until set up and then runs at most every 3 hours', async () => {
  const storage = memory();
  expect(await tracker.maybeCheckEmails(NOW, storage)).toEqual({ skipped: 'not_set_up' });
  await tracker.setGmailStartDate(new Date(ist(10, 12)), storage);
  await storage.setItem('gmail_last_sync_time', String(NOW - 3600000));
  expect(await tracker.maybeCheckEmails(NOW, storage)).toEqual({ skipped: 'not_due' });
});
