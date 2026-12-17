// Phase 15 D2/D4: Sync now on Home and Review → Missed.
import React from 'react';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react-native';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@react-navigation/native', () => {
  const R = require('react');
  return { useFocusEffect: (cb) => R.useEffect(cb, [cb]), useNavigation: () => ({ navigate: jest.fn() }) };
});
jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return { SafeAreaView: View, useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) };
});
jest.mock('@react-native-community/datetimepicker', () => (props) => {
  global.mockPicker = props;
  return null;
});
jest.mock('../../utils/NotificationService', () => ({
  sendTransactionNotification: jest.fn(),
  notificationsAllowed: jest.fn(async () => true),
}));
jest.mock('../../components/RealSmsReader', () => ({ scanBankSms: jest.fn(), findSms: jest.fn() }));
jest.mock('../../utils/Snackbar', () => ({ showSnackbar: jest.fn() }));
jest.setTimeout(30000);

const Storage = require('../../data/Storage').default;
const { getAll } = require('../../data/TransactionRepo');
const { scanBankSms } = require('../../components/RealSmsReader');
const { showSnackbar } = require('../../utils/Snackbar');
const SyncRow = require('../../components/SyncRow').default;
const ReviewAccountsScreen = require('../../screens/ReviewAccountsScreen').default;
const { MISSED_KEY, relativeTime, syncStatus } = require('../../utils/MissedSms');
const { Alert } = require('react-native');

const MIN = 60000;
const sms = (o = {}) => {
  const date = o.date || Date.now() - 60 * MIN;
  const amount = o.amount || 349;
  return {
    smsId: `AX:${date}:${amount}`,
    bodyHash: `h${date}${amount}`,
    date,
    amount,
    type: 'expense',
    category: 'Groceries',
    merchant: 'Zepto',
    bankName: 'Axis Bank',
    sender: 'AX-AXISBK',
    body: `Rs.${amount}.00 debited from A/c XX0973 to ZEPTO`,
    captured: { accountType: 'Bank Account', last4: '0973', bankName: 'Axis Bank' },
    ...o,
  };
};
const nav = () => ({ navigate: jest.fn(), goBack: jest.fn() });

beforeEach(async () => {
  await Storage.clear();
  showSnackbar.mockClear();
  scanBankSms.mockReset();
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await Storage.setItem(
    'user_wealth_accounts',
    JSON.stringify([{ id: 'axis', name: 'Axis Bank', type: 'Bank Account', last4: '0973', balance: 6900 }])
  );
});

