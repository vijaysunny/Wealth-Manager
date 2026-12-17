/**
 * LogReminders: the owner's own list of "log your payments" reminders.
 * Banks send no SMS under ₹500, so cash and small UPI payments are only tracked if typed in.
 *
 * - reminders: [{ id, kind: 'log' | 'balance', label, hour, minute, days: [0..6] (0 = Sunday), on }]
 * - Each is planned as one-off date notifications for the next PLAN_DAYS days, so the text can say
 *   what is waiting, and so a reminder can stay quiet when something was logged in the last
 *   QUIET_MS ("Quiet when logged") or after "Done for today". The plan is redone when the app
 *   opens, after the background sync, and after every add, so it stays close to the truth.
 * - Notification buttons (Android shows at most 3): Quick add (reply "120 tea"), Snooze 1 h,
 *   Done for today. A tap on the body opens Add transaction (log) or Balance check (balance).
 *
 * Pure helpers (defaults, nextOccurrences, planReminders, parseQuickAdd, quickAddAccount) are
 * tested alone; the rest touch storage and expo-notifications and never throw.
 */
import * as Notifications from 'expo-notifications';
import Storage from '../data/Storage';

export const REMINDERS_KEY = 'log_reminders';
export const PLANNED_KEY = 'log_reminders_planned'; // { sig, ids: [] }
export const DONE_DAY_KEY = 'log_reminders_done_day'; // 'YYYY-MM-DD' (local)
export const LAST_LOGGED_KEY = 'last_logged_at'; // ISO, set by manual and quick adds
export const QUIET_KEY = 'log_reminders_quiet'; // 'false' turns "Quiet when logged" off
export const LOG_CATEGORY = 'log_reminder';
export const BALANCE_CATEGORY = 'balance_reminder';
export const QUICK_ADD = 'quick_add';
export const SNOOZE = 'snooze';
export const DONE_TODAY = 'done_today';
export const PLAN_DAYS = 7;
export const QUIET_MS = 2 * 3600000;
export const SNOOZE_MS = 3600000;
export const MAX_REMINDERS = 8;
const OLD_TITLES = ['Daily Spending Summary', 'Reconcile your wallets']; // replaced by this list

export const DEFAULT_REMINDERS = [
  {
    id: 'lunch',
    kind: 'log',
    label: 'Lunch or tea?',
    hour: 13,
    minute: 30,
    days: [0, 1, 2, 3, 4, 5, 6],
    on: true,
  },
  {
    id: 'evening',
    kind: 'log',
    label: 'Anything you paid today?',
    hour: 20,
    minute: 30,
    days: [0, 1, 2, 3, 4, 5, 6],
    on: true,
  },
  { id: 'balance', kind: 'balance', label: 'Weekly balance check', hour: 10, minute: 0, days: [0], on: true },
];

export const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const pad = (n) => String(n).padStart(2, '0');
export const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** "1:30 pm" (same style as formatTime) */
export const timeLabel = ({ hour, minute }) =>
  `${((hour + 11) % 12) + 1}:${pad(minute)} ${hour < 12 ? 'am' : 'pm'}`;

/** "Every day" · "Weekdays" · "Weekends" · "Sun" · "Mon, Wed, Fri" */
export const daysLabel = (days = []) => {
  const set = [...new Set(days)].sort();
  if (set.length === 7) return 'Every day';
  if (set.join() === '1,2,3,4,5') return 'Weekdays';
  if (set.join() === '0,6') return 'Weekends';
  if (!set.length) return 'Never';
  return set.map((d) => DAY_NAMES[d]).join(', ');
};

/** "3 on" for the Settings row. */
export const remindersSummary = (list = []) => {
  const on = list.filter((r) => r.on).length;
  return on ? `${on} on` : 'Off';
};

