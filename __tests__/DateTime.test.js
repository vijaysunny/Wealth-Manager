import { combineDateTime, formatDay, formatTime, formatDayTime, isFuture } from '../utils/DateTime';

describe('combineDateTime', () => {
  test('day of the first, time of the second, seconds zeroed', () => {
    const d = combineDateTime(new Date(2026, 10, 30, 1, 2, 3), new Date(2020, 0, 1, 21, 45, 59, 500));
    expect([
      d.getFullYear(),
      d.getMonth(),
      d.getDate(),
      d.getHours(),
      d.getMinutes(),
      d.getSeconds(),
    ]).toEqual([2026, 10, 30, 21, 45, 0]);
    expect(d.getMilliseconds()).toBe(0);
  });
  test('across midnight and month/year ends', () => {
    const d = combineDateTime(new Date(2026, 11, 31, 23, 59), new Date(2026, 0, 1, 0, 1));
    expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()]).toEqual([
      2026, 11, 31, 0, 1,
    ]);
    const e = combineDateTime(new Date(2026, 1, 28), new Date(2026, 1, 1, 23, 30));
    expect([e.getMonth(), e.getDate(), e.getHours()]).toEqual([1, 28, 23]);
  });
  test('returns a new Date, accepts ISO strings', () => {
    const a = new Date(2026, 5, 1);
    const out = combineDateTime(a, new Date(2026, 5, 1, 9, 30));
    expect(out).not.toBe(a);
    expect(a.getHours()).toBe(0);
    const iso = combineDateTime(
      new Date(2026, 5, 2).toISOString(),
      new Date(2026, 5, 1, 9, 30).toISOString()
    );
    expect([iso.getDate(), iso.getHours(), iso.getMinutes()]).toEqual([2, 9, 30]);
  });
});

describe('formatting', () => {
  const now = new Date(2026, 10, 30, 12, 0);
  test('formatDay: this year has no year, another year does', () => {
    expect(formatDay(new Date(2026, 10, 30), now)).toBe('Mon, 30 Nov');
    expect(formatDay(new Date(2025, 10, 30), now)).toBe('Sun, 30 Nov 2025');
  });
  test('formatTime lowercase am/pm', () => {
    expect(formatTime(new Date(2026, 10, 30, 12, 4))).toBe('12:04 pm');
    expect(formatTime(new Date(2026, 10, 30, 0, 0))).toBe('12:00 am');
    expect(formatTime(new Date(2026, 10, 30, 9, 30))).toBe('9:30 am');
    expect(formatTime(new Date(2026, 10, 30, 23, 59))).toBe('11:59 pm');
  });
  test('formatDayTime', () => {
    expect(formatDayTime(new Date(2026, 10, 30, 12, 4), now)).toBe('30 Nov, 12:04 pm');
    expect(formatDayTime(new Date(2025, 0, 3, 7, 5), now)).toBe('3 Jan 2025, 7:05 am');
  });
  test('bad input gives empty strings', () => {
    expect(formatDay(null)).toBe('');
    expect(formatTime('nope')).toBe('');
    expect(formatDayTime(undefined)).toBe('');
  });
});

describe('isFuture', () => {
  const now = new Date(2026, 10, 30, 12, 0, 0);
  test('one-minute grace', () => {
    expect(isFuture(new Date(2026, 10, 30, 12, 0, 59), now)).toBe(false);
    expect(isFuture(new Date(2026, 10, 30, 12, 1, 0), now)).toBe(false);
    expect(isFuture(new Date(2026, 10, 30, 12, 1, 1), now)).toBe(true);
    expect(isFuture(new Date(2026, 10, 29), now)).toBe(false);
  });
  test('defaults now to the current time; invalid is not future', () => {
    expect(isFuture(new Date(Date.now() + 3600e3))).toBe(true);
    expect(isFuture('garbage', now)).toBe(false);
  });
});
