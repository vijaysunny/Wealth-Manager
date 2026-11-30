// Phase 15 A2: Add expense / Add income (one screen).
import React from 'react';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import Storage from '../../data/Storage';
import { addMany, getAll } from '../../data/TransactionRepo';
import AddTransactionScreen, { ExpenseRoute, IncomeRoute } from '../../screens/AddTransactionScreen';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@react-native-community/datetimepicker', () => (props) => {
  global.mockPicker = props;
  return null;
});
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  useFocusEffect: (cb) => require('react').useEffect(cb, [cb]),
}));
jest.mock('../../utils/AttachmentPickers', () => ({
  pickFromCamera: jest.fn(async () => null),
  pickAnyFile: jest.fn(async () => ({
    uri: 'file:///cache/r.pdf',
    name: 'r.pdf',
    mime: 'application/pdf',
    size: 9,
  })),
}));
jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: 'file:///doc/',
  makeDirectoryAsync: jest.fn(async () => {}),
  copyAsync: jest.fn(async () => {}),
  deleteAsync: jest.fn(async () => {}),
  getInfoAsync: jest.fn(async () => ({ exists: true, size: 1 })),
}));
jest.setTimeout(30000);

const nav = () => ({ goBack: jest.fn(), setParams: jest.fn(), navigate: jest.fn() });
const ACCOUNTS = [
  { id: 'axis', name: 'Axis Bank', type: 'Bank Account', last4: '0973', balance: 1000 },
  { id: 'lite', name: 'UPI Lite', type: 'Wallet', balance: 200 },
  { id: 'mf', name: 'Fund', type: 'Mutual Fund', balance: 5 },
];
beforeEach(async () => {
  await Storage.clear?.();
  await Storage.setItem('user_wealth_accounts', JSON.stringify(ACCOUNTS));
  await Storage.removeItem('last_manual_account');
});
const saved = async () => (await getAll()).filter((x) => String(x.id).startsWith('manual_'));

test('expense: payee, account, category, picked time, tags and note are saved', async () => {
  const n = nav();
  render(<ExpenseRoute navigation={n} route={{ params: {} }} />);
  expect(await screen.findByText('Add expense')).toBeTruthy();
  expect(screen.queryByText('Fund')).toBeNull(); // not a spending account
  fireEvent.changeText(screen.getByTestId('amount-input'), '349');
  fireEvent.changeText(screen.getByTestId('payee-input'), 'Swiggy');
  fireEvent.press(screen.getByRole('button', { name: 'UPI Lite' }));
  fireEvent.press(screen.getByRole('button', { name: 'Transport' }));
  // yesterday 9:30 am
  const y = new Date();
  y.setDate(y.getDate() - 1);
  fireEvent.press(screen.getByTestId('when-date'));
  expect(global.mockPicker.mode).toBe('date');
  act(() => global.mockPicker.onChange({}, y));
  fireEvent.press(screen.getByTestId('when-time'));
  expect(global.mockPicker.mode).toBe('time');
  act(() => global.mockPicker.onChange({}, new Date(2020, 0, 1, 9, 30)));
  expect(screen.getByText('9:30 am')).toBeTruthy();
  fireEvent.changeText(screen.getByLabelText('Add a tag'), 'office team-lunch');
  fireEvent.changeText(screen.getByTestId('note-input'), 'Lunch with the team');
  fireEvent.press(screen.getByText('Save expense'));
  await waitFor(() => expect(n.goBack).toHaveBeenCalled());
  const [tx] = await saved();
  expect(tx).toMatchObject({
    type: 'expense',
    amount: 349,
    merchant: 'Swiggy',
    title: 'Swiggy',
    nameSource: 'user',
    category: 'Transport',
    categorySource: 'user',
    accountId: 'lite',
    tags: ['office', 'team-lunch'],
    note: 'Lunch with the team',
    source: 'manual',
    excludeFromReports: false,
  });
  const d = new Date(tx.fullDate);
  expect([d.getDate(), d.getHours(), d.getMinutes()]).toEqual([y.getDate(), 9, 30]);
  expect(await Storage.getItem('last_manual_account')).toBe('lite');
});

test('income: Received from is stored as counterparty; Income route opens income', async () => {
  const n = nav();
  render(<IncomeRoute navigation={n} route={{ params: {} }} />);
  expect(await screen.findByText('Add income')).toBeTruthy();
  expect(screen.getByLabelText('Received from')).toBeTruthy();
  fireEvent.changeText(screen.getByTestId('amount-input'), '50000');
  fireEvent.changeText(screen.getByTestId('payee-input'), 'Acme');
  fireEvent.press(screen.getByText('Save income'));
  await waitFor(() => expect(n.goBack).toHaveBeenCalled());
  const [tx] = await saved();
  expect(tx).toMatchObject({ type: 'income', counterparty: 'Acme', category: 'Salary', accountId: 'axis' });
  expect(tx.merchant).toBeUndefined();
});

test('switching type keeps amount, date, tags and note; resets category', async () => {
  render(<AddTransactionScreen navigation={nav()} route={{ params: { type: 'expense' } }} />);
  await screen.findByText('Add expense');
  fireEvent.changeText(screen.getByTestId('amount-input'), '12');
  fireEvent.changeText(screen.getByLabelText('Add a tag'), 'keep ');
  fireEvent.changeText(screen.getByTestId('note-input'), 'n');
  fireEvent.press(screen.getByRole('button', { name: 'Bills' }));
  fireEvent.press(screen.getByRole('tab', { name: 'Income' }));
  expect(screen.getByText('Add income')).toBeTruthy();
  expect(screen.getByTestId('amount-input').props.value).toBe('12');
  expect(screen.getByText('#keep')).toBeTruthy();
  expect(screen.getByTestId('note-input').props.value).toBe('n');
  expect(screen.getByRole('button', { name: 'Salary' }).props.accessibilityState.selected).toBe(true);
  expect(screen.queryByRole('button', { name: 'Bills' })).toBeNull();
});

