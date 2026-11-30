// Phase 15 C4: Review → View details adds only the ticked captures to the account the owner named.
import Storage from '../data/Storage';
import { addMany, getAll } from '../data/TransactionRepo';
import { resolveCaptureGroup, rejectCaptures, discoveredAccounts } from '../utils/FeatureService';
import { senderKey, senderAccountFor, rememberSender } from '../utils/AccountResolver';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('../utils/NotificationService', () => ({ sendTransactionNotification: jest.fn() }));

let n = 0;
const cap = (o = {}) => {
  n += 1;
  return {
    id: `c${n}`,
    smsId: `sms:X:${n}`,
    type: 'expense',
    amount: 100 * n,
    category: 'Food',
    account: 'Unknown Bank',
    bankName: 'Unknown Bank',
    accountType: 'Bank Account',
    last4: '4417',
    fullDate: new Date(Date.UTC(2026, 10, 20, 4, n)).toISOString(),
    sms: { sender: 'VM-XYZBNK-S', body: `Rs ${100 * n} debited from A/c XX4417` },
    ...o,
  };
};
const accounts = async () => JSON.parse(await Storage.getItem('user_wealth_accounts'));
const rows = async () => Object.fromEntries((await getAll()).map((r) => [r.id, r]));

beforeEach(async () => {
  n = 0;
  await Storage.clear();
  await Storage.setItem(
    'user_wealth_accounts',
    JSON.stringify([{ id: 'cash', name: 'Cash', type: 'Cash', balance: 0 }])
  );
  await addMany([cap(), cap(), cap({ extractedBalance: 5000 })], { balanceMode: 'captured' });
});

test('only ticked rows move to the named account; unticked stay pending in the group', async () => {
  const [g] = await discoveredAccounts();
  expect(g.count).toBe(3);
  const r = await resolveCaptureGroup(g.signature, {
    name: 'XYZ Savings',
    type: 'Bank Account',
    last4: '4417',
    txIds: ['c1', 'c3'],
  });
  expect(r.resolved).toBe(2);
  const acc = (await accounts()).find((a) => a.id === r.accountId);
  expect(acc).toMatchObject({ name: 'XYZ Savings', type: 'Bank Account', last4: '4417', balance: 5000 });
  expect(acc.bankName).toBeUndefined(); // unknown bank isn't stored as a name
  const all = await rows();
  expect(all.c1).toMatchObject({ accountId: r.accountId, reviewStatus: 'confirmed' });
  expect(all.c3.accountId).toBe(r.accountId);
  expect(all.c2).toMatchObject({ accountUnresolved: true, reviewStatus: 'pending' });
  const [left] = await discoveredAccounts();
  expect(left.txIds).toEqual(['c2']);
  // the sender is remembered: the next SMS from it with these digits goes to the account
  expect(JSON.parse(await Storage.getItem('sender_accounts'))).toEqual([
    { sender: 'XYZBNK', last4: '4417', accountId: r.accountId },
  ]);
  await addMany([cap({ id: 'next', sms: { sender: 'AX-XYZBNK', body: 'x' } })], { balanceMode: 'captured' });
  expect((await rows()).next).toMatchObject({ accountId: r.accountId });
  expect((await rows()).next.accountUnresolved).toBeFalsy();
});

test('ids from another group, no ids or no name throw; nothing changes', async () => {
  await addMany([cap({ bankName: 'HDFC Bank', account: 'HDFC Bank', last4: '1111', id: 'h1' })], {
    balanceMode: 'captured',
  });
  const groups = await discoveredAccounts();
  const g = groups.find((x) => x.txIds.includes('c1'));
  await expect(resolveCaptureGroup(g.signature, { name: 'X', txIds: ['c1', 'h1'] })).rejects.toThrow(
    'These transactions changed, reopen the list'
  );
  await expect(resolveCaptureGroup(g.signature, { name: 'X', txIds: [] })).rejects.toThrow(/changed/);
  await expect(resolveCaptureGroup('gone', { name: 'X', txIds: ['c1'] })).rejects.toThrow(/changed/);
  await expect(resolveCaptureGroup(g.signature, { name: '  ', txIds: ['c1'] })).rejects.toThrow(
    'Give the account a name'
  );
  expect((await accounts()).length).toBe(1);
});

