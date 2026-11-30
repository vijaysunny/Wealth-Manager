/** C5.3 Transaction detail: collapsed sections, tags editor, count in reports, save, delete. */
import React from 'react';
import { Alert } from 'react-native';
import { render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import Storage from '../../data/Storage';
import { addMany, getAll } from '../../data/TransactionRepo';
import EditTransactionScreen from '../../screens/EditTransactionScreen';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@react-native-community/datetimepicker', () => (props) => {
  global.mockPicker = props;
  return null;
});
jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  getPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
  scheduleNotificationAsync: jest.fn(async () => 'id'),
}));
jest.mock('../../utils/AttachmentPickers', () => ({
  pickFromCamera: jest.fn(async () => null),
  pickFromGallery: jest.fn(async () => null),
  pickAnyFile: jest.fn(async () => ({
    uri: 'file:///cache/bill.pdf',
    name: 'bill.pdf',
    mime: 'application/pdf',
    size: 2048,
  })),
  openAttachment: jest.fn(async () => {}),
}));
const mockFiles = {};
jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: 'file:///doc/',
  makeDirectoryAsync: jest.fn(async () => {}),
  copyAsync: jest.fn(async ({ from, to }) => {
    mockFiles[to] = from;
  }),
  deleteAsync: jest.fn(async (uri) => {
    Object.keys(mockFiles).forEach((k) => k.startsWith(uri) && delete mockFiles[k]);
  }),
  getInfoAsync: jest.fn(async () => ({ exists: true, size: 1 })),
}));
jest.setTimeout(30000);

const nav = () => ({ navigate: jest.fn(), goBack: jest.fn() });
const base = {
  id: 'g1',
  type: 'expense',
  amount: 1998.19,
  merchant: 'Google',
  title: 'Google',
  category: 'Subscriptions',
  account: 'Axis Bank',
  accountId: 'axis',
  smsId: 'sms:AX:1:1998.19',
  bankName: 'Axis Bank',
  fullDate: new Date(2026, 10, 18, 10).toISOString(),
  tags: ['auto-sms', 'tax-2026'],
  attachments: [{ id: 'f1', name: 'invoice.pdf', mime: 'application/pdf', size: 120000 }],
};

beforeEach(async () => {
  await Storage.setItem(
    'user_wealth_accounts',
    JSON.stringify([{ id: 'axis', name: 'Axis Bank', type: 'Bank Account', last4: '0973', balance: 1000 }])
  );
  await addMany(
    [base, { id: 'o', type: 'expense', amount: 5, fullDate: base.fullDate, tags: ['reimburse'] }],
    {
      dedup: false,
    }
  );
});

const open = async (tx = base) => {
  const n = nav();
  render(<EditTransactionScreen navigation={n} route={{ params: { transaction: tx } }} />);
  await screen.findByText('Axis ••0973');
  return n;
};

test('sections are collapsed by default and show badge/summary', async () => {
  await open();
  const files = screen.getByRole('button', { name: 'Bills & files' });
  const tags = screen.getByRole('button', { name: 'Tags' });
  expect(files.props.accessibilityState.expanded).toBe(false);
  expect(tags.props.accessibilityState.expanded).toBe(false);
  expect(screen.getByText('1')).toBeTruthy(); // file count badge
  expect(screen.getByText('#tax-2026')).toBeTruthy(); // summary, system tag hidden
  expect(screen.queryByText(/auto-sms/)).toBeNull();
  expect(screen.queryByText('invoice.pdf')).toBeNull();
  expect(screen.getByText('From SMS · Axis Bank')).toBeTruthy();
  fireEvent.press(files);
  expect(screen.getByText('invoice.pdf')).toBeTruthy();
  expect(screen.getByText('PDF · 117 KB')).toBeTruthy();
});

