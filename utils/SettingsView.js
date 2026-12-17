/**
 * SettingsView (pure): the status line under each Settings row, so the screen can say what is on
 * and when it last ran without opening the row.
 */
import { formatDayTime } from './DateTime';
import { daysLabel, timeLabel } from './LogReminders';

const DAY = 86400000;
const ago = (iso, now) => {
  const t = iso ? new Date(iso).getTime() : NaN;
  if (!Number.isFinite(t)) return null;
  const days = Math.floor((now.getTime() - t) / DAY);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  return `${days} days ago`;
};

/** "Daily 1:30 pm, 8:30 pm · balance check Sun" · "All off" */
export const remindersLine = (list = []) => {
  const mins = (r) => r.hour * 60 + r.minute;
  const logs = list.filter((r) => r.on && r.kind !== 'balance').sort((a, b) => mins(a) - mins(b));
  const checks = list.filter((r) => r.on && r.kind === 'balance');
  const parts = [];
  if (logs.length) {
    const times = logs.slice(0, 3).map(timeLabel).join(', ');
    parts.push(logs.length > 3 ? `${times} +${logs.length - 3}` : times);
  }
  if (checks.length) parts.push(`balance check ${daysLabel(checks[0].days)}`);
  if (!parts.length) return 'All off';
  return parts.join(' · ').replace(/^./, (c) => c.toUpperCase());
};

/** "Last checked today" · "Never checked" */
export const balanceCheckLine = (iso, now = new Date()) => {
  const when = ago(iso, now);
  return when ? `Last checked ${when}` : 'Never checked';
};

/** "Checked 17 Dec, 3:40 pm" · "Reading bank emails…" · "Not connected" */
export const gmailLine = ({ connected, syncing, lastIso }, now = new Date()) => {
  if (syncing) return 'Reading bank emails…';
  if (!connected) return 'For payments under ₹500 that send no SMS';
  return lastIso ? `Checked ${formatDayTime(lastIso, now)}` : 'Connected, not checked yet';
};

/** "Last backup: today · Drive daily" · "Never backed up · Drive paused" */
export const backupLine = (backup, drive) => {
  const local = !backup ? null : backup.days === null ? 'Never backed up' : backup.label;
  const cloud =
    !drive || drive.state === 'unavailable' || drive.state === 'connect'
      ? null
      : drive.state === 'failing'
        ? 'Drive paused'
        : drive.state === 'off' || drive.state === 'passphrase'
          ? 'Drive off'
          : 'Drive daily';
  return [local, cloud].filter(Boolean).join(' · ') || null;
};

/** "AC" from "Asha B Chandra"; "?" when no name. */
export const initials = (name) => {
  const parts = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!parts.length) return '?';
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
};