test('a time later than now shows the error and disables Save; missing amount is shown inline', async () => {
  const n = nav();
  render(<ExpenseRoute navigation={n} route={{ params: {} }} />);
  await screen.findByText('Add expense');
  fireEvent.press(screen.getByText('Save expense'));
  expect(await screen.findByText('Enter an amount more than 0')).toBeTruthy();
  fireEvent.changeText(screen.getByTestId('amount-input'), '5');
  fireEvent.press(screen.getByTestId('when-time'));
  const later = new Date(Date.now() + 2 * 3600e3);
  if (later.getDate() === new Date().getDate()) {
    act(() => global.mockPicker.onChange({}, later));
    expect(screen.getByText("Can't be later than now")).toBeTruthy();
    expect(screen.getByTestId('save-tx').props.accessibilityState.disabled).toBe(true);
  } else {
    act(() => global.mockPicker.onChange({}, undefined));
  }
  expect(n.goBack).not.toHaveBeenCalled();
});

test('picking a known payee preselects its rule category and tags', async () => {
  await addMany(
    [
      {
        id: 's1',
        type: 'expense',
        amount: 5,
        merchant: 'Swiggy',
        category: 'Food',
        fullDate: '2026-11-01T10:00:00Z',
      },
      {
        id: 's2',
        type: 'expense',
        amount: 6,
        merchant: 'Swiggy',
        category: 'Food',
        fullDate: '2026-11-02T10:00:00Z',
      },
    ],
    { dedup: false }
  );
  await Storage.setItem(
    'category_rules',
    JSON.stringify([{ id: 'r', kind: 'payee', payeeKey: 'swiggy', category: 'Bills', tagsAdd: ['office'] }])
  );
  render(<ExpenseRoute navigation={nav()} route={{ params: {} }} />);
  await screen.findByText('Add expense');
  const input = screen.getByTestId('payee-input');
  fireEvent(input, 'focus');
  fireEvent.changeText(input, 'swi');
  fireEvent.press(await screen.findByRole('button', { name: 'Use Swiggy' }));
  expect(input.props.value).toBe('Swiggy');
  expect(screen.getByRole('button', { name: 'Bills' }).props.accessibilityState.selected).toBe(true);
  expect(screen.getByText('#office')).toBeTruthy();
});

test('prefill fills amount, category, date and account; files can be attached and removed', async () => {
  const n = nav();
  render(
    <ExpenseRoute
      navigation={n}
      route={{
        params: {
          prefill: {
            amount: '80',
            category: 'Shopping',
            accountName: 'upi lite',
            date: '2026-11-20T08:15:00.000Z',
            payee: 'Shop',
          },
        },
      }}
    />
  );
  await waitFor(() => expect(screen.getByTestId('amount-input').props.value).toBe('80'));
  expect(n.setParams).toHaveBeenCalledWith({ prefill: null });
  expect(screen.getByRole('button', { name: 'UPI Lite' }).props.accessibilityState.selected).toBe(true);
  expect(screen.getByRole('button', { name: 'Shopping' }).props.accessibilityState.selected).toBe(true);
  fireEvent.press(screen.getByText('Attach a file'));
  expect(await screen.findByText('r.pdf')).toBeTruthy();
  fireEvent.press(screen.getByRole('button', { name: 'Remove r.pdf' }));
  expect(screen.queryByText('r.pdf')).toBeNull();
  fireEvent.press(screen.getByText('Attach a file'));
  await screen.findByText('r.pdf');
  fireEvent.press(screen.getByText('Save expense'));
  await waitFor(() => expect(n.goBack).toHaveBeenCalled());
  const [tx] = await saved();
  expect(tx.merchant).toBe('Shop');
  expect(tx.fullDate).toBe('2026-11-20T08:15:00.000Z');
  expect(tx.attachments).toHaveLength(1);
});

test('All categories opens the full list', async () => {
  await Storage.setItem(
    'user_categories',
    JSON.stringify(['Food', 'Transport', 'Shopping', 'Bills', 'Health', 'Rent'])
  );
  render(<ExpenseRoute navigation={nav()} route={{ params: {} }} />);
  await screen.findByText('Add expense');
  expect(screen.queryByRole('button', { name: 'Rent' })).toBeNull();
  fireEvent.press(screen.getByRole('button', { name: 'All categories' }));
  fireEvent.press(await screen.findByText('Rent'));
  expect(screen.getByRole('button', { name: 'Rent' }).props.accessibilityState.selected).toBe(true);
});

test('D4 Add by hand: saving drops the unreadable SMS from Review → Missed', async () => {
  await Storage.setItem(
    'sms_missed',
    JSON.stringify({ items: [], unreadable: [{ id: 'u_abc', sender: 'X', body: 'INR 20 sent', date: 1 }] })
  );
  const n = nav();
  render(
    <AddTransactionScreen
      navigation={n}
      route={{
        params: { type: 'income', prefill: { amount: '20', type: 'income' }, fromUnreadable: 'u_abc' },
      }}
    />
  );
  await waitFor(() => expect(screen.getByTestId('amount-input').props.value).toBe('20'));
  expect(screen.getByText('Add income')).toBeTruthy();
  fireEvent.press(screen.getByText('Save income'));
  await waitFor(() => expect(n.goBack).toHaveBeenCalled());
  expect(JSON.parse(await Storage.getItem('sms_missed')).unreadable).toEqual([]);
});
