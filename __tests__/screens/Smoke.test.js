/**
 * C6 screen smoke tests (RNTL): the screens touched in Phase 11 render with real storage
 * (in-memory SQLite from jest.setup.js), and the wallet reconcile flow works end to end.
 * Native-only pieces (icons, WebView, date picker, notifications, SMS reader) are stubbed.
 */
import React from 'react';
import { tokens } from '../../components/tokens';
import { Alert, StyleSheet } from 'react-native';
import { render, screen, fireEvent, waitFor } from '@testing-library/react-native';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@react-navigation/native', () => {
  const R = require('react');
  return { useFocusEffect: (cb) => R.useEffect(cb, []), useNavigation: () => ({ navigate: jest.fn() }) };
});
jest.mock('react-native-webview', () => () => null);
jest.mock('@react-native-community/datetimepicker', () => () => null);
jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  AndroidNotificationPriority: { HIGH: 'high' },
  SchedulableTriggerInputTypes: { DAILY: 'daily', WEEKLY: 'weekly' },
  scheduleNotificationAsync: jest.fn(async () => 'id'),
  getAllScheduledNotificationsAsync: jest.fn(async () => []),
  cancelScheduledNotificationAsync: jest.fn(),
  getPermissionsAsync: jest.fn(async () => ({ granted: true })),
}));
jest.mock('../../components/RealSmsReader', () => ({
  scanBankSms: jest.fn(async () => []),
  requestSmsPermission: jest.fn(async () => ({ granted: false, blocked: false, state: 'denied' })),
}));

const Storage = require('../../data/Storage').default;
const nav = () => ({
  navigate: jest.fn(),
  goBack: jest.fn(),
  setOptions: jest.fn(),
  addListener: () => () => {},
});
const ACCOUNTS = [
  { id: 'axis', name: 'Axis Bank', type: 'Bank Account', balance: 10000 },
  {
    id: 'lite',
    name: 'UPI Lite',
    type: 'Wallet',
    subType: 'UPI Lite',
    provider: 'PhonePe',
    linkedBankId: 'axis',
    balance: 500,
  },
];
const accounts = async () => JSON.parse((await Storage.getItem('user_wealth_accounts')) || '[]');