test('tag editor: Enter and comma add normalised tags, Used before suggests, save persists', async () => {
  const n = await open();
  fireEvent.press(screen.getByRole('button', { name: 'Tags' }));
  const input = screen.getByTestId('tag-input');
  // A4: space, comma and Enter commit (shared TagEditor)
  fireEvent.changeText(input, 'Work-Trip,');
  fireEvent.changeText(input, '#Google-One');
  fireEvent(input, 'submitEditing');
  fireEvent.press(screen.getByRole('button', { name: '#reimburse' }));
  fireEvent.press(screen.getByRole('button', { name: 'Remove tag tax-2026' }));
  fireEvent.changeText(screen.getByTestId('payee-input'), 'Google One');
  fireEvent(screen.getByLabelText('Count in reports'), 'valueChange', false);
  fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(n.goBack).toHaveBeenCalled());
  const saved = (await getAll()).find((x) => x.id === 'g1');
  expect(saved.tags).toEqual(['auto-sms', 'work-trip', 'google-one', 'reimburse']);
  expect(saved.merchant).toBe('Google One');
  expect(saved.excludeFromReports).toBe(true);
  expect(saved.attachments).toHaveLength(1);
});

test('invalid amount is refused; switching to Transfer is explained, not applied', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await open();
  fireEvent.press(screen.getByRole('tab', { name: 'Transfer' }));
  expect(alert).toHaveBeenCalledWith('Transfer', expect.stringMatching(/New transfer/));
  fireEvent.changeText(screen.getByTestId('amount-input'), '0');
  fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
  expect(alert).toHaveBeenCalledWith('Amount', expect.any(String));
  alert.mockRestore();
});

test('delete asks first and mentions attached files', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const n = await open();
  fireEvent.press(screen.getByRole('button', { name: 'Delete transaction' }));
  const [title, body, buttons] = alert.mock.calls[0];
  expect(title).toBe('Delete transaction?');
  expect(body).toMatch(/1 attached file/);
  await buttons.find((b) => b.text === 'Delete').onPress();
  expect(n.goBack).toHaveBeenCalled();
  expect((await getAll()).find((x) => x.id === 'g1')).toBeUndefined();
  alert.mockRestore();
});

test('a transfer shows its route and keeps amount read-only', async () => {
  const tr = {
    ...base,
    id: 'tr',
    type: 'transfer',
    toAccount: 'UPI Lite',
    attachments: [],
    merchant: null,
    title: 'UPI Lite top-up',
  };
  await addMany([tr], { dedup: false });
  render(<EditTransactionScreen navigation={nav()} route={{ params: { transaction: tr } }} />);
  expect(await screen.findByText('Axis → UPI Lite')).toBeTruthy();
  expect(screen.getByTestId('amount-input').props.editable).toBe(false);
});

test('B1: Any file attaches and saves at once; tap opens; remove asks and deletes the file', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const pickers = require('../../utils/AttachmentPickers');
  await open();
  fireEvent.press(screen.getByRole('button', { name: 'Bills & files' }));
  fireEvent.press(screen.getByRole('button', { name: 'Attach from Any file' }));
  expect(await screen.findByText('bill.pdf')).toBeTruthy();
  let saved = (await getAll()).find((x) => x.id === 'g1');
  expect(saved.attachments.map((a) => a.name)).toEqual(['invoice.pdf', 'bill.pdf']);
  const uri = saved.attachments[1].uri;
  expect(uri).toMatch(/^file:\/\/\/doc\/attachments\/g1\/.+-bill\.pdf$/);
  expect(mockFiles[uri]).toBe('file:///cache/bill.pdf');
  fireEvent.press(screen.getByRole('button', { name: 'Open bill.pdf' }));
  expect(pickers.openAttachment).toHaveBeenCalledWith(expect.objectContaining({ name: 'bill.pdf' }));
  fireEvent.press(screen.getByRole('button', { name: 'Remove bill.pdf' }));
  await alert.mock.calls
    .find((c) => c[0] === 'Remove file?')[2]
    .find((b) => b.text === 'Remove')
    .onPress();
  await waitFor(() => expect(screen.queryByText('bill.pdf')).toBeNull());
  saved = (await getAll()).find((x) => x.id === 'g1');
  expect(saved.attachments.map((a) => a.name)).toEqual(['invoice.pdf']);
  expect(mockFiles[uri]).toBeUndefined();
  alert.mockRestore();
});

