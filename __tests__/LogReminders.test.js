/**
 * Log reminders: the owner's list, the 7-day plan (quiet when logged, done for today), quick add
 * parsing, and the notification buttons (Quick add, Snooze 1 h, Done for today).
 */
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
let mockScheduled = [];
let mockNextId = 0;
jest.mock('expo-notifications', () => ({
  SchedulableTriggerInputTypes: { DATE: 'date' },
  AndroidImportance: { LOW: 2 },
  setNotificationCategoryAsync: jest.fn(async () => null),
  setNotificationChannelAsync: jest.fn(async () => null),
  scheduleNotificationAsync: jest.fn(async (req) => {
    const identifier = `n${++mockNextId}`;
    mockScheduled.push({ identifier, ...req });
    return identifier;
  }),
  cancelScheduledNotificationAsync: jest.fn(async (id) => {
    mockScheduled = mockScheduled.filter((s) => s.identifier !== id);
  }),
  getAllScheduledNotificationsAsync: jest.fn(async () =>
    mockScheduled.map((s) => ({ identifier: s.identifier, content: s.content }))
  ),
  dismissNotificationAsync: jest.fn(async () => null),
}));

const Notifications = require('expo-notifications');
const Storage = require('../data/Storage').default;
const R = require('../utils/LogReminders');

// Wed 17 Dec 2026, 09:00 local
const NOW = new Date(2026, 11, 17, 9, 0, 0);

