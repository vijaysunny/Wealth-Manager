/**
 * EmailParsers.js - pure. Reads bank alert emails (text from GmailMime.extractEmailText).
 * Banks no longer SMS transactions under ₹500, but they still email them.
 *
 * parseBankEmail({ text, receivedAt, from }) → null or
 *   { template, amount, type, payee, bankName, accountType, last4, cardLast4, refNo, channel,
 *     channelMode, counterparty, balance, availableLimit, transferCandidate, when, exactTime }
 * `when` is the transaction time (ms). Emails that give only a date use the email's arrival time
 * when it is the same day (alerts arrive within minutes), else noon IST; exactTime is then false.
 * Field names match parseTransactionText so CaptureMapper and account resolution work unchanged.
 */
import { parseTransactionText } from './TransactionParser';

const IST_MS = 330 * 60000; // the banks print IST
const MONEY = String.raw`(?:INR|Rs\.?|₹)\s*([\d,]+(?:\.\d{1,2})?)`;
const num = (s) => parseFloat(String(s).replace(/,/g, ''));
const year = (y) => (String(y).length === 2 ? 2000 + Number(y) : Number(y));
const istMs = (y, mo, d, h = 12, mi = 0, s = 0) => Date.UTC(y, mo - 1, d, h, mi, s) - IST_MS;
const sameIstDay = (ms, y, mo, d) => {
  const x = new Date(ms + IST_MS);
  return x.getUTCFullYear() === y && x.getUTCMonth() === mo - 1 && x.getUTCDate() === d;
};
const valid = (y, mo, d) => mo >= 1 && mo <= 12 && d >= 1 && d <= 31 && y >= 2000;
const clean = (s) =>
  String(s || '')
    .replace(/\s+/g, ' ')
    .trim();

/** "17-12-2026, 16:16:53" / "16-12-26, 18:22:54" → exact IST time. */
const dateTime = (text) => {
  const m = text.match(
    /Date\s*&\s*Time[\s:]*(\d{1,2})[-/](\d{1,2})[-/](\d{2,4}),?\s*(\d{1,2}):(\d{2})(?::(\d{2}))?/i
  );
  if (!m) return null;
  const [d, mo, y] = [Number(m[1]), Number(m[2]), year(m[3])];
  if (!valid(y, mo, d)) return null;
  return { when: istMs(y, mo, d, Number(m[4]), Number(m[5]), Number(m[6] || 0)), exactTime: true };
};

/** A date without time: the email's arrival time when it is that day, else noon IST. */
const dayOnly = (d, mo, yy, receivedAt) => {
  const [dd, mm, y] = [Number(d), Number(mo), year(yy)];
  if (!valid(y, mm, dd)) return null;
  const when = receivedAt && sameIstDay(receivedAt, y, mm, dd) ? receivedAt : istMs(y, mm, dd);
  return { when, exactTime: false };
};

/** "UPI/P2M/223015263083/Bengaluru Metro", "NEFT/N123456/ACME LTD" → channel, mode, ref, payee. */
export const parseTxInfo = (info = '') => {
  const parts = clean(info)
    .split('/')
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.length) return { channel: null, channelMode: null, refNo: null, payee: null };
  const channel = /^[A-Z]{3,5}$/i.test(parts[0]) ? parts[0].toUpperCase() : null;
  const mode = parts.find((p) => /^P2[AMP]$/i.test(p));
  const ref = parts.find((p) => /^[A-Z]{0,4}\d{6,}$/i.test(p));
  const named = parts.filter((p) => p !== parts[0] || !channel).filter((p) => p !== mode && p !== ref);
  return {
    channel,
    channelMode: mode ? mode.toUpperCase() : null,
    refNo: ref || null,
    payee: named.length ? named[named.length - 1] : null,
  };
};

// ── Templates (one per email layout) ──────────────────────────────────────

const axisCard = (text) => {
  if (!/Axis Bank Credit Card Transaction/i.test(text)) return null;
  const amount = text.match(new RegExp(`Transaction Amount[\\s:]*${MONEY}`, 'i'));
  const time = dateTime(text);
  if (!amount || !time) return null;
  const merchant = text.match(/Merchant Name[\s:]*(.+?)\s*(?:\n|Axis Bank Credit Card No|$)/i);
  const card = text.match(/Credit Card No\.?[\s:]*[X*x]*(\d{4})/i);
  const limit = text.match(new RegExp(`Available Limit\\*?[\\s:]*${MONEY}`, 'i'));
  return {
    template: 'axis_card',
    amount: num(amount[1]),
    type: /\b(refund|reversal|reversed)\b/i.test(text) ? 'income' : 'expense',
    payee: merchant ? clean(merchant[1]) : null,
    bankName: 'Axis Bank',
    accountType: 'Credit Card',
    last4: card ? card[1] : null,
    cardLast4: card ? card[1] : null,
    availableLimit: limit ? num(limit[1]) : null,
    ...time,
  };
};