test('B1: a file over 25 MB shows the limit message', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  require('../../utils/AttachmentPickers').pickAnyFile.mockResolvedValueOnce({
    uri: 'file:///c/big',
    name: 'big.pdf',
    size: 30 * 1048576,
  });
  await open();
  fireEvent.press(screen.getByRole('button', { name: 'Bills & files' }));
  fireEvent.press(screen.getByRole('button', { name: 'Attach from Any file' }));
  await waitFor(() =>
    expect(alert).toHaveBeenCalledWith(
      'Could not attach',
      'This file is 30.0 MB. The limit is 25 MB per file.'
    )
  );
  alert.mockRestore();
});

test('B1: deleting a transaction deletes its folder', async () => {
  const fsm = require('expo-file-system/legacy');
  const { remove } = require('../../data/TransactionRepo');
  await remove('g1');
  expect(fsm.deleteAsync).toHaveBeenCalledWith('file:///doc/attachments/g1/', { idempotent: true });
});

test('B3: a SIP-looking debit can be linked to an investment (becomes a transfer)', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await Storage.setItem(
    'user_wealth_accounts',
    JSON.stringify([
      { id: 'axis', name: 'Axis Bank', type: 'Bank Account', last4: '0973', balance: 1000 },
      { id: 'mf', name: 'Parag Parikh Flexi', type: 'Mutual Fund', subType: 'Mutual Fund', balance: 9000 },
    ])
  );
  const sip = {
    ...base,
    id: 'sip',
    smsId: 'sms:AX:2:500',
    merchant: 'GROWW',
    title: 'GROWW',
    category: 'Investment',
    amount: 500,
    attachments: [],
  };
  await addMany([sip], { dedup: false, balanceMode: 'captured' });
  const n = await open(sip);
  fireEvent.press(screen.getByRole('button', { name: 'Link to an investment' }));
  fireEvent.press(await screen.findByText('Parag Parikh Flexi'));
  await waitFor(() => expect(n.goBack).toHaveBeenCalled());
  const saved = (await getAll()).find((x) => x.id === 'sip');
  expect(saved).toMatchObject({ type: 'transfer', kind: 'investment', accountId: 'axis', toAccountId: 'mf' });
  const accs = JSON.parse(await Storage.getItem('user_wealth_accounts'));
  expect(accs.find((a) => a.id === 'mf').balance).toBe(9500);
  expect(accs.find((a) => a.id === 'axis').balance).toBe(500); // debited once, not twice
  alert.mockRestore();
});

test('B3: no SIP banner for ordinary payees', async () => {
  await open();
  expect(screen.queryByText('Looks like a SIP')).toBeNull();
});

test('C2: a card purchase of ₹1,000+ offers "Track as EMI" prefilled; a bank expense does not', async () => {
  await Storage.setItem(
    'user_wealth_accounts',
    JSON.stringify([
      { id: 'axis', name: 'Axis Bank', type: 'Bank Account', last4: '0973', balance: 1000 },
      { id: 'ac', name: 'Axis Card', type: 'Credit Card', last4: '9070', statementDay: 15, balance: 0 },
    ])
  );
  const n = nav();
  const tx = {
    ...base,
    id: 'p1',
    amount: 25000,
    merchant: 'Croma',
    title: 'Croma',
    account: 'Axis Card',
    accountId: 'ac',
    fullDate: new Date(2026, 8, 2, 10).toISOString(),
  };
  render(<EditTransactionScreen navigation={n} route={{ params: { transaction: tx } }} />);
  fireEvent.press(await screen.findByRole('button', { name: 'Track as EMI' }));
  expect(n.navigate).toHaveBeenCalledWith('LoanEdit', {
    prefill: {
      kind: 'cardEmi',
      name: 'Croma EMI',
      amount: '25000',
      payFromId: 'ac',
      firstEmi: '15/09/2026',
      sourceTxId: 'p1',
    },
  });
});

