import { findSms } from '../components/RealSmsReader';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('react-native-get-sms-android', () => ({ list: jest.fn() }));

const AT = new Date('2026-11-27T10:00:00Z').getTime();
const msg = (dt, body, address = 'AX-AXISBK') => ({ _id: dt, date: AT + dt, address, body });

test('returns the first message in ±2 minutes whose amount matches', async () => {
  const list = jest.fn(async () => [
    msg(-5 * 60000, 'Rs.349.00 debited from A/c XX0973 to SWIGGY'),
    msg(30000, 'Rs.100.00 debited from A/c XX0973 to ZEPTO'),
    msg(60000, 'Rs.349.00 debited from A/c XX0973 on 27-11-26 to VPA swiggy@icici'),
  ]);
  const out = await findSms({ at: new Date(AT).toISOString(), amount: 349 }, list);
  expect(list).toHaveBeenCalledWith(AT - 120000, 0, 200);
  expect(out).toEqual({ sender: 'AX-AXISBK', body: expect.stringMatching(/swiggy@icici/) });
});

test('no match, bad input and read errors give null', async () => {
  expect(
    await findSms({ at: AT, amount: 5 }, async () => [msg(0, 'Rs.349.00 debited from A/c XX0973')])
  ).toBeNull();
  expect(await findSms({ at: 'nope', amount: 5 }, jest.fn())).toBeNull();
  expect(await findSms({ at: AT, amount: 0 }, jest.fn())).toBeNull();
  expect(
    await findSms({ at: AT, amount: 5 }, async () => {
      throw new Error('x');
    })
  ).toBeNull();
  expect(await findSms({ at: AT, amount: 5 }, async () => null)).toBeNull();
  expect(await findSms()).toBeNull();
});

test('the real reader needs permission (not android in tests)', async () => {
  expect(await findSms({ at: AT, amount: 5 })).toBeNull();
});
