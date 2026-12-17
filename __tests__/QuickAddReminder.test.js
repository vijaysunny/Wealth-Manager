/**
 * Reminder notification buttons: Quick add saves "120 tea" without opening the app (category from
 * the payee's history, account from the last word or the last used), an unreadable reply posts
 * "Couldn't read", Snooze 1 h re-posts in an hour, Done for today silences today, a tap opens
 * Add transaction or Balance check.
 */
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  AndroidNotificationPriority: { HIGH: 'high' },
  SchedulableTriggerInputTypes: { DATE: 'date' },
  AndroidImportance: { LOW: 2 },
  setNotificationCategoryAsync: jest.fn(async () => null),
  setNotificationChannelAsync: jest.fn(async () => null),
  scheduleNotificationAsync: jest.fn(async () => 'n'),
  cancelScheduledNotificationAsync: jest.fn(async () => null),
  getAllScheduledNotificationsAsync: jest.fn(async () => []),
  dismissNotificationAsync: jest.fn(async () => null),
}));

const Notifications = require('expo-notifications');
const Storage = require('../data/Storage').default;
const { addMany, getAll } = require('../data/TransactionRepo');
const { handleResponse } = require('../utils/NotificationActions');
const { quickAdd, QUICK_ADD_TAG } = require('../utils/QuickAdd');
const R = require('../utils/LogReminders');

const ACCOUNTS = [
  { id: 'axis', name: 'Axis Bank', type: 'Bank Account', balance: 1000 },
  { id: 'cash', name: 'Cash', type: 'Cash', balance: 300 },
];
let seq = 0;
const response = (actionIdentifier, data, extra = {}) => ({
  actionIdentifier,
  notification: {
    request: {
      identifier: `req${++seq}`,
      content: { title: 'Lunch or tea?', body: 'b', data, categoryIdentifier: R.LOG_CATEGORY },
    },
  },
  ...extra,
});
const log = { reminderId: 'lunch', screen: 'AddTransaction', kind: 'log_reminder' };

beforeEach(async () => {
  await Storage.clear();
  await Storage.setItem('user_wealth_accounts', JSON.stringify(ACCOUNTS));
  jest.clearAllMocks();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

test('quickAdd: category from history, last used account, tagged, balance moves', async () => {
  await addMany(
    [
      {
        id: 'old',
        type: 'expense',
        amount: 20,
        merchant: 'Tea Stall',
        category: 'Food',
        account: 'Axis Bank',
        accountId: 'axis',
        fullDate: new Date(2026, 11, 1).toISOString(),
      },
    ],
    { balanceMode: 'none' }
  );
  await Storage.setItem('last_manual_account', 'axis');
  const r = await quickAdd('120 tea stall');
  expect(r.status).toBe('saved');
  expect(r.tx).toMatchObject({
    type: 'expense',
    amount: 120,
    merchant: 'Tea stall',
    category: 'Food',
    accountId: 'axis',
    tags: [QUICK_ADD_TAG],
    source: 'manual',
  });
  expect((await getAll()).map((t) => t.id)).toContain(r.tx.id);
  const axis = JSON.parse(await Storage.getItem('user_wealth_accounts')).find((a) => a.id === 'axis');
  expect(axis.balance).toBe(880);
  expect(await Storage.getItem(R.LAST_LOGGED_KEY)).toBeTruthy();
});

test('quickAdd: "cash" picks the cash account; no amount → unreadable; no accounts → no_account', async () => {
  expect((await quickAdd('45 auto cash')).tx).toMatchObject({ accountId: 'cash', merchant: 'Auto' });
  expect(await quickAdd('just tea')).toEqual({ status: 'unreadable', text: 'just tea' });
  await Storage.setItem('user_wealth_accounts', '[]');
  expect((await quickAdd('10 tea')).status).toBe('no_account');
});

test('Quick add reply from the notification saves and posts "Saved"', async () => {
  const res = await handleResponse(response(R.QUICK_ADD, log, { userText: '60 coffee' }));
  expect(res.status).toBe('saved');
  expect((await getAll()).find((t) => t.amount === 60)).toBeTruthy();
  expect(Notifications.dismissNotificationAsync).toHaveBeenCalled();
  const posted = Notifications.scheduleNotificationAsync.mock.calls.map((c) => c[0].content.title);
  expect(posted).toContain('Saved ₹60 at Coffee');
});

test('an unreadable reply posts "Couldn\'t read" whose tap opens Add transaction with the note', async () => {
  const res = await handleResponse(response(R.QUICK_ADD, log, { userText: 'samosa' }));
  expect(res.status).toBe('unreadable');
  const failed = Notifications.scheduleNotificationAsync.mock.calls.at(-1)[0].content;
  expect(failed.title).toBe('Couldn\'t read "samosa"');
  const navigate = jest.fn();
  await handleResponse(
    {
      actionIdentifier: 'expo.modules.notifications.actions.DEFAULT',
      notification: { request: { identifier: 'f1', content: failed } },
    },
    { navigate }
  );
  expect(navigate).toHaveBeenCalledWith('AddTransaction', { prefill: { note: 'samosa' } });
});

test('Snooze 1 h, Done for today, and taps', async () => {
  expect((await handleResponse(response(R.SNOOZE, log))).status).toBe('snoozed');
  const snoozed = Notifications.scheduleNotificationAsync.mock.calls.at(-1)[0];
  expect(snoozed.content).toMatchObject({ title: 'Lunch or tea?', categoryIdentifier: R.LOG_CATEGORY });
  expect(snoozed.trigger.type).toBe('date');

  expect((await handleResponse(response(R.DONE_TODAY, log))).status).toBe('done');
  expect(await Storage.getItem(R.DONE_DAY_KEY)).toBe(R.dayKey(new Date()));

  const navigate = jest.fn();
  await handleResponse(response('expo.modules.notifications.actions.DEFAULT', log), { navigate });
  expect(navigate).toHaveBeenCalledWith('AddTransaction', undefined);
  await handleResponse(
    response('expo.modules.notifications.actions.DEFAULT', { reminderId: 'balance', screen: 'BalanceCheck' }),
    { navigate }
  );
  expect(navigate).toHaveBeenLastCalledWith('BalanceCheck');
});
