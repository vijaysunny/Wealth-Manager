import AsyncStorage from '../data/Storage';
import { getAll } from '../data/TransactionRepo';
import { guessCategory } from './TransactionParser';
import { capturedFields } from './CaptureMapper';
import { parseBankEmail, emailExcerpt } from './EmailParsers';
import { categoryFromHistory, findTwin } from './EmailMatch';
import { loadMissed, MISSED_KEY } from './MissedSms';
import { isGmailEnabled } from './Features';
import { extractEmailText } from './GmailMime';
import {
  GMAIL_SCOPE,
  googleFetch,
  hasScope,
  isGoogleConfigured,
  signInWithGoogle as googleSignIn,
  signOutGoogle,
} from './GoogleAuth';
export { getStoredToken, GOOGLE_REDIRECT_URI as GMAIL_REDIRECT_URI } from './GoogleAuth';
export const GMAIL_SYNC_KEY = 'gmail_last_sync_time';
const SYNC = GMAIL_SYNC_KEY;
export const GMAIL_START_KEY = 'gmail_start_date'; // the owner's "read emails from" date (ISO)
const REJECTED_KEY = 'rejected_sources';
const DAY = 86400000;
export const DEFAULT_START_DAYS = 7;
export const MAX_START_DAYS = 180;
const MAX_MESSAGES = 300;
/**
 * Only the owner's banks' alert emails: their sender domains (old and new .bank.in) plus the
 * alerts' own wording, in case a bank mails from another domain. Gmail {a b} means a OR b.
 */
export const BANK_EMAIL_QUERY =
  '{from:axisbank.com from:axis.bank.in from:sbicard.com from:equitasbank.com from:equitas.bank.in ' +
  '"Axis Bank Credit Card Transaction" "spent on your SBI Credit Card" "Equitas Small Finance Bank"}';
let syncing;
const configured = () => isGoogleConfigured() && isGmailEnabled();
export const signInWithGoogle = async () =>
  configured() ? googleSignIn([GMAIL_SCOPE]) : { success: false, error: 'not_configured' };
