/**
 * Phase 15 A3: date + time helpers (pure, local time). Used by Add/Edit transaction, list rows and
 * Review. Times read "12:04 pm" (en-IN style, lowercase am/pm).
 */
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const toDate = (d) => {
  if (d == null) return null;
  const x = d instanceof Date ? d : new Date(d);
  return Number.isNaN(x.getTime()) ? null : x;
};

/** The calendar day of datePart with the hours/minutes of timePart (seconds 0), as a new Date. */
export const combineDateTime = (datePart, timePart) => {
  const d = toDate(datePart);
  const t = toDate(timePart);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), t.getHours(), t.getMinutes(), 0, 0);
};

const dayMonth = (d, now) =>
  `${d.getDate()} ${MONTHS[d.getMonth()]}${d.getFullYear() !== now.getFullYear() ? ` ${d.getFullYear()}` : ''}`;

/** "Mon, 30 Nov" ("Mon, 30 Nov 2025" in another year). */
export const formatDay = (value, now = new Date()) => {
  const d = toDate(value);
  return d ? `${DAYS[d.getDay()]}, ${dayMonth(d, now)}` : '';
};

/** "12:04 pm". */
export const formatTime = (value) => {
  const d = toDate(value);
  if (!d) return '';
  const h = d.getHours();
  return `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
};

/** "30 Nov, 12:04 pm". */
export const formatDayTime = (value, now = new Date()) => {
  const d = toDate(value);
  return d ? `${dayMonth(d, now)}, ${formatTime(d)}` : '';
};

/** True when d is more than a minute after now. */
export const isFuture = (value, now = new Date()) => {
  const d = toDate(value);
  return d ? d.getTime() > toDate(now).getTime() + 60000 : false;
};