beforeEach(async () => {
  await Storage.setItem('user_wealth_accounts', JSON.stringify(ACCOUNTS));
  await Storage.setItem('user_transactions', '[]');
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('WealthScreen (A6)', () => {
  const WealthScreen = require('../../screens/WealthScreen').default;

  test('wallets are grouped under "Wallets" with their funding bank', async () => {
    render(<WealthScreen navigation={nav()} />);
    expect(await screen.findByText('Wallets')).toBeTruthy();
    expect(screen.getByText(/Topped up from Axis/)).toBeTruthy();
    expect(screen.getByText('Reconcile')).toBeTruthy();
  });

  test('Reconcile: app shows ₹300 → confirm → ₹200 unrecorded spend, wallet = 300', async () => {
    const alert = jest.spyOn(Alert, 'alert');
    render(<WealthScreen navigation={nav()} />);
    fireEvent.press(await screen.findByText('Reconcile'));
    fireEvent.changeText(screen.getByPlaceholderText('Balance in the app'), '300');
    fireEvent.press(screen.getByText('Continue'));
    expect(alert).toHaveBeenCalledWith(
      'Record unrecorded spends?',
      expect.stringMatching(/200/),
      expect.any(Array)
    );
    const confirm = alert.mock.calls[0][2].find((b) => b.style !== 'cancel');
    await confirm.onPress();
    await waitFor(async () => expect((await accounts()).find((a) => a.id === 'lite').balance).toBe(300));
    const txs = await require('../../data/TransactionRepo').getAll();
    expect(txs).toHaveLength(1);
    expect(txs[0]).toMatchObject({ type: 'expense', amount: 200, source: 'wallet_reconcile' });
    expect((await accounts()).find((a) => a.id === 'axis').balance).toBe(10000);
  });

  test('Reconcile rejects a non-number without saving', async () => {
    const alert = jest.spyOn(Alert, 'alert');
    render(<WealthScreen navigation={nav()} />);
    fireEvent.press(await screen.findByText('Reconcile'));
    fireEvent.changeText(screen.getByPlaceholderText('Balance in the app'), 'abc');
    fireEvent.press(screen.getByText('Continue'));
    expect(alert.mock.calls[0][0]).toBe('Check the amount');
    expect((await accounts()).find((a) => a.id === 'lite').balance).toBe(500);
  });
});

describe('A7.9 / History transfers', () => {
  test('a wallet below zero is flagged for reconcile', async () => {
    await Storage.setItem(
      'user_wealth_accounts',
      JSON.stringify([ACCOUNTS[0], { ...ACCOUNTS[1], balance: -40 }])
    );
    const WealthScreen = require('../../screens/WealthScreen').default;
    render(<WealthScreen navigation={nav()} />);
    expect(await screen.findByText('Below zero')).toBeTruthy();
  });

  test('History shows a transfer with its route and keeps it out of spending', async () => {
    const { addMany } = require('../../data/TransactionRepo');
    const now = new Date().toISOString();
    await addMany(
      [
        {
          id: 'tr1',
          type: 'transfer',
          amount: 500,
          title: 'UPI Lite top-up',
          accountId: 'axis',
          account: 'Axis Bank',
          toAccountId: 'lite',
          toAccount: 'UPI Lite',
          fullDate: now,
          category: 'Wallet Top-up',
        },
        {
          id: 'ex1',
          type: 'expense',
          amount: 120,
          title: 'Chai',
          accountId: 'lite',
          account: 'UPI Lite',
          fullDate: now,
          category: 'Food',
        },
      ],
      { dedup: false }
    );
    const AllTransactionsScreen = require('../../screens/AllTransactionsScreen').default;
    render(<AllTransactionsScreen navigation={nav()} route={{ params: {} }} />);
    expect(await screen.findByText('Axis → UPI Lite')).toBeTruthy();
    expect(screen.getByText('Chai')).toBeTruthy();
    expect(screen.getAllByText('−₹120')).toHaveLength(2); // the row and the day total (never 620)
    expect(screen.queryByText(/620/)).toBeNull();
    expect(StyleSheet.flatten(screen.getByText('₹500').props.style).color).toBe(tokens.light.muted);
  });

  test('C5.2/B2: #tag search and the no-match state', async () => {
    const { addMany } = require('../../data/TransactionRepo');
    await Storage.setItem(
      'user_wealth_accounts',
      JSON.stringify([
        { id: 'axis', name: 'Axis Bank', type: 'Bank Account', last4: '0973', balance: 0 },
        { id: 'card', name: 'Axis Bank Credit Card', type: 'Credit Card', last4: '9070', balance: 0 },
      ])
    );
    const now = new Date().toISOString();
    await addMany(
      [
        {
          id: 'g1',
          type: 'expense',
          amount: 1998.19,
          merchant: 'Google',
          category: 'Subscriptions',
          accountId: 'axis',
          account: 'Axis Bank',
          fullDate: now,
          tags: ['tax-2026', 'subscription'],
          attachments: [{ id: 'f', name: 'invoice.pdf' }],
        },
        {
          id: 'p1',
          type: 'expense',
          amount: 30,
          merchant: 'ODS parking',
          category: 'Transport',
          accountId: 'card',
          account: 'Axis Bank Credit Card',
          fullDate: now,
          tags: ['reimburse'],
        },
      ],
      { dedup: false }
    );
    const AllTransactionsScreen = require('../../screens/AllTransactionsScreen').default;
    render(<AllTransactionsScreen navigation={nav()} route={{ params: {} }} />);
    expect(await screen.findByText('Google')).toBeTruthy();
    expect(screen.getByText('ODS parking')).toBeTruthy();
    fireEvent.changeText(screen.getByTestId('tx-search'), '#tax-2026');
    expect(screen.queryByText('ODS parking')).toBeNull();
    fireEvent.changeText(screen.getByTestId('tx-search'), 'nothing-like-this');
    expect(screen.getByText('No transactions match these filters')).toBeTruthy();
    fireEvent.press(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getByText('ODS parking')).toBeTruthy();
  });
});

describe('AddAssetScreen (A6)', () => {
  const AddAssetScreen = require('../../screens/AddAssetScreen').default;
  test('choosing Wallet shows wallet type, provider and funding-bank choices', async () => {
    render(<AddAssetScreen navigation={nav()} route={{ params: {} }} />);
    fireEvent.press(await screen.findByText('Wallet'));
    expect(screen.getByText('Wallet type')).toBeTruthy();
    expect(screen.getByText('FASTag')).toBeTruthy();
    expect(screen.getByText('PhonePe')).toBeTruthy();
    expect(await screen.findByText('Axis')).toBeTruthy();
  });

  test("B3: kind fd opens the FD form; saving stores principal, rate, dates and today's value", async () => {
    const n = nav();
    render(<AddAssetScreen navigation={n} route={{ params: { kind: 'fd' } }} />);
    fireEvent.changeText(await screen.findByPlaceholderText('e.g. SBI FD 2027'), 'SBI FD');
    fireEvent.changeText(screen.getByLabelText('Amount deposited'), '100000');
    fireEvent.changeText(screen.getByLabelText('Interest rate'), '7');
    fireEvent.press(screen.getByText('Monthly'));
    fireEvent.press(screen.getByText('Add fixed deposit'));
    await waitFor(() => expect(n.goBack).toHaveBeenCalled());
    const fd = JSON.parse(await Storage.getItem('user_wealth_accounts')).find((a) => a.name === 'SBI FD');
    expect(fd).toMatchObject({
      subType: 'Fixed Deposit',
      principal: 100000,
      interestRate: 7,
      compounding: 'monthly',
      balance: 100000,
    });
    expect(fd.startDate).toBeTruthy();
  });

  test('B3: RD needs months; mutual fund shows Platform', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    render(<AddAssetScreen navigation={nav()} route={{ params: { kind: 'fd' } }} />);
    fireEvent.press(await screen.findByText('Recurring deposit'));
    fireEvent.changeText(screen.getByPlaceholderText('e.g. SBI FD 2027'), 'RD');
    fireEvent.changeText(screen.getByLabelText('Monthly instalment'), '1000');
    fireEvent.changeText(screen.getByLabelText('Interest rate'), '7');
    fireEvent.press(screen.getByText('Add recurring deposit'));
    expect(alert).toHaveBeenCalledWith('Error', 'Enter the number of months');
    fireEvent.press(screen.getByText('Mutual fund'));
    expect(screen.getByLabelText('Platform')).toBeTruthy();
    alert.mockRestore();
  });
});

describe('AddAssetScreen (Phase 15 B3)', () => {
  const AddAssetScreen = require('../../screens/AddAssetScreen').default;
  const { ThemeProvider } = require('../../components/Theme');
  const { StyleSheet, Text: RNText } = require('react-native');
  const LABELS = [
    'Mutual fund',
    'Stocks / Equity',
    'Gold / Silver',
    'Bank account',
    'Fixed deposit',
    'Recurring deposit',
    'Cash',
    'Wallet',
    'Provident fund',
    'Real estate',
    'Credit card',
    'Loan',
  ];
  test('every type label renders in full and every Text has an app font', async () => {
    const { UNSAFE_getAllByType } = render(
      <ThemeProvider>
        <AddAssetScreen navigation={nav()} route={{ params: {} }} />
      </ThemeProvider>
    );
    for (const l of LABELS) expect(await screen.findByText(l)).toBeTruthy();
    fireEvent.press(screen.getByText('Wallet'));
    expect(screen.getByText('MobiKwik')).toBeTruthy();
    for (const el of UNSAFE_getAllByType(RNText)) {
      expect(StyleSheet.flatten(el.props.style)?.fontFamily).toBeTruthy();
    }
  });
  test('Loan opens the Liabilities loan form', async () => {
    const n = nav();
    render(<AddAssetScreen navigation={n} route={{ params: {} }} />);
    fireEvent.press(await screen.findByText('Loan'));
    expect(n.navigate).toHaveBeenCalledWith('LoanEdit');
    expect(screen.getByText('Add mutual fund')).toBeTruthy();
  });
  test('stored type values are unchanged; a wallet with no name takes its type', async () => {
    const n = nav();
    render(<AddAssetScreen navigation={n} route={{ params: {} }} />);
    fireEvent.press(await screen.findByText('Bank account'));
    fireEvent.changeText(screen.getByLabelText('Name'), 'HDFC');
    fireEvent.changeText(screen.getByLabelText('Balance now'), '500');
    fireEvent.press(screen.getByText('Add bank account'));
    await waitFor(() => expect(n.goBack).toHaveBeenCalled());
    expect((await accounts()).find((a) => a.name === 'HDFC')).toMatchObject({
      type: 'Bank Account',
      balance: 500,
    });
    render(<AddAssetScreen navigation={n} route={{ params: {} }} />);
    fireEvent.press((await screen.findAllByText('Wallet')).pop());
    fireEvent.changeText(screen.getAllByLabelText('Balance now').pop(), '1250');
    fireEvent.press(screen.getByText('Add wallet'));
    await waitFor(() => expect(n.goBack).toHaveBeenCalledTimes(2));
    expect((await accounts()).filter((a) => a.name === 'UPI Lite').pop()).toMatchObject({
      type: 'Wallet',
      balance: 1250,
    });
  });
});

describe('ToolsScreen (A6 shortcuts)', () => {
  const ToolsScreen = require('../../screens/ToolsScreen').default;
  test('renders and offers a top-up shortcut for the wallet', async () => {
    render(<ToolsScreen navigation={nav()} route={{ params: { tab: 'Transfers' } }} />);
    expect(await screen.findByText('Top-up UPI Lite')).toBeTruthy();
  });
});

describe('HomeScreen (C5.1)', () => {
  const HomeScreen = require('../../screens/HomeScreen').default;
  const { addMany } = require('../../data/TransactionRepo');
  const now = new Date();
  const at = (d) => new Date(now.getFullYear(), now.getMonth(), d, 12).toISOString();
  test('spent excludes the card bill; transfers shown separately; 3 recent rows; tags and paperclip', async () => {
    await addMany(
      [
        {
          id: 'h1',
          type: 'expense',
          amount: 1998.19,
          merchant: 'Adyar Anand Bhavan',
          category: 'Food',
          account: 'Axis Bank',
          fullDate: at(1),
          tags: ['auto-sms', 'tax-2026'],
          attachments: [{ id: 'f1' }],
        },
        {
          id: 'h2',
          type: 'transfer',
          transferKind: 'cc_bill',
          amount: 12511.38,
          account: 'Axis Bank',
          toAccount: 'SBI Credit Card',
          fullDate: at(1),
        },
        {
          id: 'h3',
          type: 'expense',
          amount: 281,
          merchant: 'Swiggy',
          category: 'Food',
          account: 'Axis Bank',
          fullDate: at(1),
        },
        {
          id: 'h4',
          type: 'expense',
          amount: 50,
          merchant: 'Tea',
          category: 'Food',
          account: 'Cash',
          fullDate: new Date(now.getFullYear(), now.getMonth(), 1, 8).toISOString(),
        },
      ],
      { balanceMode: 'none' }
    );
    const n = nav();
    render(<HomeScreen navigation={n} />);
    expect(await screen.findByText('₹2,329.19')).toBeTruthy();
    expect(screen.getByTestId('transfers-amount').props.children).toBe('₹12,511.38');
    const rowButtons = screen.getAllByRole('button', { name: /,\s*\d/ });
    expect(rowButtons.filter((b) => b.props.testID !== 'spent-link')).toHaveLength(3);
    expect(screen.getByText('#tax-2026')).toBeTruthy();
    expect(screen.queryByText(/auto-sms/)).toBeNull();
    expect(screen.getByTestId('has-file')).toBeTruthy();
    fireEvent.press(screen.getByRole('button', { name: 'See all transactions' }));
    expect(n.navigate).toHaveBeenCalledWith('Transactions');
    fireEvent.press(screen.getByRole('button', { name: 'Search transactions' }));
    expect(n.navigate).toHaveBeenCalledWith('Transactions', { focusSearch: true });
    fireEvent.press(screen.getByTestId('spent-link'));
    expect(n.navigate).toHaveBeenCalledWith('Transactions', {
      query: { date: { preset: 'thisMonth' }, types: ['expense'] },
    });
  });
});

describe('HomeScreen (B2)', () => {
  const HomeScreen = require('../../screens/HomeScreen').default;
  test('renders and warns when there is no backup', async () => {
    render(<HomeScreen navigation={nav()} />);
    expect(await screen.findByText(/No backup yet/)).toBeTruthy();
  });
  test('no warning right after a backup', async () => {
    await Storage.setItem('last_backup_at', new Date().toISOString());
    render(<HomeScreen navigation={nav()} />);
    await screen.findByTestId('greeting');
    await waitFor(() => expect(screen.queryByText(/No backup yet|Last backup/)).toBeNull());
  });
});

describe('HomeScreen People card (E4)', () => {
  const HomeScreen = require('../../screens/HomeScreen').default;
  afterEach(() => Storage.removeItem('ious'));
  test('shows only when something is owed, and opens People', async () => {
    render(<HomeScreen navigation={nav()} />);
    await screen.findByTestId('greeting');
    expect(screen.queryByTestId('people-card')).toBeNull();
  });
  test('owed both ways', async () => {
    await Storage.setItem(
      'ious',
      JSON.stringify([
        { id: 1, personId: 'p', amount: 500, direction: 'owedToMe' },
        { id: 2, personId: 'q', amount: 300, direction: 'iOwe' },
      ])
    );
    const n = nav();
    render(<HomeScreen navigation={n} />);
    expect(await screen.findByText('People owe you ₹500 · You owe ₹300')).toBeTruthy();
    fireEvent.press(screen.getByTestId('people-card'));
    expect(n.navigate).toHaveBeenCalledWith('People');
  });
});

describe('HomeScreen review card (A2)', () => {
  const HomeScreen = require('../../screens/HomeScreen').default;
  const { addMany } = require('../../data/TransactionRepo');
  const card = (i, o = {}) => ({
    id: `c${i}`,
    smsId: `sms:H:${i}`,
    type: 'expense',
    amount: 10,
    fullDate: new Date(Date.UTC(2026, 10, 1, 0, 0, i)).toISOString(),
    accountType: 'Credit Card',
    bankName: 'SBI',
    last4: '1987',
    ...o,
  });
  test('shows "N new accounts found in SMS" with the waiting count and opens Review', async () => {
    await addMany([card(1), card(2), card(3, { bankName: 'HDFC Bank', last4: '5555' })], {
      balanceMode: 'captured',
    });
    const n = nav();
    render(<HomeScreen navigation={n} />);
    expect(await screen.findByText('2 new accounts found in SMS')).toBeTruthy();
    expect(screen.getByText(/3 transactions waiting/)).toBeTruthy();
    fireEvent.press(screen.getByTestId('review-card'));
    expect(n.navigate).toHaveBeenCalledWith('ReviewAccounts');
  });
  test('hidden when nothing is waiting', async () => {
    render(<HomeScreen navigation={nav()} />);
    await screen.findByTestId('greeting');
    expect(screen.queryByTestId('review-card')).toBeNull();
  });
});

describe('ImportScreen', () => {
  const ImportScreen = require('../../screens/ImportScreen').default;
  test('renders the idle state', async () => {
    render(<ImportScreen navigation={nav()} />);
    expect(await screen.findByText('Import Transactions')).toBeTruthy();
  });
});
