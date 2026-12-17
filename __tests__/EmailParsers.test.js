import fs from 'fs';
import path from 'path';
import { emailExcerpt, parseBankEmail, parseTxInfo } from '../utils/EmailParsers';

// Real alert layouts with the name, digits, merchants and references changed.
const sample = (name) => fs.readFileSync(path.join(__dirname, '../__fixtures__/emails', name), 'utf8');
const ist = (y, mo, d, h = 12, mi = 0, s = 0) => Date.UTC(y, mo - 1, d, h, mi, s) - 330 * 60000;

test('Axis credit card: amount, merchant, card, exact IST time, limit', () => {
  expect(parseBankEmail({ text: sample('axis-card.txt') })).toMatchObject({
    template: 'axis_card',
    amount: 10,
    type: 'expense',
    payee: 'TEA STALL ENT',
    bankName: 'Axis Bank',
    accountType: 'Credit Card',
    last4: '4321',
    cardLast4: '4321',
    availableLimit: 72319.49,
    when: ist(2026, 12, 17, 16, 16, 53),
    exactTime: true,
  });
});

test('Axis account debit: UPI info gives payee, mode and reference', () => {
  expect(parseBankEmail({ text: sample('axis-account-debit.txt') })).toMatchObject({
    template: 'axis_account',
    amount: 50,
    type: 'expense',
    payee: 'City Metro',
    accountType: 'Bank Account',
    last4: '5678',
    refNo: '111122223333',
    channel: 'UPI',
    channelMode: 'P2M',
    counterparty: null,
    transferCandidate: false,
    when: ist(2026, 12, 16, 18, 22, 54),
    exactTime: true,
  });
});

test('Axis account credit and a person payment', () => {
  const text = sample('axis-account-debit.txt')
    .replace('Amount Debited', 'Amount Credited')
    .replace('UPI/P2M/111122223333/City Metro', 'UPI/P2A/999988887777/RAVI K');
  expect(parseBankEmail({ text })).toMatchObject({
    type: 'income',
    payee: 'RAVI K',
    counterparty: 'RAVI K',
    channelMode: 'P2A',
    transferCandidate: false,
  });
  const sent = sample('axis-account-debit.txt').replace(
    'UPI/P2M/111122223333/City Metro',
    'IMPS/P2A/999988887777/RAVI K'
  );
  expect(parseBankEmail({ text: sent })).toMatchObject({ transferCandidate: true, channel: 'IMPS' });
});

test('SBI card: date only, timed by the email when it arrived that day', () => {
  const arrived = ist(2026, 12, 16, 21, 5);
  expect(parseBankEmail({ text: sample('sbi-card.txt'), receivedAt: arrived })).toMatchObject({
    template: 'sbi_card',
    amount: 1307.96,
    payee: 'MOBILERECHARGE',
    bankName: 'SBI',
    accountType: 'Credit Card',
    cardLast4: '2468',
    when: arrived,
    exactTime: false,
  });
  // arrived the next day: noon IST of the stated day
  expect(parseBankEmail({ text: sample('sbi-card.txt'), receivedAt: ist(2026, 12, 17, 9) }).when).toBe(
    ist(2026, 12, 16)
  );
});

test('Equitas debit: account digits, UPI reference, person, balance', () => {
  expect(
    parseBankEmail({ text: sample('equitas-debit.txt'), receivedAt: ist(2026, 12, 1, 10, 30) })
  ).toMatchObject({
    template: 'equitas',
    amount: 20,
    type: 'expense',
    payee: 'A B C',
    bankName: 'Equitas Small Finance Bank',
    last4: '1357',
    refNo: '444455556666',
    channel: 'UPI',
    channelMode: 'P2P',
    balance: 230,
    transferCandidate: true,
    when: ist(2026, 12, 1, 10, 30),
  });
});

test('HTML-flattened text (labels and values on one line) still reads', () => {
  const flat = sample('axis-card.txt').replace(/\n\s*/g, '   ');
  expect(parseBankEmail({ text: flat })).toMatchObject({ amount: 10, payee: 'TEA STALL ENT', last4: '4321' });
});

test('promotions and empty mails are not transactions', () => {
  expect(parseBankEmail({ text: '' })).toBeNull();
  expect(
    parseBankEmail({
      text: 'Exclusive offer! Convert purchases of ₹200 and above into EMIs. Apply now.',
      receivedAt: Date.now(),
    })
  ).toBeNull();
});

test('another bank falls back to the SMS parser, timed by arrival', () => {
  const at = ist(2026, 12, 10, 9, 15);
  expect(
    parseBankEmail({
      text: 'Rs.250.00 debited from HDFC Bank A/c XX9999 to VPA shop@upi on 10-12-26.',
      receivedAt: at,
    })
  ).toMatchObject({ template: 'generic', amount: 250, type: 'expense', when: at, exactTime: false });
});

test('parseTxInfo', () => {
  expect(parseTxInfo('NEFT/N123456789/ACME LTD')).toMatchObject({
    channel: 'NEFT',
    refNo: 'N123456789',
    payee: 'ACME LTD',
  });
  expect(parseTxInfo('')).toMatchObject({ payee: null });
});

test('the excerpt keeps the transaction, not greetings or footers', () => {
  const e = emailExcerpt(sample('sbi-card.txt'));
  expect(e).toMatch(/^This is to inform you that, Rs\.1,307\.96 spent/);
  expect(e).not.toMatch(/Safe Banking|Trxn\. not done/);
  expect(emailExcerpt(sample('axis-card.txt'))).not.toMatch(/Dear|SMS BLOCK/);
});
