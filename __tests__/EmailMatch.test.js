import { accountsCompatible, categoryFromHistory, findTwin, payeesSimilar } from '../utils/EmailMatch';

const ist = (d, h, mi = 0) => new Date(Date.UTC(2026, 11, d, h, mi) - 330 * 60000).toISOString();
// a stored SMS capture (resolved account name, digits kept)
const sms = (over = {}) => ({
  id: 's1',
  smsId: 'sms:AX-AXISBK:1:50.00',
  amount: 50,
  type: 'expense',
  fullDate: ist(16, 18, 22),
  account: 'Axis Savings',
  bankName: 'Axis Bank',
  last4: '5678',
  merchant: 'CITY METRO RAIL',
  category: 'Transport',
  ...over,
});
// an email item as GmailTracker builds it
const mail = (over = {}) => ({
  id: 'missed_gmail_m1',
  gmailMsgId: 'm1',
  amount: 50,
  type: 'expense',
  fullDate: ist(16, 18, 23),
  exactTime: true,
  account: 'Axis Bank',
  bankName: 'Axis Bank',
  last4: '5678',
  merchant: 'City Metro',
  title: 'City Metro',
  category: 'General',
  ...over,
});

test('exact email time within 10 minutes of the SMS: certain', () => {
  expect(findTwin(mail(), [sms()])).toMatchObject({ level: 'certain', tx: { id: 's1' } });
});

test('the same reference is certain even hours apart; different references are two payments', () => {
  expect(
    findTwin(mail({ refNo: '111122223333', fullDate: ist(16, 22) }), [sms({ refNo: '111122223333' })])
  ).toMatchObject({ level: 'certain' });
  expect(findTwin(mail({ refNo: '111122223333' }), [sms({ refNo: '999988887777' })])).toBeNull();
});

test('date-only email: payee match within 30 minutes is certain, otherwise same day is likely', () => {
  const sbi = { exactTime: false, last4: '2468', cardLast4: '2468', bankName: 'SBI', account: 'SBI' };
  const stored = sms({
    last4: '2468',
    cardLast4: '2468',
    account: 'SBI Card',
    bankName: 'SBI',
    merchant: 'MOBILERECHARGE',
  });
  expect(
    findTwin(mail({ ...sbi, merchant: 'MOBILERECHARGE', fullDate: ist(16, 18, 40) }), [stored]).level
  ).toBe('certain');
  const likely = findTwin(mail({ ...sbi, merchant: 'Somewhere else', fullDate: ist(16, 12) }), [stored]);
  expect(likely.level).toBe('likely');
  expect(likely.reason).toMatch(
    /^Same as ₹50(\.00)? MOBILERECHARGE from SMS at \d+:\d\d [ap]m: probably one payment$/
  );
});

test('other day, other amount, other direction, other card: no match', () => {
  expect(findTwin(mail({ fullDate: ist(14, 18) }), [sms()])).toBeNull();
  expect(findTwin(mail({ amount: 51 }), [sms()])).toBeNull();
  expect(findTwin(mail({ type: 'income' }), [sms()])).toBeNull();
  expect(findTwin(mail({ last4: '0000' }), [sms()])).toBeNull();
});

test('a transfer out (card bill, self transfer) matches an email debit', () => {
  expect(findTwin(mail(), [sms({ type: 'transfer', flow: 'out', merchant: null })])).toMatchObject({
    level: 'certain',
  });
});

test('each stored row absorbs one email; two ₹50 emails need two rows', () => {
  const used = new Set();
  const first = findTwin(mail(), [sms()], used);
  used.add(first.tx.id);
  expect(findTwin(mail({ id: 'missed_gmail_m2', gmailMsgId: 'm2' }), [sms()], used)).toBeNull();
});

test('accountsCompatible: digits first, then bank names', () => {
  expect(accountsCompatible({ last4: '5678' }, { cardLast4: '5678' })).toBe(true);
  expect(accountsCompatible({ last4: '5678' }, { last4: '1111' })).toBe(false);
  expect(accountsCompatible({ bankName: 'Axis Bank' }, { account: 'Axis Savings' })).toBe(true);
  expect(accountsCompatible({ bankName: 'Equitas Small Finance Bank' }, { bankName: 'Axis Bank' })).toBe(
    false
  );
  expect(accountsCompatible({ bankName: 'Axis Bank' }, { account: '' })).toBe(true);
});

test('payeesSimilar handles bank truncation', () => {
  expect(payeesSimilar('POORVAJ ENT', 'Poorvaj Enterprises')).toBe(true);
  expect(payeesSimilar('City Metro', 'CITY METRO RAIL')).toBe(true);
  expect(payeesSimilar('ABC', 'ABCD STORES')).toBe(false); // too short to trust
  expect(payeesSimilar('', 'x')).toBe(false);
});

test('categoryFromHistory: newest non-generic category for the same payee', () => {
  const rows = [
    sms({ id: 'a', merchant: 'TEA STALL ENTERPRISES', category: 'Food', fullDate: ist(1, 9) }),
    sms({ id: 'b', merchant: 'Tea Stall Ent', category: 'Groceries', fullDate: ist(5, 9) }),
    sms({ id: 'c', merchant: 'TEA STALL ENT', category: 'General', fullDate: ist(9, 9) }),
  ];
  expect(categoryFromHistory('TEA STALL ENT', rows)).toBe('Groceries');
  expect(categoryFromHistory('Unknown', rows)).toBeNull();
  expect(categoryFromHistory('', rows)).toBeNull();
});