/** A cleaned reminder: hour 0-23, minute 0-59, at least one day, a label. */
export const normalizeReminder = (r) => ({
  id: String(r.id || `r_${Date.now()}`),
  kind: r.kind === 'balance' ? 'balance' : 'log',
  label:
    String(r.label || '').trim() || (r.kind === 'balance' ? 'Weekly balance check' : 'Log your payments'),
  hour: Math.min(23, Math.max(0, Math.floor(Number(r.hour) || 0))),
  minute: Math.min(59, Math.max(0, Math.floor(Number(r.minute) || 0))),
  days: [...new Set((r.days || []).filter((d) => d >= 0 && d <= 6))].sort(),
  on: r.on !== false,
});

/** The next fire times of one reminder after `now`, within `days` days (local time). */
export const nextOccurrences = (r, now = new Date(), days = PLAN_DAYS) => {
  if (!r.on || !r.days?.length) return [];
  const out = [];
  for (let i = 0; i <= days; i++) {
    const at = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i, r.hour, r.minute, 0, 0);
    if (at > now && at - now <= days * 86400000 && r.days.includes(at.getDay())) out.push(at);
  }
  return out;
};

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The notification text for one occurrence. */
export const reminderContent = (r, { missed = 0, todayCount = 0, sameDay = false } = {}) => {
  if (r.kind === 'balance')
    return {
      title: r.label,
      body: 'Type the balance your bank and wallet apps show. Any gap means a payment was not tracked.',
      data: { screen: 'BalanceCheck', reminderId: r.id },
      categoryIdentifier: BALANCE_CATEGORY,
    };
  const parts = ['Add cash or small UPI payments (no SMS under ₹500).'];
  if (sameDay && todayCount) parts.push(`${plural(todayCount, 'entry', 'entries')} today so far.`);
  if (missed) parts.push(`${plural(missed, 'payment')} waiting in Review.`);
  parts.push('Reply "120 tea" to add one.');
  return {
    title: r.label,
    body: parts.join(' '),
    data: { screen: 'AddTransaction', reminderId: r.id, kind: 'log_reminder' },
    categoryIdentifier: LOG_CATEGORY,
  };
};

/**
 * Pure plan: [{ key, at, content }] sorted by time.
 * Log reminders are skipped on a day marked done, and when something was logged within QUIET_MS
 * before the fire time (quiet on). Balance reminders always fire.
 */
export const planReminders = (
  reminders = [],
  { now = new Date(), lastLoggedAt = null, doneDay = null, quiet = true, missed = 0, todayCount = 0 } = {}
) => {
  const last = lastLoggedAt ? new Date(lastLoggedAt).getTime() : null;
  const today = dayKey(now);
  const out = [];
  for (const r of reminders) {
    for (const at of nextOccurrences(r, now)) {
      if (r.kind === 'log') {
        if (doneDay && dayKey(at) === doneDay) continue;
        if (quiet && last != null && at.getTime() - last >= 0 && at.getTime() - last < QUIET_MS) continue;
      }
      const sameDay = dayKey(at) === today;
      out.push({
        key: `${r.id}@${at.toISOString()}`,
        at,
        content: reminderContent(r, { missed, todayCount, sameDay }),
      });
    }
  }
  return out.sort((a, b) => a.at - b.at);
};

// ── Quick add ("120 tea") ───────────────────────────────────────────────────

/**
 * "120 tea" · "tea 120" · "₹80.50 auto" · "rs 45 coffee cash" → { amount, payee, accountHint }
 * or null. The first number is the amount; the rest is the payee. A last word naming an account
 * ("cash", "axis") is returned as accountHint and kept out of the payee when one matches.
 */
