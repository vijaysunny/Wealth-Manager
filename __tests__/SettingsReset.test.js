/** Settings status lines (SettingsView) and the two reset actions (ResetApp). */
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  AndroidNotificationPriority: { HIGH: 'high' },
  SchedulableTriggerInputTypes: { DATE: 'date' },
  setNotificationCategoryAsync: jest.fn(async () => null),
  scheduleNotificationAsync: jest.fn(async () => 'n'),
  cancelScheduledNotificationAsync: jest.fn(async () => null),
  cancelAllScheduledNotificationsAsync: jest.fn(async () => null),
  getAllScheduledNotificationsAsync: jest.fn(async () => []),
}));

const Storage = require('../data/Storage').default;
const V = require('../utils/SettingsView');
const { PREFERENCE_KEYS, resetSettings, deleteAllData } = require('../utils/ResetApp');
const { DEFAULT_REMINDERS } = require('../utils/LogReminders');

const NOW = new Date(2026, 11, 17, 12, 0);

describe('SettingsView', () => {
  test('remindersLine', () => {
    expect(V.remindersLine(DEFAULT_REMINDERS)).toBe('1:30 pm, 8:30 pm · balance check Sun');
    expect(V.remindersLine([])).toBe('All off');
    expect(V.remindersLine(DEFAULT_REMINDERS.map((r) => ({ ...r, on: r.kind === 'balance' })))).toBe(
      'Balance check Sun'
    );
    const many = [7, 9, 11, 13].map((h) => ({
      id: `${h}`,
      kind: 'log',
      hour: h,
      minute: 0,
      days: [1],
      on: true,
    }));
    expect(V.remindersLine(many)).toBe('7:00 am, 9:00 am, 11:00 am +1');
  });

  test('balanceCheckLine and gmailLine', () => {
    expect(V.balanceCheckLine(null, NOW)).toBe('Never checked');
    expect(V.balanceCheckLine(new Date(2026, 11, 17, 8).toISOString(), NOW)).toBe('Last checked today');
    expect(V.balanceCheckLine(new Date(2026, 11, 16, 8).toISOString(), NOW)).toBe('Last checked yesterday');
    expect(V.balanceCheckLine(new Date(2026, 11, 10, 8).toISOString(), NOW)).toBe('Last checked 7 days ago');
    expect(V.gmailLine({ syncing: true })).toBe('Reading bank emails…');
    expect(V.gmailLine({ connected: false })).toMatch(/under ₹500/);
    expect(V.gmailLine({ connected: true })).toBe('Connected, not checked yet');
    expect(V.gmailLine({ connected: true, lastIso: new Date(2026, 11, 17, 15, 40).toISOString() }, NOW)).toBe(
      'Checked 17 Dec, 3:40 pm'
    );
  });

  test('backupLine and initials', () => {
    expect(V.backupLine({ days: null }, { state: 'connect' })).toBe('Never backed up');
    expect(V.backupLine({ days: 0, label: 'Last backup: today' }, { state: 'ok' })).toBe(
      'Last backup: today · Drive daily'
    );
    expect(V.backupLine(null, { state: 'failing' })).toBe('Drive paused');
    expect(V.backupLine(null, { state: 'off' })).toBe('Drive off');
    expect(V.backupLine(null, null)).toBeNull();
    expect(V.initials('Asha B Chandra')).toBe('AC');
    expect(V.initials('  asha ')).toBe('A');
    expect(V.initials('')).toBe('?');
  });
});

describe('ResetApp', () => {
  beforeEach(() => Storage.clear());

  test('resetSettings removes only preference keys and re-plans', async () => {
    for (const k of PREFERENCE_KEYS) await Storage.setItem(k, 'x');
    await Storage.setItem('user_name', 'Kept');
    await Storage.setItem('user_wealth_accounts', '[{"id":"a"}]');
    const plan = jest.fn(async () => []);
    expect(await resetSettings({ plan })).toBe(PREFERENCE_KEYS.length);
    for (const k of PREFERENCE_KEYS) expect(await Storage.getItem(k)).toBeNull();
    expect(await Storage.getItem('user_name')).toBe('Kept');
    expect(await Storage.getItem('user_wealth_accounts')).toBe('[{"id":"a"}]');
    expect(plan).toHaveBeenCalledWith({ force: true });
  });

  test('deleteAllData stops SMS, signs out, clears secrets, notifications and storage; one failure does not stop it', async () => {
    await Storage.setItem('user_name', 'Gone');
    const stopSms = jest.fn(async () => {
      throw new Error('no listener');
    });
    const signOut = jest.fn(async () => null);
    const secure = { deleteItemAsync: jest.fn(async () => null) };
    const notifications = { cancelAllScheduledNotificationsAsync: jest.fn(async () => null) };
    await deleteAllData({ stopSms, signOut, secure, notifications });
    expect(stopSms).toHaveBeenCalledWith(false);
    expect(signOut).toHaveBeenCalled();
    expect(secure.deleteItemAsync.mock.calls.map((c) => c[0])).toEqual([
      'drive_backup_key',
      'gmail_oauth_credentials',
    ]);
    expect(notifications.cancelAllScheduledNotificationsAsync).toHaveBeenCalled();
    expect(await Storage.getItem('user_name')).toBeNull();
  });
});
