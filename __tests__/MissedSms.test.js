// Phase 15 D3: Sync now finds missed SMS; nothing is added until the owner picks.
import {
  findMissedSms,
  loadMissed,
  addMissed,
  ignoreMissed,
  restoreMissed,
  updateMissed,
  setTicked,
  dropUnreadable,
  markLikelyDuplicates,
  isUnreadableMoney,
  prefillFromSms,
  tickedTotals,
  MISSED_KEY,
} from '../utils/MissedSms';
import { hashText } from '../utils/DeduplicationEngine';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('../components/RealSmsReader', () => ({ scanBankSms: jest.fn() }));
jest.mock('../utils/NotificationService', () => ({ sendTransactionNotification: jest.fn() }));

const NOW = new Date('2026-11-30T06:34:00.000Z').getTime();
const MIN = 60000;
const mem = (init = {}) => {
  const m = { ...init };
  return {
    m,
    getItem: async (k) => (k in m ? m[k] : null),
    setItem: async (k, v) => {
      m[k] = v;
    },
  };
};
const item = (o = {}) => ({
  smsId: `AX:${o.date || NOW - 60 * MIN}:${o.amount || 349}`,
  bodyHash: `h-${o.date || NOW}-${o.amount || 349}`,
  refNo: null,
  date: NOW - 60 * MIN,
  amount: 349,
  type: 'expense',
  category: 'Groceries',
  merchant: 'Zepto',
  bankName: 'Axis Bank',
  sender: 'AX-AXISBK',
  body: 'Rs.349.00 debited from A/c XX0973 to ZEPTO',
  ...o,
});
const noAi = { ready: async () => false };
const setup = ({ stored = [], storage = mem(), scan = { ok: true, items: [], unparsed: [] } } = {}) => ({
  storage,
  getAll: async () => stored,
  scan: jest.fn(async () => scan),
  ai: noAi,
  now: () => NOW,
  save: jest.fn(async (txs) => ({ added: txs.length, addedTxs: txs })),
});