export const parseQuickAdd = (text, accountNames = []) => {
  const raw = String(text || '')
    .replace(/(\d),(?=\d)/g, '$1')
    .replace(/[₹,]/g, ' ')
    .replace(/\brs\.?(?=\s|\d|$)/gi, ' ')
    .replace(/\binr\b/gi, ' ')
    .trim();
  const m = raw.match(/(\d+(?:\.\d{1,2})?)/);
  if (!m) return null;
  const amount = Number(m[1]);
  if (!(amount > 0) || amount > 10000000) return null;
  let words = (raw.slice(0, m.index) + ' ' + raw.slice(m.index + m[1].length))
    .split(/\s+/)
    .filter(Boolean)
    .filter((w) => !/^(for|on|at|paid|spent)$/i.test(w));
  let accountHint = null;
  const names = accountNames.map((n) => String(n).toLowerCase());
  const lastWord = words[words.length - 1]?.toLowerCase();
  if (lastWord && words.length > 1 && names.some((n) => n.split(/\s+/).includes(lastWord))) {
    accountHint = lastWord;
    words = words.slice(0, -1);
  } else if (lastWord === 'cash' && words.length > 1) {
    accountHint = 'cash';
    words = words.slice(0, -1);
  }
  const payee = words.join(' ').replace(/^\w/, (c) => c.toUpperCase());
  return { amount, payee, accountHint };
};

const SPENDABLE = ['Bank Account', 'Credit Card', 'Cash', 'Wallet'];
/** The account a quick add goes to: the named one, else the last used, else the first spendable. */
export const quickAddAccount = (accounts = [], { hint = null, lastId = null } = {}) => {
  const usable = accounts.filter((a) => SPENDABLE.includes(a.type));
  if (hint) {
    const h = hint.toLowerCase();
    const named =
      usable.find((a) => String(a.name).toLowerCase().split(/\s+/).includes(h)) ||
      (h === 'cash' ? usable.find((a) => a.type === 'Cash') : null);
    if (named) return named;
  }
  return (
    (lastId != null && usable.find((a) => String(a.id) === String(lastId))) ||
    usable[0] ||
    accounts[0] ||
    null
  );
};

// ── Storage + notifications ─────────────────────────────────────────────────

const readJson = async (key, fallback) => {
  try {
    const v = JSON.parse((await Storage.getItem(key)) || 'null');
    return v ?? fallback;
  } catch {
    return fallback;
  }
};

export const loadReminders = async () => {
  const saved = await readJson(REMINDERS_KEY, null);
  return Array.isArray(saved) ? saved.map(normalizeReminder) : DEFAULT_REMINDERS.map((r) => ({ ...r }));
};

export const saveReminders = async (list) => {
  const clean = (list || []).slice(0, MAX_REMINDERS).map(normalizeReminder);
  await Storage.setItem(REMINDERS_KEY, JSON.stringify(clean));
  await planNotifications({ force: true });
  return clean;
};

export const quietEnabled = async () => (await Storage.getItem(QUIET_KEY)) !== 'false';
export const setQuiet = async (on) => {
  await Storage.setItem(QUIET_KEY, on ? 'true' : 'false');
  await planNotifications({ force: true });
};

/** Called after the owner adds a transaction by hand: quiets the next reminder. */
export const noteLogged = async (at = new Date()) => {
  await Storage.setItem(LAST_LOGGED_KEY, new Date(at).toISOString());
  await planNotifications();
};

let categoriesReady = false;
/** The Android action buttons for both kinds of reminder. */
export const ensureReminderCategories = async () => {
  if (categoriesReady) return;
  try {
    await Notifications.setNotificationCategoryAsync(LOG_CATEGORY, [
      {
        identifier: QUICK_ADD,
        buttonTitle: 'Quick add',
        textInput: { submitButtonTitle: 'Save', placeholder: '120 tea' },
        options: { opensAppToForeground: false },
      },
      { identifier: SNOOZE, buttonTitle: 'Snooze 1 h', options: { opensAppToForeground: false } },
      { identifier: DONE_TODAY, buttonTitle: 'Done for today', options: { opensAppToForeground: false } },
    ]);
    await Notifications.setNotificationCategoryAsync(BALANCE_CATEGORY, [
      { identifier: SNOOZE, buttonTitle: 'Snooze 1 h', options: { opensAppToForeground: false } },
    ]);
    categoriesReady = true;
  } catch {
    // no action buttons on this device: a tap still opens the right screen
  }
};