describe('Home sync row', () => {
  test('Sync now: spinner and disabled while checking; nothing new → Up to date', async () => {
    let finish;
    scanBankSms.mockImplementation(() => new Promise((r) => (finish = r)));
    render(<SyncRow navigation={nav()} />);
    expect(await screen.findByText('SMS not checked yet')).toBeTruthy();
    fireEvent.press(screen.getByRole('button', { name: 'Sync now' }));
    expect(await screen.findByText('Checking SMS and email…')).toBeTruthy();
    const btn = screen.getByTestId('sync-now');
    expect(btn.props.accessibilityLabel).toBe('Checking SMS and email');
    expect(btn.props.accessibilityState.disabled).toBe(true);
    await act(async () => finish({ ok: true, items: [], unparsed: [], read: 312 }));
    expect(await screen.findByText('SMS checked just now')).toBeTruthy();
    expect(screen.getByText('Read 312 bank messages from the last 7 days')).toBeTruthy();
    expect(showSnackbar).toHaveBeenCalledWith({ text: 'Up to date' });
  });

  test('found → card; it opens Review → Missed', async () => {
    scanBankSms.mockResolvedValue({
      ok: true,
      items: [sms(), sms({ amount: 500 })],
      unparsed: [{ id: 1, sender: 'X', body: 'INR 20 sent via IMPS', date: Date.now() }],
      read: 3,
    });
    const n = nav();
    render(<SyncRow navigation={n} />);
    fireEvent.press(await screen.findByRole('button', { name: 'Sync now' }));
    expect(await screen.findByText('2 missed transactions found')).toBeTruthy();
    expect(screen.getByText("Pick the ones to add · 1 SMS couldn't be read")).toBeTruthy();
    fireEvent.press(screen.getByTestId('missed-card'));
    expect(n.navigate).toHaveBeenCalledWith('ReviewAccounts', { tab: 'missed' });
    expect(await getAll()).toHaveLength(0); // nothing added by itself
  });

  test('no permission → Fix it; failed scan → try again', async () => {
    scanBankSms.mockResolvedValueOnce({ ok: false, reason: 'no_permission' });
    const n = nav();
    render(<SyncRow navigation={n} />);
    fireEvent.press(await screen.findByRole('button', { name: 'Sync now' }));
    expect(await screen.findByText(/Can't read SMS: permission is off/)).toBeTruthy();
    fireEvent.press(screen.getByText('Fix it'));
    expect(n.navigate).toHaveBeenCalledWith('Main', { screen: 'SettingsTab' });
    scanBankSms.mockResolvedValueOnce({ ok: false, reason: 'read_failed' });
    fireEvent.press(screen.getByRole('button', { name: 'Sync now' }));
    expect(await screen.findByText("Couldn't read SMS. Try again.")).toBeTruthy();
    scanBankSms.mockRejectedValueOnce(new Error('boom'));
    fireEvent.press(screen.getByRole('button', { name: 'Sync now' }));
    expect(await screen.findByText("Couldn't read SMS. Try again.")).toBeTruthy();
  });

  test('long-press offers how far back: 30 days and since a date', async () => {
    scanBankSms.mockResolvedValue({ ok: true, items: [], unparsed: [] });
    render(<SyncRow navigation={nav()} />);
    fireEvent(await screen.findByTestId('sync-now'), 'longPress');
    fireEvent.press(await screen.findByText('Last 30 days'));
    await waitFor(() => expect(scanBankSms).toHaveBeenCalledTimes(1));
    const since30 = scanBankSms.mock.calls[0][0];
    expect(Math.round((Date.now() - since30) / (24 * 60 * MIN))).toBe(30);
    await screen.findByText('SMS checked just now');
    fireEvent.press(screen.getByTestId('sync-more'));
    fireEvent.press(await screen.findByText('Since a date…'));
    await waitFor(() => expect(global.mockPicker).toBeTruthy());
    const d = new Date(Date.now() - 10 * 24 * 60 * MIN);
    await act(async () => global.mockPicker.onChange({}, d));
    await waitFor(() => expect(scanBankSms).toHaveBeenCalledTimes(2));
    expect(scanBankSms.mock.calls[1][0]).toBe(d.getTime());
  });

  test('relativeTime and syncStatus', () => {
    const now = Date.now();
    expect(relativeTime(null, now)).toBe('');
    expect(relativeTime(now - 5 * MIN, now)).toBe('5 min ago');
    expect(relativeTime(now - 120 * MIN, now)).toBe('2 h ago');
    expect(relativeTime(now - 25 * 60 * MIN, now)).toBe('yesterday');
    expect(relativeTime(now - 3 * 24 * 60 * MIN, now)).toBe('3 days ago');
    expect(syncStatus({ lastAuto: String(now - 5 * MIN), missed: null, now })).toEqual({
      title: 'SMS checked 5 min ago',
      sub: 'New bank SMS are added automatically',
    });
    expect(
      syncStatus({ lastAuto: null, missed: { at: now, read: 1, since: '2026-11-01T00:00:00Z' }, now }).sub
    ).toBe('Read 1 bank message since 1 Nov');
    expect(syncStatus({ missed: { at: now, since: 'bad' }, now }).sub).toBe('Read 0 bank messages since ');
  });
});

describe('Review → Missed', () => {
  const seed = async (items) => {
    scanBankSms.mockResolvedValue({
      ok: true,
      items,
      unparsed: [
        { id: 1, sender: 'VM-XYZBNK', body: 'INR 2,000 credited via IMPS', date: Date.now() - 5 * MIN },
      ],
    });
    await require('../../utils/MissedSms').findMissedSms();
  };
  const open = async () => {
    const n = nav();
    render(<ReviewAccountsScreen navigation={n} route={{ params: { tab: 'missed' } }} />);
    await screen.findByText(/Nothing is added until you pick/);
    return n;
  };

  test('tabs, select all tri-state, totals follow ticks, duplicate unticked', async () => {
    const base = Date.now() - 60 * MIN;
    await seed([
      sms({ date: base, amount: 1412 }),
      sms({ date: base + 10 * MIN, amount: 500, type: 'income', merchant: 'Ravi' }),
      sms({ date: base + 20 * MIN, amount: 500 }),
      sms({
        date: base + 21 * MIN,
        amount: 500,
        bankName: 'UPI Lite',
        captured: { accountType: 'Wallet', walletSubType: 'UPI Lite' },
      }),
    ]);
    await open();
    expect(screen.getByText('Missed · 5')).toBeTruthy();
    expect(screen.getByText('3 of 4 selected')).toBeTruthy();
    expect(screen.getByTestId('missed-totals').props.children).toBe('₹1,912 out · ₹500 in');
    expect(screen.getByText(/probably one payment/)).toBeTruthy();
    const all = screen.getByTestId('select-all');
    expect(all.props.accessibilityState.checked).toBe('mixed');
    fireEvent.press(all);
    await waitFor(() => expect(screen.getByText('4 of 4 selected')).toBeTruthy());
    expect(screen.getByTestId('select-all').props.accessibilityState.checked).toBe(true);
    fireEvent.press(screen.getByTestId('select-all'));
    await waitFor(() => expect(screen.getByText('0 of 4 selected')).toBeTruthy());
    expect(screen.getByText('Add 0 selected')).toBeTruthy();
  });

  test('Add N → rows stored through the capture path; Undo deletes them and puts them back', async () => {
    await seed([sms({ amount: 349 }), sms({ amount: 99, date: Date.now() - 30 * MIN })]);
    await open();
    fireEvent.press(screen.getAllByText('Show SMS')[0]);
    expect(screen.getAllByText('SMS FROM AX-AXISBK').length).toBeGreaterThan(0);
    fireEvent.press(screen.getByTestId('add-selected'));
    await waitFor(async () => expect(await getAll()).toHaveLength(2));
    const rows = await getAll();
    expect(rows.every((r) => r.accountId === 'axis' && r.sms?.sender === 'AX-AXISBK')).toBe(true);
    const call = showSnackbar.mock.calls.find((c) => /Added 2 transactions/.test(c[0].text));
    expect(call[0].action.label).toBe('Undo');
    await act(async () => call[0].action.onPress());
    expect(await getAll()).toHaveLength(0);
    expect(JSON.parse(await Storage.getItem(MISSED_KEY)).items).toHaveLength(2);
    expect(JSON.parse(await Storage.getItem('user_wealth_accounts'))[0].balance).toBe(6900);
  });

  test('Ignore N asks, then rejects the unticked ones; fixing the category before adding', async () => {
    await seed([sms({ amount: 349 }), sms({ amount: 99, date: Date.now() - 30 * MIN })]);
    await open();
    const [first] = JSON.parse(await Storage.getItem(MISSED_KEY)).items;
    fireEvent.press(screen.getByTestId(`tick-${first.id}`));
    await waitFor(() => expect(screen.getByText('Ignore 1')).toBeTruthy());
    fireEvent.press(screen.getByText('Ignore 1'));
    const [title, , buttons] = Alert.alert.mock.calls.pop();
    expect(title).toBe('Ignore 1 transaction?');
    await act(async () => buttons.find((b) => b.text === 'Ignore').onPress());
    await waitFor(() => expect(screen.getByText('1 of 1 selected')).toBeTruthy());
    expect(JSON.parse(await Storage.getItem('rejected_sources'))).toEqual([`sms:${first.smsId}`]);
    const [left] = JSON.parse(await Storage.getItem(MISSED_KEY)).items;
    fireEvent.press(screen.getByRole('button', { name: `Fix ${left.merchant} before adding` }));
    fireEvent.press(await screen.findByText(/^Category: /));
    fireEvent.press(await screen.findByText('Shopping'));
    await waitFor(async () =>
      expect(JSON.parse(await Storage.getItem(MISSED_KEY)).items[0].category).toBe('Shopping')
    );
  });

  test("Couldn't read: Add by hand prefill; Not a transaction drops it; empty state", async () => {
    await seed([]);
    const n = await open();
    expect(screen.getByText("Couldn't read · 1")).toBeTruthy();
    fireEvent.press(screen.getByText('Add by hand'));
    const [route, params] = n.navigate.mock.calls[0];
    expect(route).toBe('AddTransaction');
    expect(params).toMatchObject({ type: 'income', prefill: { amount: '2000', type: 'income' } });
    expect(params.fromUnreadable).toMatch(/^u_/);
    fireEvent.press(screen.getByText('Not a transaction'));
    expect(await screen.findByText('Nothing missed. Sync now checks the last 7 days of SMS.')).toBeTruthy();
    scanBankSms.mockResolvedValue({ ok: true, items: [sms()], unparsed: [] });
    fireEvent.press(screen.getByRole('button', { name: 'Sync now' }));
    expect(await screen.findByText('1 of 1 selected')).toBeTruthy();
  });
});
