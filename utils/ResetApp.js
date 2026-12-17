/**
 * ResetApp: the two reset actions in Settings.
 * - resetSettings: preferences go back to their defaults; data and connections are kept.
 * - deleteAllData: everything on this phone is erased (transactions, accounts, settings, the
 *   Google sign-in, the Drive backup key and planned notifications). Backups in Drive stay.
 * Both take deps so tests can check exactly what is touched.
 */
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import Storage from '../data/Storage';
import { BUTTONS_KEY } from './NotificationActions';
import { DONE_DAY_KEY, QUIET_KEY, REMINDERS_KEY, cancelPlanned, planNotifications } from './LogReminders';
import { WALLET_REMINDER_KEY } from './NotificationService';

/** Preference keys "Reset settings" removes, so each falls back to its default. */
export const PREFERENCE_KEYS = [
  'dark_mode',
  BUTTONS_KEY,
  REMINDERS_KEY,
  QUIET_KEY,
  DONE_DAY_KEY,
  WALLET_REMINDER_KEY,
  'tx_list_sort',
  'nav_state',
];

/** What "Reset settings" changes, for the confirm dialog. */
export const RESET_SETTINGS_TEXT =
  'Reminders, notification buttons, dark mode and the transaction list order go back to their defaults. Transactions, accounts, budgets, goals, Gmail, Drive and the fingerprint lock stay as they are.';

export const resetSettings = async (deps = {}) => {
  const storage = deps.storage || Storage;
  for (const key of PREFERENCE_KEYS) await storage.removeItem(key);
  await (deps.plan || planNotifications)({ force: true });
  return PREFERENCE_KEYS.length;
};

const SECURE_KEYS = ['drive_backup_key', 'gmail_oauth_credentials'];

/**
 * Erase everything. deps: { storage, stopSms, signOut, secure, notifications } for tests.
 * Each step is tried on its own, so one failure does not leave the data in place.
 */
export const deleteAllData = async (deps = {}) => {
  const storage = deps.storage || Storage;
  const stopSms = deps.stopSms || ((on) => require('./SmsTracking').setSmsTracking(on));
  const signOut = deps.signOut || (() => require('./GoogleAuth').signOutGoogle());
  const secure = deps.secure || SecureStore;
  const notifications = deps.notifications || Notifications;
  await Promise.resolve(stopSms(false)).catch(() => null);
  await Promise.resolve(signOut()).catch(() => null);
  if (!deps.notifications) await cancelPlanned().catch(() => null);
  await Promise.resolve(notifications.cancelAllScheduledNotificationsAsync?.()).catch(() => null);
  for (const key of SECURE_KEYS) await Promise.resolve(secure.deleteItemAsync(key)).catch(() => null);
  await storage.clear();
};