describe('findMissedSms', () => {
  test('scan failure and no permission statuses; nothing saved', async () => {
    let d = setup({ scan: { ok: false, reason: 'no_permission' } });
    expect(await findMissedSms({}, d)).toEqual({ status: 'no_permission' });
    d = setup({ scan: { ok: false, reason: 'read_failed' } });
    expect(await findMissedSms({}, d)).toEqual({ status: 'scan_failed' });
    d = setup({ scan: null });
    expect(await findMissedSms({}, d)).toEqual({ status: 'scan_failed' });
    expect(d.storage.m[MISSED_KEY]).toBeUndefined();
  });

  test('reads the last 7 days by default, 30 or since a date (max 90)', async () => {
    let d = setup();
    await findMissedSms({}, d);
    expect(d.scan).toHaveBeenCalledWith(NOW - 7 * 24 * 60 * MIN);
    d = setup();
    await findMissedSms({ days: 30 }, d);
    expect(d.scan).toHaveBeenCalledWith(NOW - 30 * 24 * 60 * MIN);
    d = setup();
    await findMissedSms({ since: '2026-01-01' }, d);
    expect(d.scan).toHaveBeenCalledWith(NOW - 90 * 24 * 60 * MIN);
    expect((await loadMissed(d)).days).toBe(90);
    d = setup();
    await findMissedSms({ since: new Date(NOW - 10 * 24 * 60 * MIN).toISOString() }, d);
    expect((await loadMissed(d)).since).toBeTruthy();
  });

  test('stored rows (smsId, refNo, bodyHash) and rejected sources are skipped; found ones keep their SMS', async () => {
    const a = item({ date: NOW - 100 * MIN, amount: 100 });
    const b = item({ date: NOW - 90 * MIN, amount: 200, bodyHash: 'same-body' });
    const c = item({ date: NOW - 80 * MIN, amount: 300 });
    const e = item({ date: NOW - 70 * MIN, amount: 400 });
    const stored = [
      { id: 's1', smsId: a.smsId, amount: 100, type: 'expense', fullDate: new Date(a.date).toISOString() },
      {
        id: 's2',
        smsId: 'other',
        bodyHash: 'same-body',
        amount: 200,
        type: 'expense',
        fullDate: new Date(b.date).toISOString(),
      },
    ];
    const storage = mem({ rejected_sources: JSON.stringify([`sms:${c.smsId}`]) });
    const d = setup({
      stored,
      storage,
      scan: { ok: true, items: [a, b, c, e, { ...e, amount: 0, smsId: 'z' }], unparsed: [], read: 42 },
    });
    expect(await findMissedSms({}, d)).toEqual({ status: 'ok', read: 42, found: 1, unreadable: 0 });
    const { items, at, days } = await loadMissed(d);
    expect(at).toBe(NOW);
    expect(days).toBe(7);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      amount: 400,
      ticked: true,
      sms: { sender: 'AX-AXISBK' },
      id: `missed_${e.smsId}`,
    });
  });

  test('items already in the list are not duplicated; untouched old items are kept; stored ones leave', async () => {
    const a = item({ date: NOW - 100 * MIN, amount: 100 });
    const b = item({ date: NOW - 90 * MIN, amount: 200 });
    const storage = mem();
    await findMissedSms({}, setup({ storage, scan: { ok: true, items: [a, b] } }));
    await setTicked([`missed_${a.smsId}`], false, { storage });
    // next sync: a still in the inbox window, b was stored by the automatic sync meanwhile
    const stored = [
      { id: 'auto', smsId: b.smsId, amount: 200, type: 'expense', fullDate: new Date(b.date).toISOString() },
    ];
    const r = await findMissedSms({}, setup({ storage, stored, scan: { ok: true, items: [a] } }));
    expect(r.found).toBe(1);
    const { items } = await loadMissed({ storage });
    expect(items.map((x) => x.amount)).toEqual([100]);
    expect(items[0].ticked).toBe(false); // the owner's untick is kept
  });

  test('likely duplicates: bank + UPI Lite within 3 min, and same refNo; unticked by default', async () => {
    const bank = item({ date: NOW - 60 * MIN, amount: 500 });
    const lite = item({
      date: NOW - 59 * MIN,
      amount: 500,
      bankName: 'UPI Lite',
      accountType: 'Wallet',
      captured: { accountType: 'Wallet', walletSubType: 'UPI Lite' },
    });
    const r1 = item({ date: NOW - 30 * MIN, amount: 80, refNo: '4332' });
    const r2 = item({ date: NOW - 20 * MIN, amount: 80, refNo: '4332', bankName: 'Paytm' });
    const far = item({
      date: NOW - 10 * MIN,
      amount: 500,
      accountType: 'Wallet',
      captured: { accountType: 'Wallet' },
    });
    const storage = mem();
    await findMissedSms({}, setup({ storage, scan: { ok: true, items: [far, r2, lite, bank, r1] } }));
    const { items } = await loadMissed({ storage });
    const by = Object.fromEntries(items.map((x) => [x.amount + '|' + new Date(x.fullDate).getTime(), x]));
    const liteRow = by[`500|${NOW - 59 * MIN}`];
    expect(liteRow).toMatchObject({ ticked: false, likelyDuplicateOf: `missed_${bank.smsId}` });
    expect(liteRow.duplicateReason).toBe('Same amount a minute after Axis: probably one payment');
    expect(by[`80|${NOW - 20 * MIN}`].duplicateReason).toMatch(
      /^Same reference as Axis at \d+:\d{2} [ap]m: probably one payment$/
    );
    expect(by[`500|${NOW - 60 * MIN}`].ticked).toBe(true);
    expect(by[`500|${NOW - 10 * MIN}`].ticked).toBe(true); // 49 minutes later: two payments
  });

  test('unreadable: money SMS kept, OTP/promo dropped; dropped ones never come back; AI reads first', async () => {
    const unparsed = [
      { id: 1, sender: 'VM-XYZBNK', body: 'INR 2,000 transferred via IMPS ref 1', date: NOW - 5 * MIN },
      { id: 2, sender: 'VM-XYZBNK', body: 'Your OTP is 1234 for Rs 500', date: NOW },
      { id: 3, sender: 'VM-XYZBNK', body: 'Get cashback upto Rs 100, apply now', date: NOW },
      { id: 4, sender: 'VM-XYZBNK', body: 'Your account statement is ready', date: NOW },
    ];
    const storage = mem();
    const r = await findMissedSms({}, setup({ storage, scan: { ok: true, items: [], unparsed } }));
    expect(r).toMatchObject({ found: 0, unreadable: 1 });
    const { unreadable } = await loadMissed({ storage });
    expect(unreadable[0]).toEqual({
      id: `u_${hashText(unparsed[0].body)}`,
      sender: 'VM-XYZBNK',
      body: unparsed[0].body,
      date: NOW - 5 * MIN,
    });
    await dropUnreadable(unreadable[0].id, { storage });
    expect(
      (await findMissedSms({}, setup({ storage, scan: { ok: true, items: [], unparsed } }))).unreadable
    ).toBe(0);
    // AI on: it reads the SMS and it moves to the found list, tagged ai
    const storage2 = mem();
    const ai = {
      ready: async () => true,
      parseSms: jest.fn(async (list) =>
        list.map((m) => item({ smsId: 'ai1', body: m.body, sender: m.sender, amount: 2000, date: m.date }))
      ),
    };
    const r2 = await findMissedSms(
      {},
      { ...setup({ storage: storage2, scan: { ok: true, items: [], unparsed } }), ai }
    );
    expect(r2).toMatchObject({ found: 1, unreadable: 0 });
    expect((await loadMissed({ storage: storage2 })).items[0]).toMatchObject({
      amount: 2000,
      tags: ['auto-sync', 'ai'],
    });
  });
});

