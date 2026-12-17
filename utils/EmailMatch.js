/**
 * EmailMatch.js - pure. Is a bank email the same payment as something already stored (an SMS
 * capture, a manual entry, an earlier email) or already waiting in Review → Missed?
 *
 * Same amount and direction on a compatible account (card/account digits when both have them,
 * else the bank), then:
 *   certain → the same reference number; or the email has an exact time and the other row has a
 *             real time within 10 minutes; or the payee matches and the times are within 30 min.
 *             The email is not offered at all.
 *   likely  → same day otherwise. Offered unticked, saying which row it probably repeats.
 * Different reference numbers on both sides are two payments. Each row absorbs one email.
 * Also: the category last used for the same payee, so email rows start with the owner's choice.
 */
import { payeeOf } from './PayeeMatch';
import { formatDayTime, formatTime } from './DateTime';
import { formatMoney } from './Format';

const IST_MS = 330 * 60000;
const MIN = 60000;
const GENERIC = new Set(['', 'General', 'Other', 'Uncategorised', 'Uncategorized', 'UPI Transfer']);

export const normName = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

const ms = (t) => new Date(t.when ?? t.fullDate).getTime();
const istDay = (m) => Math.floor((m + IST_MS) / 86400000);
const direction = (t) =>
  t.type === 'income' ? 'in' : t.type === 'expense' ? 'out' : t.flow === 'in' ? 'in' : 'out';
const digitsOf = (t) => [t.last4, t.cardLast4].filter((d) => /^\d{4}$/.test(String(d || '')));
const hasRealTime = (t) => !!(t.smsId || t.gmailMsgId);
const refOf = (t) => {
  const r = normName(t.refNo);
  return r.length >= 6 ? r : '';
};
const bankWord = (name) => normName(name).replace(/bank|smallfinance|ltd/g, '');

/** Same card/account digits when both sides have them; otherwise the same (or an unnamed) bank. */
export const accountsCompatible = (a, b) => {
  const da = digitsOf(a);
  const db = digitsOf(b);
  if (da.length && db.length) return da.some((d) => db.includes(d));
  const x = bankWord(a.bankName || a.account);
  const y = bankWord(b.bankName || b.account);
  return !x || !y || x.includes(y) || y.includes(x);
};

/** "POORVAJ ENT" ~ "Poorvaj Enterprises"; "Bengaluru Metro" ~ "BENGALURU METRO RAIL". */
export const payeesSimilar = (a, b) => {
  const x = normName(a);
  const y = normName(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.length >= 5 && long.startsWith(short);
};

const payeeName = (t) => t.payee || t.merchant || t.counterparty || (t.title !== t.category ? t.title : '');

const sourceWord = (t) => (t.smsId ? 'SMS' : t.gmailMsgId ? 'email' : 'your entries');

/**
 * Best match for the email `c` (needs amount, type/flow, when, exactTime, last4/cardLast4, bankName,
 * refNo, payee) among `rows`, skipping ids in `used`. → { level, tx, reason } or null.
 */
export const findTwin = (c, rows = [], used = new Set()) => {
  const cMs = ms(c);
  const cRef = refOf(c);
  let best = null;
  for (const t of rows) {
    if (!t || used.has(String(t.id))) continue;
    if (c.gmailMsgId && t.gmailMsgId === c.gmailMsgId)
      return { level: 'certain', tx: t, reason: 'same email' };
    if (Math.abs(Number(t.amount) - Number(c.amount)) >= 0.005) continue;
    if (direction(t) !== direction(c)) continue;
    if (!accountsCompatible(c, t)) continue;
    const tMs = ms(t);
    if (!Number.isFinite(tMs)) continue;
    const gap = Math.abs(cMs - tMs);
    if (gap > 36 * 60 * MIN) continue;
    const tRef = refOf(t);
    let level = null;
    if (cRef && tRef) {
      if (cRef === tRef || cRef.includes(tRef) || tRef.includes(cRef)) level = 'certain';
      else continue; // two different references are two payments
    } else if (c.exactTime && hasRealTime(t) && gap <= 10 * MIN) level = 'certain';
    else if (payeesSimilar(payeeName(c), payeeName(t)) && gap <= 30 * MIN) level = 'certain';
    else if (istDay(cMs) === istDay(tMs)) level = 'likely';
    if (!level) continue;
    const rank = (level === 'certain' ? 0 : 1e12) + gap;
    if (!best || rank < best.rank) best = { level, tx: t, rank };
  }
  if (!best) return null;
  const t = best.tx;
  const when = hasRealTime(t) ? `at ${formatTime(t.fullDate)}` : `on ${formatDayTime(t.fullDate)}`;
  return {
    level: best.level,
    tx: t,
    reason: `Same as ${formatMoney(t.amount)} ${payeeOf(t)} from ${sourceWord(t)} ${when}: probably one payment`,
  };
};

/** The category last chosen for this payee (newest first), or null. */
export const categoryFromHistory = (payee, rows = []) => {
  if (!normName(payee)) return null;
  let best = null;
  for (const t of rows) {
    if (GENERIC.has(t?.category || '') || !payeesSimilar(payee, payeeName(t))) continue;
    if (!best || ms(t) > ms(best)) best = t;
  }
  return best ? best.category : null;
};