test('a known bank keeps its bankName; type falls back to the suggestion; digits from the rows', async () => {
  await Storage.clear();
  await Storage.setItem('user_wealth_accounts', '[]');
  await addMany(
    [cap({ id: 'a1', bankName: 'Axis Bank', account: 'Axis Bank', last4: '0973', sms: undefined })],
    {
      balanceMode: 'captured',
    }
  );
  const [g] = await discoveredAccounts();
  const r = await resolveCaptureGroup(g.signature, {
    name: 'Axis ••0973',
    type: 'Nonsense',
    last4: '',
    txIds: ['a1'],
  });
  expect((await accounts()).find((a) => a.id === r.accountId)).toMatchObject({
    bankName: 'Axis Bank',
    type: 'Bank Account',
    last4: '0973',
  });
  expect(await Storage.getItem('sender_accounts')).toBeNull(); // no SMS text, no sender
});

test('other new-account captures that now match follow, except unticked rows of this group', async () => {
  await Storage.clear();
  await Storage.setItem('user_wealth_accounts', '[]');
  await addMany(
    [
      cap({ id: 'd1', bankName: 'Axis Bank', account: 'Axis Bank', last4: '0973' }),
      cap({ id: 'd2', bankName: 'Axis Bank', account: 'Axis Bank', last4: '0973' }),
      cap({ id: 'nd', bankName: 'Axis Bank', account: 'Axis Bank', last4: null }),
      cap({ id: 'h', bankName: 'HDFC Bank', account: 'HDFC Bank', last4: '2222' }),
    ],
    { balanceMode: 'captured' }
  );
  const g = (await discoveredAccounts()).find((x) => x.txIds.includes('d1'));
  // 'nd' (no digits) folds into this group, so it stays when unticked
  const r = await resolveCaptureGroup(g.signature, {
    name: 'Axis',
    type: 'Bank Account',
    last4: '0973',
    txIds: ['d1'],
  });
  const all = await rows();
  expect(all.d1.accountId).toBe(r.accountId);
  expect(all.d2.accountUnresolved).toBe(true);
  expect(all.h.accountUnresolved).toBe(true);
});

test('rejectCaptures removes all in one call and remembers their sources', async () => {
  await rejectCaptures(['c1', 'c2', 'missing']);
  const all = await rows();
  expect(all.c1).toBeUndefined();
  expect(all.c2).toBeUndefined();
  expect(all.c3).toBeTruthy();
  expect(JSON.parse(await Storage.getItem('rejected_sources'))).toEqual(
    expect.arrayContaining(['sms:sms:X:1', 'sms:sms:X:2'].map((s) => expect.stringContaining('X:')))
  );
  await rejectCaptures();
});

test('senderKey / senderAccountFor / rememberSender', () => {
  expect(senderKey('VM-AXISBK-S')).toBe('AXISBK');
  expect(senderKey('AX-AXISBK')).toBe('AXISBK');
  expect(senderKey('AXISBK')).toBe('AXISBK');
  expect(senderKey('+919876543210')).toBe('919876543210');
  expect(senderKey(null)).toBe('');
  const accs = [{ id: 'a' }];
  const list = rememberSender([], { sender: 'JD-XYZ-T', last4: 4417, accountId: 'a' });
  expect(list).toEqual([{ sender: 'XYZ', last4: '4417', accountId: 'a' }]);
  expect(rememberSender(list, { sender: 'XYZ', last4: '4417', accountId: 'b' })).toEqual([
    { sender: 'XYZ', last4: '4417', accountId: 'b' },
  ]);
  expect(rememberSender(undefined, { sender: '', last4: '1' })).toEqual([]);
  expect(rememberSender(list, { sender: 'X', last4: null })).toBe(list);
  expect(senderAccountFor(list, accs, { last4: '4417', sms: { sender: 'AX-XYZ' } })).toEqual({ id: 'a' });
  expect(senderAccountFor(list, accs, { last4: '9999', sms: { sender: 'AX-XYZ' } })).toBeNull();
  expect(senderAccountFor(list, [], { last4: '4417', sms: { sender: 'AX-XYZ' } })).toBeNull();
  expect(senderAccountFor(null, accs, { last4: '4417', sms: { sender: 'AX-XYZ' } })).toBeNull();
  expect(senderAccountFor(list, accs, { last4: '4417' })).toBeNull();
});