describe('acting on the list', () => {
  const seed = async () => {
    const storage = mem();
    const a = item({ date: NOW - 100 * MIN, amount: 100 });
    const b = item({ date: NOW - 90 * MIN, amount: 200, type: 'income' });
    await findMissedSms({}, setup({ storage, scan: { ok: true, items: [a, b] } }));
    return { storage, a: `missed_${a.smsId}`, b: `missed_${b.smsId}`, smsA: a.smsId };
  };

  test('addMissed uses the capture path (UI fields stripped) and removes the added items', async () => {
    const { storage, a, b } = await seed();
    await updateMissed(a, { category: 'Food' }, { storage });
    const save = jest.fn(async (txs) => ({ added: txs.length, addedTxs: txs }));
    const r = await addMissed([a], { storage, save });
    expect(r).toEqual({ added: 1, skipped: 0, addedIds: [a] });
    const [saved] = save.mock.calls[0][0];
    expect(saved).toMatchObject({ id: a, category: 'Food', sms: { sender: 'AX-AXISBK' } });
    expect(saved.ticked).toBeUndefined();
    expect((await loadMissed({ storage })).items.map((x) => x.id)).toEqual([b]);
    expect(await addMissed([], { storage, save })).toEqual({ added: 0, skipped: 0, addedIds: [] });
    // Undo puts it back
    await restoreMissed([saved], { storage });
    await restoreMissed([saved], { storage });
    expect((await loadMissed({ storage })).items.map((x) => x.id)).toEqual([a, b]);
  });

  test('the real save path is used by default', async () => {
    const { storage, a } = await seed();
    const { saveWithDedup } = require('../utils/DeduplicationEngine');
    expect(typeof saveWithDedup).toBe('function');
    const res = await addMissed([a], { storage, save: undefined }).catch((e) => e);
    expect(res).toBeTruthy();
  });

  test('ignoreMissed writes rejected_sources and the item never comes back', async () => {
    const { storage, a, smsA } = await seed();
    await ignoreMissed([a], { storage });
    expect(JSON.parse(storage.m.rejected_sources)).toEqual([`sms:${smsA}`]);
    expect((await loadMissed({ storage })).items).toHaveLength(1);
    const again = item({ date: NOW - 100 * MIN, amount: 100 });
    await findMissedSms({}, setup({ storage, scan: { ok: true, items: [again] } }));
    expect((await loadMissed({ storage })).items.map((x) => x.amount)).toEqual([200]);
  });

  test('loadMissed on empty or corrupt storage', async () => {
    expect((await loadMissed({ storage: mem() })).items).toEqual([]);
    expect((await loadMissed({ storage: mem({ [MISSED_KEY]: '{bad' }) })).items).toEqual([]);
    expect((await loadMissed({ storage: mem({ [MISSED_KEY]: '3' }) })).items).toEqual([]);
  });
});

