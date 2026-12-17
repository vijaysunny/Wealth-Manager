/**
 * DriveBackup.js - encrypted backups to the owner's Google Drive.
 *
 * - Scope drive.file: the app only sees files it created itself (folder "WealthManager Backups").
 * - Always encrypted (same envelope as EncryptedBackup). The PBKDF2 key is derived once when the
 *   passphrase is set and kept in SecureStore; the passphrase itself is never stored.
 * - Auto: at most once a day from the background task and the foreground catch-up.
 * - Keeps the newest backup of each of the last 7 days and of each of the last 4 weeks.
 * - A successful upload counts as a backup (last_backup_at), so the 30-day reminder stays quiet.
 * Settings and status are device-local and not part of the backup itself.
 */
import * as SecureStore from 'expo-secure-store';
import * as Notifications from 'expo-notifications';
import AsyncStorage from '../data/Storage';
import { buildFullBackup } from './BackupService';
import { LAST_BACKUP_KEY } from './BackupReminder';
import {
  decryptBackup,
  decryptBackupWithKey,
  deriveBackupKey,
  encryptBackupWithKey,
} from './EncryptedBackup';
import { DRIVE_SCOPE, googleFetch, hasScope, isGoogleConfigured, needsReconnect } from './GoogleAuth';

export const DRIVE_SETTINGS_KEY = 'drive_backup_settings'; // { enabled, includeFiles }
export const DRIVE_STATUS_KEY = 'drive_backup_status'; // { lastAt, fileName, bytes, missing, lastError, lastErrorAt }
export const DRIVE_KEY_KEY = 'drive_backup_key'; // SecureStore: { salt, key } hex
const NOTIFIED_KEY = 'drive_backup_notified_at';
export const FOLDER_NAME = 'WealthManager Backups';
export const AUTO_EVERY_MS = 20 * 3600000; // "daily", with slack for when the OS runs the task
const RETRY_AFTER_MS = 3600000;
export const FAILING_AFTER_MS = 2 * 86400000;
const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

// ---------- pure helpers ----------

const pad = (n) => String(n).padStart(2, '0');
const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** Monday of the date's week, local time. */
const weekKey = (d) => {
  const m = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  m.setDate(m.getDate() - ((m.getDay() + 6) % 7));
  return dayKey(m);
};

export const backupFileName = (now = new Date()) =>
  `wealthmanager-${dayKey(now)}-${pad(now.getHours())}${pad(now.getMinutes())}.json`;

/**
 * Ids to delete: everything except the newest file of each of the 7 most recent days with a
 * backup and of each of the 4 most recent weeks. The newest file is always kept.
 */
export const filesToPrune = (files = [], { days = 7, weeks = 4 } = {}) => {
  const sorted = files
    .filter((f) => f?.id && Number.isFinite(new Date(f.createdTime).getTime()))
    .sort((a, b) => new Date(b.createdTime) - new Date(a.createdTime));
  const keep = new Set();
  const pick = (keyOf, limit) => {
    const seen = new Set();
    for (const f of sorted) {
      const k = keyOf(new Date(f.createdTime));
      if (seen.has(k)) continue;
      if (seen.size >= limit) break;
      seen.add(k);
      keep.add(f.id);
    }
  };
  pick(dayKey, days);
  pick(weekKey, weeks);
  return sorted.filter((f) => !keep.has(f.id)).map((f) => f.id);
};

export const isDue = (settings, status, now = Date.now()) => {
  if (!settings?.enabled) return false;
  const last = new Date(status?.lastAt || 0).getTime() || 0;
  if (now - last < AUTO_EVERY_MS) return false;
  const lastError = new Date(status?.lastErrorAt || 0).getTime() || 0;
  return !(lastError > last && now - lastError < RETRY_AFTER_MS);
};

const errorText = (code) =>
  ({
    token_expired: 'Google sign-in expired. Reconnect Google to keep backing up.',
    not_authenticated: 'Google is not connected.',
    drive_not_connected: 'Google Drive is not connected.',
    no_passphrase: 'Set a backup passphrase first.',
  })[code] || code;

/**
 * What the Backup screen and Home show. state: 'unavailable' | 'connect' | 'passphrase' | 'off' |
 * 'ok' | 'waiting' | 'failing'. alert = true when Home should warn.
 */
