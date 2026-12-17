/**
 * SyncNow.js - Home "Sync now" and Review → Missed refresh: SMS first (utils/MissedSms), then the
 * banks' emails when Gmail is connected (GmailTracker.findMissedEmails). Both only list what they
 * find in Review → Missed; nothing is added by itself.
 * → { status (the SMS status), found, unreadable, mail: { status, read, found, error? } }
 */
import { findMissedSms, loadMissed } from './MissedSms';
import { syncGmailTransactions } from './GmailTracker';
import { needsReconnect } from './GoogleAuth';

const DAY = 86400000;

export const syncNow = async (opts = {}, d = {}) => {
  const { sms = findMissedSms, mail = syncGmailTransactions, load = loadMissed, now = Date.now } = d;
  const smsResult = await sms(opts).catch(() => ({ status: 'scan_failed' }));
  // "Last 30 days" / "Since a date" apply to email too (never before the Gmail start date)
  const since = opts.since || (opts.days ? new Date(now() - opts.days * DAY).toISOString() : null);
  const mailResult = await mail(since ? { since } : {}).catch((e) => ({
    status: 'error',
    error: e?.message,
  }));
  const state = await load();
  return {
    status: smsResult.status,
    found: state.items.length,
    unreadable: state.unreadable.length,
    mail: {
      ...mailResult,
      reconnect: !!mailResult.wasConnected || needsReconnect(mailResult.error),
    },
  };
};