export const isGmailConnected = () => hasScope(GMAIL_SCOPE);
/** Disconnecting Gmail signs out of Google, so Drive backup stops too until reconnected. */
export const signOutGmail = async () => {
  await signOutGoogle();
  await AsyncStorage.removeItem(SYNC);
  await AsyncStorage.removeItem(GMAIL_START_KEY); // asked again on the next connect
};
const defaultGmailFetch = async (path) => {
  const response = await googleFetch(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`);
  if (!response.ok) throw new Error(`Gmail API error: ${response.status}`);
  return response.json();
};

/** The chosen start date (ms), or null when the owner hasn't picked one. */
export const getGmailStartDate = async (storage = AsyncStorage) => {
  const v = Date.parse((await storage.getItem(GMAIL_START_KEY)) || '');
  return Number.isFinite(v) ? v : null;
};
/** Read emails from this day (start of day). Changing it re-reads from the new date. */
export const setGmailStartDate = async (date, storage = AsyncStorage) => {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  await storage.setItem(GMAIL_START_KEY, d.toISOString());
  await storage.removeItem(SYNC);
  return d.getTime();
};

/** Where this scan starts: the start date, or 2 days before the last scan (late emails). Pure. */
export const scanFrom = ({ start, last, since, now }) => {
  const floor = Math.max(start ?? now - DEFAULT_START_DAYS * DAY, now - MAX_START_DAYS * DAY);
  if (since) return Math.max(floor, Number(new Date(since)));
  return last ? Math.max(floor, Number(last) - 2 * DAY) : floor;
};

/** '"Axis Bank Alerts" <alerts@axisbank.com>' → 'Axis Bank Alerts'. Pure. */
export const senderName = (from = '') =>
  String(from)
    .replace(/<[^>]*>/g, '')
    .replace(/"/g, '')
    .trim() || String(from).replace(/[<>]/g, '').trim();
const header = (message, name) =>
  (message.payload?.headers || []).find((h) => String(h.name).toLowerCase() === name)?.value || '';

/** A parsed bank email as a Review → Missed item (same fields as an SMS capture). Pure. */
export const emailToMissed = ({ id, from, subject, text }, parsed, history = []) => {
  const when = new Date(parsed.when);
  const person = parsed.channelMode && parsed.channelMode !== 'P2M';
  const category = categoryFromHistory(parsed.payee, history) || guessCategory(parsed.payee || '');
  return {
    id: `missed_gmail_${id}`,
    gmailMsgId: id,
    gmailSubject: subject,
    refNo: parsed.refNo || null,
    title: parsed.payee || category,
    merchant: person ? null : parsed.payee,
    amount: parsed.amount,
    type: parsed.type,
    date: when.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }),
    fullDate: when.toISOString(),
    exactTime: !!parsed.exactTime,
    category,
    account: parsed.bankName,
    tags: ['gmail'],
    categorySource: 'parser',
    nameSource: 'parser',
    extractedBalance: Number.isFinite(parsed.balance) ? parsed.balance : null,
    ...capturedFields(parsed),
    counterparty: person ? parsed.counterparty || parsed.payee : null,
    sms: { kind: 'email', sender: from, body: emailExcerpt(text) },
    ticked: true,
  };
};

/**
 * Sync now for Gmail (like Sync now for SMS, utils/MissedSms): reads the banks' emails since the
 * chosen start date and lists in Review → Missed only those not stored, not ignored and not
 * already listed. Nothing is added by itself. An email that repeats a stored SMS is dropped;
 * a probable repeat is listed unticked with the reason.
 * → { status: 'ok', read, found } | { status: 'not_configured' | 'not_connected' | 'error', error }
 */
export const findMissedEmails = async ({ since = null } = {}, d = {}) => {
  const {
    storage = AsyncStorage,
    all = getAll,
    fetchJson = defaultGmailFetch,
    connected = isGmailConnected,
    now = Date.now,
  } = d;
  if (!configured()) return { status: 'not_configured' };
  // a start date means the owner set Gmail up: losing the sign-in then needs a Reconnect
  if (!(await connected()))
    return { status: 'not_connected', wasConnected: (await getGmailStartDate(storage)) !== null };
  try {
    const startedAt = now();
    const start = scanFrom({
      start: await getGmailStartDate(storage),
      last: await storage.getItem(SYNC),
      since,
      now: startedAt,
    });
    const query = encodeURIComponent(`${BANK_EMAIL_QUERY} after:${Math.floor(start / 1000)}`);
    const ids = [];
    let pageToken = '';
    do {
      const page = await fetchJson(
        `messages?q=${query}&maxResults=100${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`
      );
      ids.push(...(page.messages || []).map((m) => m.id));
      pageToken = ids.length < MAX_MESSAGES ? page.nextPageToken || '' : '';
    } while (pageToken);

    const stored = await all();
    const storedIds = new Set(stored.map((t) => t.gmailMsgId).filter(Boolean));
    const rejected = new Set(JSON.parse((await storage.getItem(REJECTED_KEY)) || '[]'));
    const state = await loadMissed({ storage });
    // waiting email items that were stored meanwhile (e.g. the SMS arrived late) leave the list
    const items = state.items.filter(
      (x) => !x.gmailMsgId || (!storedIds.has(x.gmailMsgId) && findTwin(x, stored)?.level !== 'certain')
    );
    const listed = new Set(items.map((x) => x.gmailMsgId).filter(Boolean));
    const used = new Set();
    const usedMissed = new Set();
    const fresh = [];
    for (const id of ids.slice(0, MAX_MESSAGES)) {
      if (storedIds.has(id) || listed.has(id) || rejected.has(`gmail:${id}`)) continue;
      const message = await fetchJson(`messages/${id}?format=full`);
      const text = extractEmailText(message.payload) || message.snippet || '';
      const from = header(message, 'from');
      const parsed = parseBankEmail({ text, from, receivedAt: Number(message.internalDate) || null });
      if (!parsed || parsed.when < start - DAY) continue;
      const item = emailToMissed(
        { id, from: senderName(from), subject: header(message, 'subject'), text },
        parsed,
        stored
      );
      const twin = findTwin(item, stored, used);
      if (twin) used.add(String(twin.tx.id));
      if (twin?.level === 'certain') continue;
      // the same payment may also be waiting as a missed SMS
      const pending =
        twin ||
        findTwin(
          item,
          items.filter((x) => !x.gmailMsgId),
          usedMissed
        );
      if (pending && !twin) usedMissed.add(String(pending.tx.id));
      if (pending)
        Object.assign(item, {
          ticked: false,
          likelyDuplicateOf: pending.tx.id,
          duplicateReason: pending.reason,
        });
      listed.add(id);
      fresh.push(item);
    }
    await storage.setItem(
      MISSED_KEY,
      JSON.stringify({
        ...state,
        items: [...items, ...fresh],
        gmail: { at: startedAt, read: ids.length, from: new Date(start).toISOString() },
      })
    );
    await storage.setItem(SYNC, String(startedAt));
    return { status: 'ok', read: ids.length, found: fresh.length };
  } catch (error) {
    return { status: 'error', error: error.message };
  }
};

/** One Gmail scan at a time; a second call joins the running one. */
export const syncGmailTransactions = (opts) => {
  if (!syncing)
    syncing = findMissedEmails(opts).finally(() => {
      syncing = null;
    });
  return syncing;
};

export const AUTO_CHECK_EVERY_MS = 3 * 3600000;
/** Foreground catch-up: list new bank emails at most every 3 hours. Never throws. */
export const maybeCheckEmails = async (now = Date.now(), storage = AsyncStorage) => {
  try {
    if (!configured() || (await getGmailStartDate(storage)) === null) return { skipped: 'not_set_up' };
    const last = Number(await storage.getItem(SYNC)) || 0;
    if (now - last < AUTO_CHECK_EVERY_MS) return { skipped: 'not_due' };
    return await syncGmailTransactions();
  } catch (error) {
    return { status: 'error', error: error?.message };
  }
};