/** Cancel the old fixed 9 PM summary and weekly wallet reminder (now part of this list). */
const dropOldReminders = async () => {
  if ((await Storage.getItem('log_reminders_migrated')) === 'true') return;
  try {
    const scheduled = await Notifications.getAllScheduledNotificationsAsync();
    for (const n of scheduled.filter((s) => OLD_TITLES.includes(s.content?.title)))
      await Notifications.cancelScheduledNotificationAsync(n.identifier);
    await Storage.setItem('log_reminders_migrated', 'true');
  } catch {
    // try again next time
  }
};

/**
 * What the plan needs to know right now: the newest thing logged (manual add or a transaction
 * dated within the window), how many entries today, and how many wait in Review → Missed.
 * deps let tests pass rows without the database.
 */
export const reminderFacts = async (now = new Date(), deps = {}) => {
  const rows =
    deps.rows ||
    (await require('../data/TransactionRepo')
      .getAll()
      .catch(() => []));
  const missed = deps.missed ?? ((await readJson('sms_missed', {}))?.items || []).length;
  const today = dayKey(now);
  let last = (await Storage.getItem(LAST_LOGGED_KEY)) || null;
  let todayCount = 0;
  for (const t of rows) {
    const d = new Date(t.fullDate || t.date);
    if (Number.isNaN(d.getTime()) || d > now) continue;
    if (dayKey(d) === today) todayCount++;
    if (!last || d > new Date(last)) last = d.toISOString();
  }
  return { lastLoggedAt: last, todayCount, missed };
};

/**
 * Re-plan every reminder notification. Skips the work when nothing changed (same signature),
 * unless force. Returns the plan, or null when it could not schedule. Never throws.
 */
export const planNotifications = async ({ now = new Date(), force = false, deps = {} } = {}) => {
  try {
    await dropOldReminders();
    await ensureReminderCategories();
    const reminders = await loadReminders();
    const facts = await reminderFacts(now, deps);
    const plan = planReminders(reminders, {
      now,
      ...facts,
      doneDay: await Storage.getItem(DONE_DAY_KEY),
      quiet: await quietEnabled(),
    });
    const sig = JSON.stringify(plan.map((p) => [p.key, p.content.body]));
    const saved = await readJson(PLANNED_KEY, { sig: null, ids: [] });
    if (!force && saved.sig === sig) return plan;
    for (const id of saved.ids || [])
      await Notifications.cancelScheduledNotificationAsync(id).catch(() => null);
    const ids = [];
    for (const p of plan)
      ids.push(
        await Notifications.scheduleNotificationAsync({
          content: p.content,
          trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: p.at },
        })
      );
    await Storage.setItem(PLANNED_KEY, JSON.stringify({ sig, ids }));
    return plan;
  } catch (e) {
    console.warn('Reminder planning failed:', e?.message || e);
    return null;
  }
};

/** Turn every reminder off and cancel what is planned (Reset settings uses loadReminders defaults). */
export const cancelPlanned = async () => {
  const saved = await readJson(PLANNED_KEY, { ids: [] });
  for (const id of saved.ids || [])
    await Notifications.cancelScheduledNotificationAsync(id).catch(() => null);
  await Storage.removeItem(PLANNED_KEY);
};

/** "Snooze 1 h": the same reminder again in an hour. */
export const snoozeReminder = async (content, now = new Date()) =>
  Notifications.scheduleNotificationAsync({
    content: {
      title: content?.title || 'Reminder',
      body: content?.body || '',
      data: content?.data || {},
      categoryIdentifier: content?.categoryIdentifier,
    },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.DATE,
      date: new Date(now.getTime() + SNOOZE_MS),
    },
  });

/** "Done for today": no more log reminders until tomorrow. */
export const markDoneToday = async (now = new Date()) => {
  await Storage.setItem(DONE_DAY_KEY, dayKey(now));
  await planNotifications({ now, force: true });
};