// The account alert never names the bank in its body: known by the sender or its layout.
const axisAccount = (text, _receivedAt, from = '') => {
  const amount = text.match(new RegExp(`Amount (Debited|Credited)[\\s:]*${MONEY}`, 'i'));
  if (!amount || !(/axis/i.test(from) || /Here's the summary of your transaction/i.test(text))) return null;
  const time = dateTime(text);
  if (!time) return null;
  const account = text.match(/Account Number[\s:]*[X*x]*(\d{4})/i);
  const info = text.match(/Transaction Info[\s:]*(.+?)\s*(?:\n|If this transaction|$)/i);
  const parsed = parseTxInfo(info ? info[1] : '');
  const debit = /debited/i.test(amount[1]);
  return {
    template: 'axis_account',
    amount: num(amount[2]),
    type: debit ? 'expense' : 'income',
    payee: parsed.payee,
    bankName: 'Axis Bank',
    accountType: 'Bank Account',
    last4: account ? account[1] : null,
    cardLast4: null,
    refNo: parsed.refNo,
    channel: parsed.channel,
    channelMode: parsed.channelMode,
    counterparty: parsed.channelMode === 'P2M' ? null : parsed.payee,
    transferCandidate:
      debit && ['UPI', 'IMPS', 'NEFT', 'RTGS'].includes(parsed.channel) && parsed.channelMode !== 'P2M',
    ...time,
  };
};

const sbiCard = (text, receivedAt) => {
  const m = text.match(
    new RegExp(
      `${MONEY}\\s+spent on your SBI Credit Card ending(?: with)?\\s*(\\d{4})\\s+at\\s+(.+?)\\s+on\\s+(\\d{1,2})/(\\d{1,2})/(\\d{2,4})`,
      'i'
    )
  );
  if (!m) return null;
  const time = dayOnly(m[4], m[5], m[6], receivedAt);
  if (!time) return null;
  return {
    template: 'sbi_card',
    amount: num(m[1]),
    type: 'expense',
    payee: clean(m[3]),
    bankName: 'SBI',
    accountType: 'Credit Card',
    last4: m[2],
    cardLast4: m[2],
    ...time,
  };
};

const equitas = (text, receivedAt) => {
  const m = text.match(
    new RegExp(
      `amount of ${MONEY} has been (debited|credited) (?:from|to) (?:your )?(?:account|a/c)\\s*(?:#|no\\.?)?\\s*[X*x]*(\\d{4})`,
      'i'
    )
  );
  if (!m) return null;
  const date = text.match(/\bon (\d{1,2})-(\d{1,2})-(\d{2,4})\b/i);
  const time = date ? dayOnly(date[1], date[2], date[3], receivedAt) : null;
  if (!time) return null;
  const ref = text.match(/UPI REF(?:ERENCE)? NO\.?\s*(\d{6,})/i);
  const party = text.match(/\b(P2[AMP])-([^-\n]+?)-/i);
  const balance = text.match(new RegExp(`available balance is ${MONEY}`, 'i'));
  const debit = /debited/i.test(m[2]);
  const mode = party ? party[1].toUpperCase() : null;
  return {
    template: 'equitas',
    amount: num(m[1]),
    type: debit ? 'expense' : 'income',
    payee: party ? clean(party[2]) : null,
    bankName: 'Equitas Small Finance Bank',
    accountType: 'Bank Account',
    last4: m[3],
    cardLast4: null,
    refNo: ref ? ref[1] : null,
    channel: ref ? 'UPI' : null,
    channelMode: mode,
    counterparty: mode === 'P2M' ? null : party ? clean(party[2]) : null,
    balance: balance ? num(balance[1]) : null,
    transferCandidate: debit && !!ref && mode !== 'P2M',
    ...time,
  };
};

const TEMPLATES = [axisCard, axisAccount, sbiCard, equitas];

/** Any other bank email: the SMS parser on the text, timed by the email's arrival. */
const fallback = (text, receivedAt) => {
  const p = parseTransactionText(text.slice(0, 2000), { bankFallback: 'Bank' });
  if (!p || !receivedAt) return null;
  return {
    template: 'generic',
    amount: p.amount,
    type: p.type,
    payee: p.merchant || p.counterparty || null,
    bankName: p.bankName,
    accountType: p.accountType,
    last4: p.last4,
    cardLast4: p.cardLast4,
    refNo: p.refNo,
    channel: p.channel,
    channelMode: p.channelMode,
    counterparty: p.counterparty,
    balance: p.balance,
    availableLimit: p.availableLimit,
    transferCandidate: p.transferCandidate,
    walletEvent: p.walletEvent,
    kind: p.kind,
    flow: p.flow,
    when: receivedAt,
    exactTime: false,
  };
};

export const parseBankEmail = ({ text, receivedAt = null, from = '' } = {}) => {
  const body = String(text || '');
  if (!body.trim()) return null;
  for (const template of TEMPLATES) {
    const r = template(body, receivedAt, from);
    if (r && r.amount > 0) return r;
  }
  return fallback(body, receivedAt);
};

/** The part of the email worth keeping with the transaction (no greetings or footers). */
export const emailExcerpt = (text, max = 600) => {
  const body = clean(text)
    .replace(
      /^.*?(?=Here's the summary|This is to inform you|Please note that|Transaction Amount|Amount (?:Debited|Credited))/i,
      ''
    )
    .replace(
      /\s*(?:If this transaction was not|Trxn\. not done by you|In case this transaction was not|Safe Banking Tip)[\s\S]*$/i,
      ''
    );
  return body.slice(0, max);
};