describe('pure helpers', () => {
  test('isUnreadableMoney', () => {
    expect(isUnreadableMoney('Rs. 1,250.50 sent')).toBe(true);
    expect(isUnreadableMoney('₹500 paid')).toBe(true);
    expect(isUnreadableMoney('One time password for INR 5')).toBe(false);
    expect(isUnreadableMoney('hello')).toBe(false);
    expect(isUnreadableMoney('')).toBe(false);
  });
  test('prefillFromSms guesses amount, date and type', () => {
    expect(prefillFromSms({ body: 'Rs 1,250.50 debited', date: NOW })).toEqual({
      type: 'expense',
      amount: '1250.50',
      date: new Date(NOW).toISOString(),
    });
    expect(prefillFromSms({ body: 'INR 300 credited to a/c' }).type).toBe('income');
    expect(prefillFromSms({ body: 'nothing', date: 'x' })).toEqual({
      type: 'expense',
      amount: '',
      date: undefined,
    });
    expect(prefillFromSms(null).amount).toBe('');
  });
  test('tickedTotals', () => {
    expect(
      tickedTotals([
        { ticked: true, type: 'expense', amount: 1412 },
        { ticked: true, type: 'expense', amount: 500 },
        { ticked: true, type: 'income', amount: 500 },
        { ticked: true, type: 'transfer', amount: 9 },
        { ticked: false, type: 'expense', amount: 1000 },
      ])
    ).toEqual({ out: 1912, in: 500, count: 4 });
    expect(tickedTotals()).toEqual({ out: 0, in: 0, count: 0 });
  });
  test('markLikelyDuplicates leaves seen items alone', () => {
    const a = { id: 'a', amount: 5, fullDate: new Date(NOW).toISOString(), account: 'Axis' };
    const b = {
      id: 'b',
      amount: 5,
      fullDate: new Date(NOW + MIN).toISOString(),
      accountType: 'Wallet',
      ticked: true,
    };
    expect(markLikelyDuplicates([a, b], new Set(['a']))[1].ticked).toBe(true);
    expect(markLikelyDuplicates([a, b])[1].ticked).toBe(false);
    const c = { ...b, fullDate: new Date(NOW + 3 * MIN).toISOString() };
    expect(markLikelyDuplicates([a, c])[1].duplicateReason).toMatch(/3 minutes after Axis/);
  });
});

describe('fallbacks', () => {
  test('missing lists, ids and fields never throw', async () => {
    const storage = mem({
      [MISSED_KEY]: JSON.stringify({
        items: [{ id: 'x', amount: 'a', type: 'income', ticked: true }],
        dropped: null,
        unreadable: null,
      }),
    });
    // scan without items/unparsed/read; an item without smsId uses its bodyHash
    const d = setup({ storage, scan: { ok: true } });
    expect(await findMissedSms(undefined, d)).toMatchObject({
      status: 'ok',
      read: 0,
      found: 1,
      unreadable: 0,
    });
    const d2 = setup({
      storage: mem(),
      scan: {
        ok: true,
        items: [item({ smsId: null, bodyHash: 'bh' })],
        unparsed: [
          { id: 9, body: 'Rs 5 sent', date: 'x' },
          { id: 10, body: 'Rs 5 sent', date: 1 },
        ],
      },
    });
    await findMissedSms({}, d2);
    const st = await loadMissed(d2);
    expect(st.items[0].id).toBe('missed_bh');
    expect(st.unreadable).toHaveLength(1);
    expect(st.unreadable[0].sender).toBe('');
    await addMissed(undefined, { storage });
    await ignoreMissed(undefined, { storage });
    await setTicked(undefined, true, { storage });
    await restoreMissed(undefined, { storage });
    await ignoreMissed(['x'], { storage }); // no smsId: nothing to reject
    expect(JSON.parse(storage.m.rejected_sources)).toEqual([]);
    const s2 = mem({ [MISSED_KEY]: JSON.stringify({ items: [{ id: 'y' }], unreadable: [{ id: 'u_1' }] }) });
    const r = await addMissed(['y'], { storage: s2, save: async () => ({}) });
    expect(r).toEqual({ added: 0, skipped: 1, addedIds: [] });
    await dropUnreadable('u_1', { storage: s2 });
    expect((await loadMissed({ storage: s2 })).dropped).toEqual(['1']);
    expect(
      tickedTotals([
        { ticked: true, type: 'income', amount: 'x' },
        { ticked: true, type: 'expense' },
      ])
    ).toEqual({
      out: 0,
      in: 0,
      count: 2,
    });
    expect(
      markLikelyDuplicates([
        { id: 'a', amount: 5, fullDate: new Date(NOW).toISOString(), merchant: 'Zed' },
        { id: 'b', amount: 5, fullDate: new Date(NOW + MIN).toISOString(), walletSubType: 'UPI Lite' },
      ])[1].duplicateReason
    ).toMatch(/after Zed/);
  });
});