beforeEach(async () => {
  await Storage.clear();
  mockScheduled = [];
  mockNextId = 0;
  jest.clearAllMocks();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('labels', () => {
  test('timeLabel and daysLabel', () => {
    expect(R.timeLabel({ hour: 13, minute: 30 })).toBe('1:30 pm');
    expect(R.timeLabel({ hour: 0, minute: 5 })).toBe('12:05 am');
    expect(R.timeLabel({ hour: 12, minute: 0 })).toBe('12:00 pm');
    expect(R.daysLabel(R.ALL_DAYS)).toBe('Every day');
    expect(R.daysLabel([1, 2, 3, 4, 5])).toBe('Weekdays');
    expect(R.daysLabel([6, 0])).toBe('Weekends');
    expect(R.daysLabel([1, 3, 5])).toBe('Mon, Wed, Fri');
    expect(R.daysLabel([])).toBe('Never');
    expect(R.remindersSummary(R.DEFAULT_REMINDERS)).toBe('3 on');
    expect(R.remindersSummary([])).toBe('Off');
  });

  test('normalizeReminder clamps and cleans', () => {
    expect(R.normalizeReminder({ id: 'x', hour: 30, minute: -4, days: [1, 1, 9, 3], label: '  ' })).toEqual({
      id: 'x',
      kind: 'log',
      label: 'Log your payments',
      hour: 23,
      minute: 0,
      days: [1, 3],
      on: true,
    });
    expect(R.normalizeReminder({ id: 'b', kind: 'balance', on: false }).label).toBe('Weekly balance check');
  });
});

describe('planReminders', () => {
  const lunch = R.DEFAULT_REMINDERS[0];
  const balance = R.DEFAULT_REMINDERS[2];

  test('next 7 days, only on chosen days, sorted', () => {
    const plan = R.planReminders(R.DEFAULT_REMINDERS, { now: NOW });
    // 7 days × 2 daily (today's both still ahead) + 1 Sunday balance check = 15
    expect(plan).toHaveLength(15);
    expect(plan[0].at).toEqual(new Date(2026, 11, 17, 13, 30));
    expect(plan.filter((p) => p.content.data.screen === 'BalanceCheck').map((p) => p.at.getDay())).toEqual([
      0,
    ]);
    expect(plan.every((p, i) => i === 0 || plan[i - 1].at <= p.at)).toBe(true);
    expect(R.nextOccurrences({ ...lunch, on: false }, NOW)).toEqual([]);
  });

  test('quiet when something was logged within 2 hours before the reminder', () => {
    const plan = R.planReminders([lunch], {
      now: NOW,
      lastLoggedAt: new Date(2026, 11, 17, 12, 0).toISOString(),
    });
    expect(plan[0].at).toEqual(new Date(2026, 11, 18, 13, 30)); // today's 1:30 pm skipped
    const noisy = R.planReminders([lunch], {
      now: NOW,
      quiet: false,
      lastLoggedAt: new Date(2026, 11, 17, 12, 0).toISOString(),
    });
    expect(noisy[0].at).toEqual(new Date(2026, 11, 17, 13, 30));
    // logged 3 hours before: still reminds
    const old = R.planReminders([lunch], {
      now: NOW,
      lastLoggedAt: new Date(2026, 11, 17, 10, 29).toISOString(),
    });
    expect(old[0].at).toEqual(new Date(2026, 11, 17, 13, 30));
  });

  test('done for today skips the rest of today; balance checks always fire', () => {
    const plan = R.planReminders([lunch, balance], {
      now: new Date(2026, 11, 20, 8, 0),
      doneDay: '2026-12-20',
    });
    expect(plan[0].content.data.screen).toBe('BalanceCheck'); // Sunday 20 Dec 10:00
    expect(plan[1].at).toEqual(new Date(2026, 11, 21, 13, 30));
  });

  test('text says what is waiting', () => {
    const [today] = R.planReminders([lunch], { now: NOW, missed: 2, todayCount: 1 });
    expect(today.content.body).toMatch(/1 entry today so far/);
    expect(today.content.body).toMatch(/2 payments waiting in Review/);
    expect(today.content.body).toMatch(/Reply "120 tea"/);
    expect(today.content.categoryIdentifier).toBe(R.LOG_CATEGORY);
    const later = R.planReminders([lunch], { now: NOW, todayCount: 4 })[1];
    expect(later.content.body).not.toMatch(/today so far/);
  });
});

describe('parseQuickAdd / quickAddAccount', () => {
  const accounts = [
    { id: 'a', name: 'Axis Bank', type: 'Bank Account' },
    { id: 'c', name: 'Cash', type: 'Cash' },
    { id: 'l', name: 'Home Loan', type: 'Loan' },
  ];
  test.each([
    ['120 tea', { amount: 120, payee: 'Tea', accountHint: null }],
    ['tea 120', { amount: 120, payee: 'Tea', accountHint: null }],
    ['₹80.50 auto to office', { amount: 80.5, payee: 'Auto to office', accountHint: null }],
    ['rs 45 coffee cash', { amount: 45, payee: 'Coffee', accountHint: 'cash' }],
    ['1,200 groceries axis', { amount: 1200, payee: 'Groceries', accountHint: 'axis' }],
    ['paid 30 for parking', { amount: 30, payee: 'Parking', accountHint: null }],
    ['250', { amount: 250, payee: '', accountHint: null }],
  ])('%s', (text, want) => {
    expect(
      R.parseQuickAdd(
        text,
        accounts.map((a) => a.name)
      )
    ).toEqual(want);
  });
  test('no amount or zero → null', () => {
    expect(R.parseQuickAdd('tea')).toBeNull();
    expect(R.parseQuickAdd('0 tea')).toBeNull();
    expect(R.parseQuickAdd('')).toBeNull();
  });
  test('account: named, else last used, else first spendable', () => {
    expect(R.quickAddAccount(accounts, { hint: 'cash', lastId: 'a' }).id).toBe('c');
    expect(R.quickAddAccount(accounts, { hint: 'axis' }).id).toBe('a');
    expect(R.quickAddAccount(accounts, { lastId: 'c' }).id).toBe('c');
    expect(R.quickAddAccount(accounts, { lastId: 'l' }).id).toBe('a');
    expect(R.quickAddAccount([], {})).toBeNull();
  });
});

describe('planNotifications', () => {
  test('schedules the plan once, replaces it on change, drops the old fixed reminders', async () => {
    mockScheduled.push({ identifier: 'old1', content: { title: 'Daily Spending Summary' } });
    mockScheduled.push({ identifier: 'old2', content: { title: 'Reconcile your wallets' } });
    const plan = await R.planNotifications({ now: NOW, deps: { rows: [], missed: 0 } });
    expect(plan).toHaveLength(15);
    expect(mockScheduled.map((s) => s.identifier)).not.toContain('old1');
    expect(mockScheduled.map((s) => s.identifier)).not.toContain('old2');
    expect(mockScheduled).toHaveLength(15);
    expect(Notifications.setNotificationCategoryAsync).toHaveBeenCalledWith(
      R.LOG_CATEGORY,
      expect.arrayContaining([
        expect.objectContaining({ identifier: R.QUICK_ADD, textInput: expect.any(Object) }),
      ])
    );
    // same facts → nothing rescheduled
    Notifications.scheduleNotificationAsync.mockClear();
    await R.planNotifications({ now: NOW, deps: { rows: [], missed: 0 } });
    expect(Notifications.scheduleNotificationAsync).not.toHaveBeenCalled();
    // something logged at 12:00 → today's 1:30 pm is dropped
    await R.planNotifications({
      now: new Date(2026, 11, 17, 12, 30),
      deps: { rows: [{ fullDate: new Date(2026, 11, 17, 12, 0).toISOString() }], missed: 0 },
    });
    expect(mockScheduled).toHaveLength(14);
  });

  test('saveReminders keeps at most 8 and re-plans; quiet can be turned off', async () => {
    const many = Array.from({ length: 10 }, (_, i) => ({ id: `r${i}`, hour: 8 + i, minute: 0, days: [3] }));
    const saved = await R.saveReminders(many);
    expect(saved).toHaveLength(R.MAX_REMINDERS);
    expect((await R.loadReminders()).map((r) => r.id)).toEqual(saved.map((r) => r.id));
    expect(await R.quietEnabled()).toBe(true);
    await R.setQuiet(false);
    expect(await R.quietEnabled()).toBe(false);
  });

  test('never throws: a failing scheduler returns null', async () => {
    Notifications.scheduleNotificationAsync.mockRejectedValueOnce(new Error('denied'));
    expect(await R.planNotifications({ now: NOW, force: true, deps: { rows: [], missed: 0 } })).toBeNull();
  });

  test('reminderFacts: newest logged time and today count', async () => {
    await Storage.setItem(R.LAST_LOGGED_KEY, new Date(2026, 11, 16, 20, 0).toISOString());
    const facts = await R.reminderFacts(NOW, {
      rows: [
        { fullDate: new Date(2026, 11, 17, 8, 0).toISOString() },
        { fullDate: new Date(2026, 11, 18, 8, 0).toISOString() }, // future: ignored
        { fullDate: 'bad' },
      ],
      missed: 3,
    });
    expect(facts).toEqual({
      lastLoggedAt: new Date(2026, 11, 17, 8, 0).toISOString(),
      todayCount: 1,
      missed: 3,
    });
  });

  test('done for today and snooze', async () => {
    await R.markDoneToday(NOW);
    expect(await Storage.getItem(R.DONE_DAY_KEY)).toBe('2026-12-17');
    await R.snoozeReminder({ title: 'Lunch or tea?', body: 'b', data: { reminderId: 'lunch' } }, NOW);
    const last = Notifications.scheduleNotificationAsync.mock.calls.at(-1)[0];
    expect(last.content.title).toBe('Lunch or tea?');
    expect(last.trigger.date).toEqual(new Date(NOW.getTime() + R.SNOOZE_MS));
    await R.cancelPlanned();
    expect(await Storage.getItem(R.PLANNED_KEY)).toBeNull();
  });
});
