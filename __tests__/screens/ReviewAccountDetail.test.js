// Phase 15 C2: Account found in SMS.
import React from 'react';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react-native';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@react-navigation/native', () => {
  const R = require('react');
  return { useFocusEffect: (cb) => R.useEffect(cb, [cb]) };
});
jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return { SafeAreaView: View, useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) };
});
jest.mock('../../utils/NotificationService', () => ({ sendTransactionNotification: jest.fn() }));
jest.mock('../../components/RealSmsReader', () => ({
  findSms: jest.fn(async () => ({ sender: 'XY-BANKSM', body: 'Rs 300 debited from A/c XX4417 FOUND' })),
}));
jest.setTimeout(30000);

const Storage = require('../../data/Storage').default;
const { addMany, getAll } = require('../../data/TransactionRepo');
const { showSnackbar } = require('../../utils/Snackbar');
jest.mock('../../utils/Snackbar', () => ({ showSnackbar: jest.fn() }));
const Screen = require('../../screens/ReviewAccountDetailScreen').default;
const { detailFormError } = require('../../screens/ReviewAccountDetailScreen');
const { Alert } = require('react-native');

const SIG = 'Bank Account|unknown bank|4417||';
let seq = 0;
const cap = (o = {}) => {
  seq += 1;
  return {
    id: `u${seq}`,
    smsId: `sms:U:${seq}`,
    type: 'expense',
    amount: 100 * seq,
    category: 'Food',
    merchant: `Shop ${seq}`,
    fullDate: new Date(2026, 10, 20 + seq, 19, 42).toISOString(),
    accountType: 'Bank Account',
    bankName: 'Unknown Bank',
    account: 'Unknown Bank',
    last4: '4417',
    sms: { sender: 'XY-BANKSM', body: `Rs.${100 * seq}.00 debited from A/c XX4417 BODY${seq}` },
    ...o,
  };
};
const nav = () => ({ navigate: jest.fn(), goBack: jest.fn() });
const open = async (n = nav()) => {
  render(<Screen navigation={n} route={{ params: { signature: SIG } }} />);
  await screen.findByText('Account found in SMS');
  return n;
};

beforeEach(async () => {
  seq = 0;
  showSnackbar.mockClear();
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await Storage.clear();
  await Storage.setItem('user_wealth_accounts', JSON.stringify([{ id: 'cash', name: 'Cash', type: 'Cash' }]));
  await addMany([cap(), cap(), cap({ sms: undefined })], { balanceMode: 'captured' });
});

test('unknown bank: banner, empty name required, newest first with the first SMS open', async () => {
  await open();
  expect(screen.getByText("We couldn't tell which bank this is")).toBeTruthy();
  expect(screen.getByTestId('account-name').props.value).toBe('');
  expect(screen.getByTestId('account-digits').props.value).toBe('4417');
  expect(screen.getByText('3 of 3 selected')).toBeTruthy();
  expect(screen.getByText(/Sender XY-BANKSM\. Future SMS from this sender for ••4417/)).toBeTruthy();
  expect(screen.getByTestId('add-with').props.accessibilityState.disabled).toBe(true);
  // newest (u3, no SMS) is open
  expect(screen.getByText("SMS text wasn't saved for this one")).toBeTruthy();
  expect(screen.queryByText(/BODY2/)).toBeNull();
  fireEvent.press(screen.getByRole('button', { name: 'Shop 2, show SMS' }));
  expect(screen.getByText('SMS FROM XY-BANKSM')).toBeTruthy();
  expect(screen.getByText(/BODY2/)).toBeTruthy();
});

test('untick one → Add with 2, only those move; unticked stays pending', async () => {
  const n = await open();
  fireEvent.changeText(screen.getByTestId('account-name'), 'Canara savings');
  fireEvent.press(screen.getByTestId('tick-u1'));
  expect(screen.getByText('2 of 3 selected')).toBeTruthy();
  expect(screen.getByText('Add with 2')).toBeTruthy();
  const checkbox = screen.getByTestId('tick-u1');
  expect(checkbox.props.accessibilityRole).toBe('checkbox');
  expect(checkbox.props.accessibilityState.checked).toBe(false);
  fireEvent.press(screen.getByTestId('add-with'));
  await waitFor(() => expect(n.goBack).toHaveBeenCalled());
  const rows = Object.fromEntries((await getAll()).map((r) => [r.id, r]));
  expect(rows.u1.accountUnresolved).toBe(true);
  expect(rows.u2.accountUnresolved).toBeFalsy();
  const acc = JSON.parse(await Storage.getItem('user_wealth_accounts')).find(
    (a) => a.name === 'Canara savings'
  );
  expect(rows.u3.accountId).toBe(acc.id);
});

test('Find SMS fills an old row', async () => {
  await open();
  fireEvent.press(screen.getByRole('button', { name: 'Find SMS' }));
  expect(await screen.findByText(/FOUND/)).toBeTruthy();
  expect((await getAll()).find((r) => r.id === 'u3').sms.sender).toBe('XY-BANKSM');
});

test('Not a transaction removes the row; Undo restores it', async () => {
  await open();
  fireEvent.press(screen.getByRole('button', { name: 'Not a transaction' }));
  await waitFor(() => expect(screen.getByText('2 of 2 selected')).toBeTruthy());
  expect((await getAll()).find((r) => r.id === 'u3')).toBeUndefined();
  const { action } = showSnackbar.mock.calls[0][0];
  expect(action.label).toBe('Undo');
  await act(async () => action.onPress());
  await waitFor(() => expect(screen.getByText('3 of 3 selected')).toBeTruthy());
  expect((await getAll()).find((r) => r.id === 'u3').accountUnresolved).toBe(true);
  expect(JSON.parse(await Storage.getItem('rejected_sources'))).not.toContain('sms:sms:U:3');
});

test('Not my account asks, then removes all and remembers them', async () => {
  const n = await open();
  fireEvent.press(screen.getByRole('button', { name: 'Not my account' }));
  const [title, , buttons] = Alert.alert.mock.calls[0];
  expect(title).toBe('Remove all 3 transactions from Unknown bank ••4417?');
  await act(async () => buttons.find((b) => b.text === 'Remove').onPress());
  expect(n.goBack).toHaveBeenCalled();
  expect(await getAll()).toHaveLength(0);
  expect(JSON.parse(await Storage.getItem('rejected_sources'))).toHaveLength(3);
});

test('a group already added goes back with "Already added"', async () => {
  const n = nav();
  render(<Screen navigation={n} route={{ params: { signature: 'gone' } }} />);
  await waitFor(() => expect(n.goBack).toHaveBeenCalled());
  expect(showSnackbar).toHaveBeenCalledWith({ text: 'Already added' });
});

test('a known bank is prefilled; detailFormError', async () => {
  await addMany([cap({ id: 'k1', bankName: 'Axis Bank', account: 'Axis Bank', last4: '0973' })], {
    balanceMode: 'captured',
  });
  render(<Screen navigation={nav()} route={{ params: { signature: 'Bank Account|axis bank|0973||' } }} />);
  await screen.findByText('Account found in SMS');
  expect(screen.getByTestId('account-name').props.value).toBe('Axis Bank ••0973');
  expect(screen.queryByText("We couldn't tell which bank this is")).toBeNull();
  expect(detailFormError({ name: ' ', last4: '' })).toBe('Give the account a name');
  expect(detailFormError({ name: 'x', last4: '1' })).toBe('Last digits: 2 to 6 numbers');
  expect(detailFormError({ name: 'x', last4: '' })).toBeNull();
});