export const driveBackupView = ({ configured, connected, hasKey, settings, status }, now = Date.now()) => {
  if (!configured) return { state: 'unavailable', alert: false };
  if (!connected)
    // Auto backup was on, so the sign-in was lost (Google's 7-day expiry in Testing): warn.
    return settings?.enabled
      ? {
          state: 'failing',
          alert: true,
          reconnect: true,
          lastAt: status?.lastAt ? new Date(status.lastAt).getTime() : null,
          title: 'Drive backup paused',
          error: errorText('token_expired'),
        }
      : { state: 'connect', alert: false, title: 'Back up to Google Drive' };
  if (!hasKey) return { state: 'passphrase', alert: false, title: 'Set a backup passphrase' };
  const last = status?.lastAt ? new Date(status.lastAt).getTime() : null;
  const lastError = status?.lastErrorAt ? new Date(status.lastErrorAt).getTime() : null;
  const failing = !!lastError && (!last || lastError > last);
  const reconnect = failing && needsReconnect(status.lastError);
  const base = {
    lastAt: last,
    reconnect,
    error: failing ? errorText(status.lastError) : null,
  };
  if (!settings?.enabled) return { ...base, state: 'off', alert: false };
  if (failing && (reconnect || !last || now - last > FAILING_AFTER_MS))
    return { ...base, state: 'failing', alert: true, title: 'Drive backup paused' };
  return { ...base, state: last ? 'ok' : 'waiting', alert: false };
};

// ---------- storage ----------

const readJson = async (key, fallback) => {
  try {
    return JSON.parse((await AsyncStorage.getItem(key)) || 'null') ?? fallback;
  } catch {
    return fallback;
  }
};
export const getDriveSettings = () => readJson(DRIVE_SETTINGS_KEY, { enabled: false, includeFiles: false });
export const setDriveSettings = async (patch) => {
  const next = { ...(await getDriveSettings()), ...patch };
  await AsyncStorage.setItem(DRIVE_SETTINGS_KEY, JSON.stringify(next));
  return next;
};
export const getDriveStatus = () => readJson(DRIVE_STATUS_KEY, {});
const patchStatus = async (patch) => {
  const next = { ...(await getDriveStatus()), ...patch };
  await AsyncStorage.setItem(DRIVE_STATUS_KEY, JSON.stringify(next));
  return next;
};
const loadKey = async () => {
  try {
    return JSON.parse((await SecureStore.getItemAsync(DRIVE_KEY_KEY)) || 'null');
  } catch {
    return null;
  }
};
export const hasDrivePassphrase = async () => !!(await loadKey())?.key;
/** Slow (PBKDF2): show a spinner. Backups made after this use the new passphrase. */
export const setDrivePassphrase = async (passphrase) => {
  const k = deriveBackupKey(passphrase);
  await SecureStore.setItemAsync(DRIVE_KEY_KEY, JSON.stringify(k));
};
export const isDriveConnected = async () => isGoogleConfigured() && hasScope(DRIVE_SCOPE);

/** Everything the UI needs in one call. */
export const loadDriveState = async () => {
  const configured = isGoogleConfigured();
  const [connected, hasKey, settings, status] = await Promise.all([
    configured ? hasScope(DRIVE_SCOPE) : false,
    hasDrivePassphrase(),
    getDriveSettings(),
    getDriveStatus(),
  ]);
  return { configured, connected, hasKey, settings, status };
};

// ---------- Drive API ----------

const drive = async (url, init) => {
  const res = await googleFetch(url, init);
  if (res.status === 403) {
    const body = await res.text().catch(() => '');
    if (/insufficient|scope/i.test(body)) throw new Error('drive_not_connected');
  }
  if (!res.ok) throw new Error(`Google Drive error ${res.status}`);
  return res;
};
const q = (s) => encodeURIComponent(s);

const findFolder = async () => {
  const query = `name='${FOLDER_NAME}' and mimeType='${FOLDER_MIME}' and trashed=false`;
  const res = await drive(`${API}/files?q=${q(query)}&spaces=drive&fields=files(id)&pageSize=1`);
  return (await res.json()).files?.[0]?.id || null;
};
const ensureFolder = async () => {
  const found = await findFolder();
  if (found) return found;
  const res = await drive(`${API}/files?fields=id`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: FOLDER_NAME, mimeType: FOLDER_MIME }),
  });
  return (await res.json()).id;
};

