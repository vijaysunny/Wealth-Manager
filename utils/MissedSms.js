/**
 * MissedSms (Phase 15 D3): "Sync now" re-reads recent bank SMS when automatic capture missed
 * something. Unlike the automatic sync it adds nothing by itself: what it finds waits in
 * Review → Missed (Storage 'sms_missed') until the owner picks.
 *
 * sms_missed = { at, days, since, read, items: [tx + { ticked, likelyDuplicateOf?, duplicateReason? }],
 *                unreadable: [{ id, sender, body, date }], dropped: [bodyHash], gmail?: { at, read, from } }
 * Bank emails found by GmailTracker.findMissedEmails wait in the same list (gmailMsgId instead of smsId).
 * Every function takes injectable deps so the core is testable without a phone.
 */
import Storage from '../data/Storage';
import { getAll } from '../data/TransactionRepo';
import { scanBankSms } from '../components/RealSmsReader';
import { createDedupIndex, saveWithDedup, hashText } from './DeduplicationEngine';
import { smsToTransaction } from './SmsSync';
import { aiParseUnparsed, defaultAiDeps } from './ai/AiSync';
import { payeeOf } from './PayeeMatch';
import { shortAccountName } from './TransactionList';
import { formatTime } from './DateTime';

export const MISSED_KEY = 'sms_missed';
const REJECTED_KEY = 'rejected_sources';
const DAY = 24 * 60 * 60 * 1000;
export const MAX_DAYS = 90;
const MONEY = /(?:rs\.?|inr|₹)\s?[\d,]+(?:\.\d{1,2})?/i;
const NOT_A_TX = /otp|one time password|offer|cashback upto|apply now/i;
const UI_FIELDS = ['ticked', 'likelyDuplicateOf', 'duplicateReason'];

const EMPTY = { at: null, days: 7, since: null, read: 0, items: [], unreadable: [], dropped: [] };
const parse = (json) => {
  try {
    const v = JSON.parse(json || 'null');
    return v && typeof v === 'object' ? { ...EMPTY, ...v } : { ...EMPTY };
  } catch {
    return { ...EMPTY };
  }
};
const deps = (d = {}) => ({
  storage: Storage,
  getAll,
  scan: scanBankSms,
  save: (txs) => saveWithDedup(txs, { balanceMode: 'captured' }),
  ai: defaultAiDeps(),
  now: Date.now,
  ...d,
});

export const loadMissed = async (d) => parse(await deps(d).storage.getItem(MISSED_KEY));
const saveMissed = (storage, state) => storage.setItem(MISSED_KEY, JSON.stringify(state));

/** A bank SMS the parser couldn't read that still looks like money moved (not an OTP or promo). */
export const isUnreadableMoney = (body) => !!body && MONEY.test(body) && !NOT_A_TX.test(body);

const isWalletSide = (tx) =>
  tx.accountType === 'Wallet' || !!tx.walletSubType || /upi lite|wallet/i.test(String(tx.account || ''));
const ms = (tx) => new Date(tx.fullDate).getTime();

/**
 * Likely duplicates inside a list: the same refNo, or the same amount within 3 minutes with one on
 * a bank account and one on UPI Lite / a wallet. The later one is unticked and says why. Pure.
 */
export const markLikelyDuplicates = (items, onlyIds = null) => {
  const ordered = [...items].sort((a, b) => ms(a) - ms(b));
  const out = new Map(ordered.map((x) => [x.id, { ...x }]));
  for (let i = 0; i < ordered.length; i++) {
    // items the owner has already seen keep their ticks
    if (onlyIds && !onlyIds.has(ordered[i].id)) continue;
    for (let j = 0; j < i; j++) {
      const a = ordered[j];
      const b = ordered[i];
      const sameRef = !!a.refNo && a.refNo === b.refNo;
      const gap = ms(b) - ms(a);
      const pair =
        Math.abs(Number(a.amount) - Number(b.amount)) < 0.005 &&
        gap >= 0 &&
        gap <= 3 * 60000 &&
        isWalletSide(a) !== isWalletSide(b);
      if (!sameRef && !pair) continue;
      const mins = Math.max(1, Math.round(gap / 60000));
      const what = shortAccountName(a.account || '', a.last4) || payeeOf(a);
      out.set(b.id, {
        ...out.get(b.id),
        ticked: false,
        likelyDuplicateOf: a.id,
        duplicateReason: sameRef
          ? `Same reference as ${what} at ${formatTime(a.fullDate)}: probably one payment`
          : `Same amount ${mins === 1 ? 'a minute' : `${mins} minutes`} after ${what}: probably one payment`,
      });
      break;
    }
  }
  return items.map((x) => out.get(x.id));
};

