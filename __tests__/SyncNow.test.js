/* eslint-disable import/first -- jest.mock must come before the imports it replaces */
jest.mock('../utils/MissedSms', () => ({ findMissedSms: jest.fn(), loadMissed: jest.fn() }));
jest.mock('../utils/GmailTracker', () => ({ syncGmailTransactions: jest.fn() }));
jest.mock('../utils/GoogleAuth', () => ({
  needsReconnect: (e) => ['token_expired', 'not_authenticated'].includes(e?.message || e),
}));
import { syncNow } from '../utils/SyncNow';

const NOW = Date.parse('2026-12-17T12:00:00Z');
const run = (smsResult, mailResult, opts = {}) => {
  const sms = jest.fn(async () => smsResult);
  const mail = jest.fn(async () => mailResult);
  const load = async () => ({ items: [{}, {}, {}], unreadable: [{}] });
  return { sms, mail, result: syncNow(opts, { sms, mail, load, now: () => NOW }) };
};

test('SMS then email; totals come from the Missed list', async () => {
  const { sms, mail, result } = run({ status: 'ok' }, { status: 'ok', read: 4, found: 2 });
  expect(await result).toEqual({
    status: 'ok',
    found: 3,
    unreadable: 1,
    mail: { status: 'ok', read: 4, found: 2, reconnect: false },
  });
  expect(sms).toHaveBeenCalledWith({});
  expect(mail).toHaveBeenCalledWith({});
});

test('"Last 30 days" and "Since a date" reach the email scan too', async () => {
  const a = run({ status: 'ok' }, { status: 'ok' }, { days: 30 });
  await a.result;
  expect(a.mail).toHaveBeenCalledWith({ since: new Date(NOW - 30 * 86400000).toISOString() });
  const b = run({ status: 'ok' }, { status: 'ok' }, { since: '2026-12-01T00:00:00.000Z' });
  await b.result;
  expect(b.mail).toHaveBeenCalledWith({ since: '2026-12-01T00:00:00.000Z' });
});

test('SMS permission off still checks email; a lost Gmail sign-in asks to reconnect', async () => {
  const off = await run({ status: 'no_permission' }, { status: 'ok' }).result;
  expect(off.status).toBe('no_permission');
  expect(
    (await run({ status: 'ok' }, { status: 'error', error: 'token_expired' }).result).mail.reconnect
  ).toBe(true);
  expect(
    (await run({ status: 'ok' }, { status: 'not_connected', wasConnected: true }).result).mail.reconnect
  ).toBe(true);
  expect(
    (await run({ status: 'ok' }, { status: 'not_connected', wasConnected: false }).result).mail.reconnect
  ).toBe(false);
});

test('a crash in either scan does not stop the other', async () => {
  const sms = jest.fn(async () => {
    throw new Error('boom');
  });
  const mail = jest.fn(async () => {
    throw new Error('offline');
  });
  const r = await syncNow(
    {},
    { sms, mail, load: async () => ({ items: [], unreadable: [] }), now: () => NOW }
  );
  expect(r).toMatchObject({ status: 'scan_failed', mail: { status: 'error', error: 'offline' } });
});