const uploadFile = async (folderId, name, content) => {
  const boundary = `wm${Date.now().toString(36)}`;
  const meta = { name, parents: [folderId], mimeType: 'application/json' };
  const body =
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n` +
    `--${boundary}\r\nContent-Type: application/json\r\n\r\n${content}\r\n--${boundary}--`;
  const res = await drive(`${UPLOAD}/files?uploadType=multipart&fields=id,name,size,createdTime`, {
    method: 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body,
  });
  return res.json();
};

/** Backups in the app's folder, newest first: [{ id, name, size, createdTime }]. */
export const listDriveBackups = async () => {
  const folderId = await findFolder();
  if (!folderId) return [];
  const files = [];
  let pageToken = '';
  do {
    const res = await drive(
      `${API}/files?q=${q(`'${folderId}' in parents and trashed=false`)}&orderBy=createdTime desc` +
        `&fields=nextPageToken,files(id,name,size,createdTime)&pageSize=100` +
        (pageToken ? `&pageToken=${q(pageToken)}` : '')
    );
    const page = await res.json();
    files.push(...(page.files || []));
    pageToken = page.nextPageToken || '';
  } while (pageToken);
  return files;
};

const pruneOld = async () => {
  for (const id of filesToPrune(await listDriveBackups()))
    await drive(`${API}/files/${id}`, { method: 'DELETE' });
};

/**
 * Download and decrypt one backup. Uses the saved key when this phone made it; otherwise
 * the passphrase is needed (throws 'need_passphrase').
 */
export const readDriveBackup = async (id, passphrase = '') => {
  const res = await drive(`${API}/files/${id}?alt=media`);
  let envelope;
  try {
    envelope = JSON.parse(await res.text());
  } catch {
    throw new Error('This Drive file is not a WealthManager backup.');
  }
  if (!envelope?.encrypted) return envelope;
  const saved = await loadKey();
  if (saved?.key && saved.salt === envelope.salt) {
    try {
      return decryptBackupWithKey(envelope, saved.key);
    } catch {
      /* fall through to the typed passphrase */
    }
  }
  if (!passphrase) throw new Error('need_passphrase');
  return decryptBackup(envelope, passphrase);
};

// ---------- backup ----------

let running = null;

const notifyPaused = async (now) => {
  const last = Number(await AsyncStorage.getItem(NOTIFIED_KEY)) || 0;
  if (now - last < 86400000) return;
  await AsyncStorage.setItem(NOTIFIED_KEY, String(now));
  await Notifications.scheduleNotificationAsync({
    content: {
      title: 'Drive backup paused',
      body: 'Google sign-in expired. Open Backup & restore and tap Reconnect Google.',
      data: { screen: 'Backup' },
    },
    trigger: null,
  }).catch(() => {});
};

const runBackup = async (now) => {
  try {
    if (!(await isDriveConnected())) throw new Error('drive_not_connected');
    const key = await loadKey();
    if (!key?.key) throw new Error('no_passphrase');
    const settings = await getDriveSettings();
    const { data, missing } = await buildFullBackup({ includeAttachments: !!settings.includeFiles });
    const content = JSON.stringify(encryptBackupWithKey(data, key));
    const folderId = await ensureFolder();
    const file = await uploadFile(folderId, backupFileName(new Date(now)), content);
    const at = new Date(now).toISOString();
    await patchStatus({
      lastAt: at,
      fileName: file.name,
      bytes: Number(file.size) || content.length,
      missing,
      lastError: null,
      lastErrorAt: null,
    });
    await AsyncStorage.setItem(LAST_BACKUP_KEY, at);
    await AsyncStorage.removeItem(NOTIFIED_KEY);
    await pruneOld().catch(() => {}); // a failed clean-up never fails the backup
    return { success: true, fileName: file.name, missing };
  } catch (error) {
    const code = error?.message || String(error);
    await patchStatus({ lastError: code, lastErrorAt: new Date(now).toISOString() });
    return { success: false, error: code, message: errorText(code) };
  }
};

/** Back up now. One at a time; a second call joins the running one. */
export const backupToDrive = ({ now = Date.now() } = {}) => {
  if (!running)
    running = runBackup(now).finally(() => {
      running = null;
    });
  return running;
};

/** Called by the background task and the foreground catch-up. Never throws. */
export const maybeAutoBackup = async (now = Date.now()) => {
  try {
    if (!isGoogleConfigured()) return { skipped: 'not_configured' };
    const [settings, status] = await Promise.all([getDriveSettings(), getDriveStatus()]);
    if (!isDue(settings, status, now)) return { skipped: 'not_due' };
    const result = await backupToDrive({ now });
    if (!result.success && (needsReconnect(result.error) || result.error === 'drive_not_connected'))
      await notifyPaused(now);
    return result;
  } catch (error) {
    return { success: false, error: error?.message || String(error) };
  }
};