const missedTx = (item, extra = {}) => {
  const tx = smsToTransaction(item);
  return {
    ...tx,
    id: `missed_${tx.smsId || tx.bodyHash || tx.id}`,
    tags: ['auto-sync'],
    ticked: true,
    ...extra,
  };
};

/**
 * Re-reads SMS since `since` (a date) or the last `days` days (max 90) and stores what isn't
 * stored, rejected or already listed. Items from the previous result the owner hasn't acted on
 * stay. Returns { status: 'ok', read, found, unreadable } or { status: 'scan_failed' | 'no_permission' }.
 */
export const findMissedSms = async ({ days = 7, since = null } = {}, d) => {
  const { storage, getAll: all, scan, ai, now } = deps(d);
  const at = now();
  const earliest = at - MAX_DAYS * DAY;
  const minDate = Math.max(earliest, since ? new Date(since).getTime() : at - Math.min(days, MAX_DAYS) * DAY);
  const res = await scan(minDate);
  if (!res || !res.ok) return { status: res?.reason === 'no_permission' ? 'no_permission' : 'scan_failed' };

  const stored = await all();
  const rejected = new Set(JSON.parse((await storage.getItem(REJECTED_KEY)) || '[]'));
  const prev = await loadMissed({ storage });
  // previous items still waiting, unless they've been stored meanwhile (automatic sync)
  const prevIndex = createDedupIndex(stored);
  const kept = prev.items.filter((x) => !prevIndex.check(x) && !rejected.has(`sms:${x.smsId}`));
  const listed = new Set(kept.map((x) => x.smsId));
  const index = createDedupIndex(stored);
  const fresh = [];
  const take = (tx) => {
    if (!tx.amount || listed.has(tx.smsId) || rejected.has(`sms:${tx.smsId}`) || index.check(tx)) return;
    listed.add(tx.smsId);
    fresh.push(tx);
  };
  for (const item of res.items || []) take(missedTx(item));

  // SMS the parser couldn't read: money-like, not OTP / promo, not dropped before
  const dropped = new Set(prev.dropped || []);
  let unreadable = (res.unparsed || [])
    .filter((m) => isUnreadableMoney(m.body) && !dropped.has(hashText(m.body)))
    .map((m) => ({
      id: `u_${hashText(m.body)}`,
      sender: m.sender || '',
      body: m.body,
      date: Number(m.date),
    }));
  if (unreadable.length) {
    // the owner's opt-in AI parsing reads them first
    const readByAi = await aiParseUnparsed(unreadable, storage, ai);
    for (const item of readByAi) {
      take(missedTx(item, { tags: ['auto-sync', 'ai'], categorySource: 'ai', nameSource: 'ai' }));
      unreadable = unreadable.filter((u) => u.body !== item.body);
    }
  }
  const seenU = new Set();
  unreadable = [...unreadable, ...(prev.unreadable || [])].filter((u) => {
    if (seenU.has(u.id) || dropped.has(u.id.slice(2))) return false;
    seenU.add(u.id);
    return true;
  });

  const items = markLikelyDuplicates([...kept, ...fresh], new Set(fresh.map((x) => x.id)));
  const read = Number.isFinite(res.read) ? res.read : (res.items || []).length + (res.unparsed || []).length;
  await saveMissed(storage, {
    ...prev, // keeps the last Gmail scan's details
    at,
    days: since ? Math.ceil((at - minDate) / DAY) : Math.min(days, MAX_DAYS),
    since: since ? new Date(minDate).toISOString() : null,
    read,
    items,
    unreadable,
    dropped: prev.dropped || [],
  });
  return { status: 'ok', read, found: items.length, unreadable: unreadable.length };
};

const strip = (x) => {
  const out = { ...x };
  for (const k of UI_FIELDS) delete out[k];
  return out;
};

/** Adds the picked items through the normal capture path. Returns { added, skipped, addedIds }. */
export const addMissed = async (ids, d) => {
  const { storage, save } = deps(d);
  const state = await loadMissed({ storage });
  const pick = new Set((ids || []).map(String));
  const selected = state.items.filter((x) => pick.has(String(x.id)));
  if (!selected.length) return { added: 0, skipped: 0, addedIds: [] };
  const res = await save(selected.map(strip));
  await saveMissed(storage, { ...state, items: state.items.filter((x) => !pick.has(String(x.id))) });
  const addedIds = (res.addedTxs || []).map((t) => t.id);
  return { added: res.added ?? addedIds.length, skipped: selected.length - addedIds.length, addedIds };
};

/** Undo of addMissed (after the rows were deleted): the items wait in Missed again. */
export const restoreMissed = async (items, d) => {
  const { storage } = deps(d);
  const state = await loadMissed({ storage });
  const have = new Set(state.items.map((x) => String(x.id)));
  const back = (items || []).filter((x) => !have.has(String(x.id))).map((x) => ({ ...x, ticked: true }));
  await saveMissed(storage, { ...state, items: [...back, ...state.items] });
};

