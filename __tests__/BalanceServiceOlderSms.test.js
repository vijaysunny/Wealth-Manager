// Phase 15 D5: an SMS older than the account's latest SMS balance moves nothing.
import {
  applyCapturedToAccounts,
  planCaptured,
  isStaleCapture,
  reverseOnAccounts,
  updateOnAccounts,
  applyToAccounts,
} from '../utils/BalanceService';
import { cardOwed } from '../utils/CardMath';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

const bank = (o = {}) => ({ id: 1, name: 'Axis Bank', type: 'Bank Account', balance: 6900, ...o });
const smsTx = (o = {}) => ({
  id: 'z',
  type: 'expense',
  amount: 349,
  accountId: 1,
  account: 'Axis Bank',
  fullDate: '2026-11-27T10:00:00.000Z',
  extractedBalance: 8410,
  balanceAccountId: 1,
  ...o,
});
const sms29 = { balanceSource: 'sms', lastUpdated: '2026-11-29T09:00:00.000Z' };

test('an SMS balance sets balanceSource sms', () => {
  const [a] = applyCapturedToAccounts([bank()], [smsTx()]);
  expect(a).toMatchObject({ balance: 8410, balanceSource: 'sms', lastUpdated: '2026-11-27T10:00:00.000Z' });
});

test('an older capture after a newer SMS balance: balance unchanged, no delta, marked stale', () => {
  const accounts = [bank(sms29)];
  const plan = planCaptured(accounts, [smsTx()]);
  expect(plan.accounts[0].balance).toBe(6900);
  expect(plan.stale).toEqual(['z']);
  expect(applyCapturedToAccounts(accounts, [smsTx()])[0].balance).toBe(6900);
  // without an SMS balance too: no delta
  expect(applyCapturedToAccounts(accounts, [smsTx({ extractedBalance: undefined })])[0].balance).toBe(6900);
});

test('deleting or editing a row with balanceApplied false does not move the balance', () => {
  const accounts = [bank(sms29)];
  const row = { ...smsTx(), balanceApplied: false };
  expect(reverseOnAccounts(accounts, row)[0].balance).toBe(6900);
  expect(applyToAccounts(accounts, row)[0].balance).toBe(6900);
  expect(updateOnAccounts(accounts, row, { ...row, amount: 999 })[0].balance).toBe(6900);
});

test('a newer capture still applies its delta and overwrites the balance', () => {
  const accounts = [bank(sms29)];
  const newer = smsTx({ fullDate: '2026-11-30T10:00:00.000Z', extractedBalance: 6551 });
  const plan = planCaptured(accounts, [newer]);
  expect(plan.stale).toEqual([]);
  expect(plan.accounts[0]).toMatchObject({ balance: 6551, lastUpdated: '2026-11-30T10:00:00.000Z' });
  const noBal = planCaptured(accounts, [
    smsTx({ fullDate: '2026-11-30T10:00:00.000Z', extractedBalance: null }),
  ]);
  expect(noBal.accounts[0].balance).toBe(6551);
});

test('a lastUpdated that did not come from an SMS balance does not block', () => {
  const accounts = [bank({ lastUpdated: '2026-11-29T09:00:00.000Z' })];
  expect(isStaleCapture(accounts, smsTx())).toBe(false);
  expect(planCaptured(accounts, [smsTx({ extractedBalance: undefined })]).accounts[0].balance).toBe(6551);
});

test('manual (delta) rows are unchanged', () => {
  const accounts = [bank(sms29)];
  const manual = {
    id: 'm',
    type: 'expense',
    amount: 100,
    accountId: 1,
    fullDate: '2026-11-20T10:00:00.000Z',
  };
  expect(applyToAccounts(accounts, manual)[0].balance).toBe(6800);
});

test('unresolved, unknown account, linked transfers and bad rows are never stale', () => {
  const accounts = [bank(sms29), { id: 2, name: 'UPI Lite', type: 'Wallet', balance: 100 }];
  expect(isStaleCapture(accounts, null)).toBe(false);
  expect(isStaleCapture(accounts, smsTx({ accountUnresolved: true }))).toBe(false);
  expect(isStaleCapture(accounts, smsTx({ accountId: 99, account: 'Nope' }))).toBe(false);
  expect(isStaleCapture(accounts, smsTx({ type: 'transfer', toAccountId: 2 }))).toBe(false);
  expect(
    isStaleCapture(accounts, smsTx({ type: 'transfer', transferKind: 'wallet_topup', flow: 'out' }))
  ).toBe(true);
  expect(isStaleCapture(accounts, smsTx({ fullDate: 'garbage' }))).toBe(false);
});

describe('credit cards', () => {
  const card = (o = {}) => ({
    id: 5,
    name: 'Axis Card',
    type: 'Credit Card',
    balance: 1000,
    creditLimit: 50000,
    latestAvailable: { amount: 48000, at: '2026-11-29T09:00:00.000Z', sourceId: 'x' },
    ...o,
  });
  const cardTx = (o = {}) => ({
    id: 'c',
    type: 'expense',
    amount: 500,
    accountId: 5,
    fullDate: '2026-11-27T10:00:00.000Z',
    ...o,
  });
  test('a capture older than the latest available-limit SMS is not added again', () => {
    const plan = planCaptured([card()], [cardTx()]);
    expect(plan.accounts[0].balance).toBe(1000);
    expect(plan.stale).toEqual(['c']);
    // CardMath's owed (limit − available) doesn't count it either
    expect(cardOwed(card(), [cardTx()], new Date('2026-11-30T00:00:00Z')).owed).toBe(2000);
  });
  test('a newer card capture is added', () => {
    const plan = planCaptured([card()], [cardTx({ fullDate: '2026-11-30T10:00:00.000Z' })]);
    expect(plan.accounts[0].balance).toBe(1500);
    expect(isStaleCapture([card({ latestAvailable: null })], cardTx())).toBe(false);
  });
});
