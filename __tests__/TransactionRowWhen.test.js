jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
import { rowWhen } from '../components/ui/TransactionRow';

describe('rowWhen (Phase 15 A3)', () => {
  const at = (h, m) => ({ fullDate: new Date(new Date().getFullYear(), 10, 30, h, m).toISOString() });
  test('grouped by day: only the time', () => {
    expect(rowWhen(at(12, 4), false)).toBe('12:04 pm');
  });
  test('flat: day and time', () => {
    expect(rowWhen(at(9, 30), true)).toBe('30 Nov, 9:30 am');
  });
  test('a date-only row (midnight) shows no time', () => {
    expect(rowWhen(at(0, 0), false)).toBeNull();
    expect(rowWhen(at(0, 0), true)).toBe('30 Nov');
  });
  test('no fullDate: the stored date in flat lists, nothing when grouped', () => {
    expect(rowWhen({ date: '1 Jan 2025' }, true)).toBe('1 Jan 2025');
    expect(rowWhen({}, true)).toBeNull();
    expect(rowWhen({ date: 'x' }, false)).toBeNull();
  });
});
