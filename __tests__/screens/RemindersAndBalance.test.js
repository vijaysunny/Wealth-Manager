/**
 * Reminders screen: the default list, switch one off, change days, add and delete, quiet toggle.
 * Balance check: gap lines per account, Save gap records "Unrecorded spends", missed banner.
 */
import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react-native';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@react-navigation/native', () => {
  const R = require('react');
  return { useFocusEffect: (cb) => R.useEffect(cb, []), useNavigation: () => ({ navigate: jest.fn() }) };
});
jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  AndroidNotificationPriority: { HIGH: 'high' },
  SchedulableTriggerInputTypes: { DATE: 'date' },
  setNotificationCategoryAsync: jest.fn(async () => null),
  scheduleNotificationAsync: jest.fn(async () => 'n'),
  cancelScheduledNotificationAsync: jest.fn(async () => null),
  getAllScheduledNotificationsAsync: jest.fn(async () => []),
  getPermissionsAsync: jest.fn(async () => ({ granted: true })),
}));

const RN = require('react-native');
const Storage = require('../../data/Storage').default;
const nav = () => ({ navigate: jest.fn(), goBack: jest.fn(), addListener: () => () => {} });
const saved = async () => JSON.parse(await Storage.getItem('log_reminders'));

beforeEach(async () => {
  await Storage.clear();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('Reminders screen', () => {
  const Reminders = () => require('../../screens/RemindersScreen').default;

  test('shows the defaults; a switch turns one off; days can change', async () => {
    const S = Reminders();
    render(<S navigation={nav()} />);
    expect(await screen.findByText('1:30 pm')).toBeTruthy();
    expect(screen.getByText('8:30 pm')).toBeTruthy();
    expect(screen.getByText('Weekly balance check · Sun')).toBeTruthy();
    fireEvent(screen.getByTestId('reminder-switch-lunch'), 'valueChange', false);
    await waitFor(async () => expect((await saved()).find((r) => r.id === 'lunch').on).toBe(false));

    fireEvent.press(screen.getByRole('button', { name: /^Anything you paid today\?/ }));
    fireEvent.press(screen.getByTestId('reminder-day-evening-0')); // Sunday off
    await waitFor(async () =>
      expect((await saved()).find((r) => r.id === 'evening').days).toEqual([1, 2, 3, 4, 5, 6])
    );
    expect(await screen.findByText('Anything you paid today? · Mon, Tue, Wed, Thu, Fri, Sat')).toBeTruthy();
  });

  test('add a reminder, then delete it after confirming', async () => {
    const alert = jest.spyOn(RN.Alert, 'alert').mockImplementation(() => {});
    const S = Reminders();
    render(<S navigation={nav()} />);
    await screen.findByText('1:30 pm');
    await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Add reminder' })));
    await waitFor(async () => expect(await saved()).toHaveLength(4));
    expect(screen.getAllByText('6:00 pm')).toHaveLength(2); // title and the open Time row
    fireEvent.press(screen.getByRole('button', { name: 'Delete' }));
    const [, , buttons] = alert.mock.calls.find((c) => c[0] === 'Delete reminder?');
    await act(async () => buttons.find((b) => b.text === 'Delete').onPress());
    await waitFor(async () => expect(await saved()).toHaveLength(3));
  });

  test('Quiet when logged can be turned off; Balance check now opens the check', async () => {
    const n = nav();
    const S = Reminders();
    render(<S navigation={n} />);
    await screen.findByText('1:30 pm');
    fireEvent(screen.getByTestId('quiet-switch'), 'valueChange', false);
    await waitFor(async () => expect(await Storage.getItem('log_reminders_quiet')).toBe('false'));
    fireEvent.press(screen.getByRole('button', { name: /^Balance check now/ }));
    expect(n.navigate).toHaveBeenCalledWith('BalanceCheck');
  });
});

describe('Balance check screen', () => {
  const Check = () => require('../../screens/BalanceCheckScreen').default;
  const ACCOUNTS = [
    { id: 'axis', name: 'Axis Bank', type: 'Bank Account', balance: 5000 },
    { id: 'cash', name: 'Cash', type: 'Cash', balance: 200 },
    { id: 'card', name: 'SBI Card', type: 'Credit Card', balance: -1000 },
  ];
  beforeEach(() => Storage.setItem('user_wealth_accounts', JSON.stringify(ACCOUNTS)));

  test('lists bank, wallet and cash only; shows the gap; Save gap records it', async () => {
    const alert = jest.spyOn(RN.Alert, 'alert').mockImplementation(() => {});
    const S = Check();
    render(<S navigation={nav()} />);
    expect(await screen.findByText('Axis Bank')).toBeTruthy();
    expect(screen.queryByText('SBI Card')).toBeNull();
    fireEvent.changeText(screen.getByTestId('balance-cash'), '200');
    expect(screen.getByText('Matches. Nothing missed.')).toBeTruthy();
    fireEvent.changeText(screen.getByTestId('balance-axis'), '4,660');
    expect(screen.getByText('₹340 not tracked')).toBeTruthy();
    fireEvent.press(screen.getByRole('button', { name: 'Save gap' }));
    const [, msg, buttons] = alert.mock.calls.find((c) => c[0] === 'Save the gap?');
    expect(msg).toMatch(/₹340 left Axis Bank/);
    await act(async () => buttons.find((b) => b.text === 'Save').onPress());
    expect(await screen.findByText('Saved. Balance now matches.')).toBeTruthy();
    const axis = JSON.parse(await Storage.getItem('user_wealth_accounts')).find((a) => a.id === 'axis');
    expect(axis.balance).toBe(4660);
    expect(await Storage.getItem('balance_check_last')).toBeTruthy();
  });

  test('a higher balance offers a correction; bad input says so; Add a payment prefills the account', async () => {
    const n = nav();
    const S = Check();
    render(<S navigation={n} />);
    await screen.findByText('Axis Bank');
    fireEvent.changeText(screen.getByTestId('balance-axis'), 'abc');
    expect(screen.getByText('Enter the balance (0 or more)')).toBeTruthy();
    fireEvent.changeText(screen.getByTestId('balance-axis'), '5100');
    expect(screen.getByText('₹100 more than tracked')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save correction' })).toBeTruthy();
    fireEvent.changeText(screen.getByTestId('balance-axis'), '4000');
    fireEvent.press(screen.getByRole('button', { name: 'Add a payment' }));
    expect(n.navigate).toHaveBeenCalledWith('AddTransaction', { prefill: { accountName: 'Axis Bank' } });
  });

  test('missed payments waiting: banner opens Review', async () => {
    await Storage.setItem('sms_missed', JSON.stringify({ items: [{ id: 'm1' }, { id: 'm2' }] }));
    const n = nav();
    const S = Check();
    render(<S navigation={n} />);
    expect(await screen.findByText('2 payments waiting in Review')).toBeTruthy();
    fireEvent.press(screen.getByRole('button', { name: 'Open Review' }));
    expect(n.navigate).toHaveBeenCalledWith('ReviewAccounts', { tab: 'missed' });
  });
});