/** "Ignore": never offered again (their sources go to rejected_sources). */
export const ignoreMissed = async (ids, d) => {
  const { storage } = deps(d);
  const state = await loadMissed({ storage });
  const pick = new Set((ids || []).map(String));
  const sources = state.items
    .filter((x) => pick.has(String(x.id)) && (x.smsId || x.gmailMsgId))
    .map((x) => (x.smsId ? `sms:${x.smsId}` : `gmail:${x.gmailMsgId}`));
  const rejected = JSON.parse((await storage.getItem(REJECTED_KEY)) || '[]');
  await storage.setItem(REJECTED_KEY, JSON.stringify([...new Set([...rejected, ...sources])]));
  await saveMissed(storage, { ...state, items: state.items.filter((x) => !pick.has(String(x.id))) });
};

/** Fix the category or account of a waiting item (nothing is stored yet). */
export const updateMissed = async (id, changes, d) => {
  const { storage } = deps(d);
  const state = await loadMissed({ storage });
  await saveMissed(storage, {
    ...state,
    items: state.items.map((x) => (String(x.id) === String(id) ? { ...x, ...changes } : x)),
  });
};

/** Tick or untick waiting items. */
export const setTicked = async (ids, ticked, d) => {
  const { storage } = deps(d);
  const state = await loadMissed({ storage });
  const pick = new Set((ids || []).map(String));
  await saveMissed(storage, {
    ...state,
    items: state.items.map((x) => (pick.has(String(x.id)) ? { ...x, ticked } : x)),
  });
};

/** "Not a transaction" / added by hand: the unreadable SMS leaves the list and isn't shown again. */
export const dropUnreadable = async (id, d) => {
  const { storage } = deps(d);
  const state = await loadMissed({ storage });
  await saveMissed(storage, {
    ...state,
    unreadable: state.unreadable.filter((u) => u.id !== id),
    dropped: [...new Set([...(state.dropped || []), String(id).replace(/^u_/, '')])],
  });
};

/** Prefill for Add transaction from an unreadable SMS: amount, date/time, type guessed. Pure. */
export const prefillFromSms = (u) => {
  const m = String(u?.body || '').match(MONEY);
  const amount = m ? m[0].replace(/^(?:rs\.?|inr|₹)\s?/i, '').replace(/,/g, '') : '';
  const credit = /credited|received|deposited/i.test(u?.body || '');
  const debit = /debited|spent|paid|withdrawn|sent/i.test(u?.body || '');
  return {
    type: credit && !debit ? 'income' : 'expense',
    amount,
    date:
      Number.isFinite(Number(u?.date)) && Number(u.date) > 0
        ? new Date(Number(u.date)).toISOString()
        : undefined,
  };
};

/** Totals of the ticked items: { out, in, count }. Pure. */
export const tickedTotals = (items) =>
  (items || [])
    .filter((x) => x.ticked)
    .reduce(
      (s, x) => {
        if (x.type === 'income') s.in += Number(x.amount) || 0;
        else if (x.type === 'expense') s.out += Number(x.amount) || 0;
        s.count += 1;
        return s;
      },
      { out: 0, in: 0, count: 0 }
    );

/** "just now", "5 min ago", "2 h ago", "yesterday", "3 days ago"; "" when never. Pure. */
export const relativeTime = (at, now = Date.now()) => {
  const t = Number(at);
  if (!Number.isFinite(t) || t <= 0) return '';
  const mins = Math.floor((now - t) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? 'yesterday' : `${days} days ago`;
};

/** The Home sync row text: { title, sub } from the last automatic sync and the last Sync now. Pure. */
export const syncStatus = ({ lastAuto, missed, now = Date.now() }) => {
  const auto = Number(lastAuto) || 0;
  const manual = Number(missed?.at) || 0;
  const last = Math.max(auto, manual);
  if (!last) return { title: 'SMS not checked yet', sub: 'Sync now reads your recent bank SMS' };
  const title = `SMS checked ${relativeTime(last, now)}`;
  const mails = missed?.gmail?.at ? missed.gmail.read || 0 : null;
  const andMails = mails === null ? '' : ` and ${mails} email${mails === 1 ? '' : 's'}`;
  if (manual && manual >= auto) {
    const n = missed.read || 0;
    const span = missed.since
      ? `since ${formatDayShort(missed.since)}`
      : `from the last ${missed.days || 7} days`;
    return { title, sub: `Read ${n} bank message${n === 1 ? '' : 's'}${andMails} ${span}` };
  }
  return { title, sub: 'New bank SMS are added automatically' };
};
const formatDayShort = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
};