test('C2: no "Track as EMI" on a bank expense', async () => {
  await open();
  expect(screen.queryByRole('button', { name: 'Track as EMI' })).toBeNull();
});

test('C6: a bank debit offers "Link to loan" once a loan exists; a linked one shows which loan', async () => {
  await open();
  expect(screen.queryByRole('button', { name: 'Link to loan' })).toBeNull();
  screen.unmount();
  await Storage.setItem(
    'user_wealth_accounts',
    JSON.stringify([
      { id: 'axis', name: 'Axis Bank', type: 'Bank Account', last4: '0973', balance: 1000 },
      { id: 'pl', name: 'Personal loan', type: 'Loan', balance: 0 },
    ])
  );
  let n = await open();
  fireEvent.press(screen.getByRole('button', { name: 'Link to loan' }));
  expect(n.navigate).toHaveBeenCalledWith('LoanLink', { txId: 'g1', fromTx: true });
  screen.unmount();
  n = await open({ ...base, loanLink: { loanId: 'pl', kind: 'emi', principal: 1, interest: 1997.19 } });
  expect(screen.getByRole('button', { name: 'Linked to Personal loan, edit link' })).toBeTruthy();
});

test('A3: the time row changes only the time; the date row keeps the time', async () => {
  const { act } = require('@testing-library/react-native');
  const n = await open();
  expect(screen.getByText('10:00 am')).toBeTruthy();
  fireEvent.press(screen.getByRole('button', { name: /^Time/ }));
  expect(global.mockPicker.mode).toBe('time');
  expect(global.mockPicker.is24Hour).toBe(false);
  act(() => global.mockPicker.onChange({}, new Date(2020, 0, 1, 21, 15)));
  expect(screen.getByText('9:15 pm')).toBeTruthy();
  fireEvent.press(screen.getByRole('button', { name: /^Date/ }));
  expect(global.mockPicker.mode).toBe('date');
  expect(global.mockPicker.maximumDate).toBeInstanceOf(Date);
  act(() => global.mockPicker.onChange({}, new Date(2026, 10, 17, 3, 3)));
  fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(n.goBack).toHaveBeenCalled());
  const d = new Date((await getAll()).find((x) => x.id === 'g1').fullDate);
  expect([d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()]).toEqual([10, 17, 21, 15]);
});

test('A3: a picked time later than now is clamped to now', async () => {
  const { act } = require('@testing-library/react-native');
  await open();
  fireEvent.press(screen.getByRole('button', { name: /^Date/ }));
  act(() => global.mockPicker.onChange({}, new Date()));
  fireEvent.press(screen.getByRole('button', { name: /^Time/ }));
  const later = new Date(Date.now() + 2 * 3600e3);
  act(() => global.mockPicker.onChange({}, later));
  fireEvent.press(screen.getByRole('button', { name: /^Time/ }));
  expect(global.mockPicker.value.getTime()).toBeLessThanOrEqual(Date.now());
  act(() => global.mockPicker.onChange({ type: 'dismissed' }, undefined));
  expect(screen.queryByTestId('date-picker')).toBeNull();
});

test('A2: the note is editable and saved', async () => {
  const n = await open({ ...base, note: 'old' });
  expect(screen.getByTestId('note-input').props.value).toBe('old');
  fireEvent.changeText(screen.getByTestId('note-input'), '  Lunch with the team ');
  fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(n.goBack).toHaveBeenCalled());
  expect((await getAll()).find((x) => x.id === 'g1').note).toBe('Lunch with the team');
});
