/* eslint-disable import/first -- jest.mock must come before the imports it replaces */
const mockStore = new Map();
const mockSecure = new Map();
jest.mock('../data/Storage', () => ({
  __esModule: true,
  default: {
    getItem: async (k) => (mockStore.has(k) ? mockStore.get(k) : null),
    setItem: async (k, v) => void mockStore.set(k, String(v)),
    removeItem: async (k) => void mockStore.delete(k),
  },
}));
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (k) => mockSecure.get(k) ?? null,
  setItemAsync: async (k, v) => void mockSecure.set(k, v),
  deleteItemAsync: async (k) => void mockSecure.delete(k),
}));
jest.mock('expo-crypto', () => ({
  getRandomBytes: (count) => Uint8Array.from(require('crypto').randomBytes(count)),
}));
jest.mock('expo-notifications', () => ({ scheduleNotificationAsync: jest.fn(async () => 'n1') }));
jest.mock('../utils/BackupService', () => ({
  buildFullBackup: jest.fn(async ({ includeAttachments }) => ({
    data: { app: 'WealthManager', transactions: [{ id: 1, amount: 5 }], withFiles: includeAttachments },
    missing: 0,
  })),
}));
const mockAuth = { connected: true, configured: true };
jest.mock('../utils/GoogleAuth', () => ({
  DRIVE_SCOPE: 'drive.file',
  isGoogleConfigured: () => mockAuth.configured,
  hasScope: async () => mockAuth.connected,
  needsReconnect: (e) => ['token_expired', 'not_authenticated'].includes(e?.message || e),
  googleFetch: jest.fn(),
}));

import * as Notifications from 'expo-notifications';
import { googleFetch } from '../utils/GoogleAuth';
import { buildFullBackup } from '../utils/BackupService';
import { decryptBackup } from '../utils/EncryptedBackup';
import {
  AUTO_EVERY_MS,
  DRIVE_STATUS_KEY,
  backupFileName,
  backupToDrive,
  driveBackupView,
  filesToPrune,
  isDue,
  listDriveBackups,
  loadDriveState,
  maybeAutoBackup,
  readDriveBackup,
  setDrivePassphrase,
  setDriveSettings,
} from '../utils/DriveBackup';

const PASS = 'correct horse battery';
const json = (body, status = 200) => ({
  ok: status < 300,
  status,
  json: async () => body,
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});

/** A tiny fake Drive: one folder, files with createdTime. */
const fakeDrive = () => {
  const d = { folder: null, files: [], uploads: [], deleted: [] };
  googleFetch.mockImplementation(async (url, init = {}) => {
    const method = init.method || 'GET';
    if (url.includes('/upload/drive/v3/files')) {
      const content = init.body.split('\r\n\r\n')[2].split('\r\n--')[0];
      const name = JSON.parse(init.body.split('\r\n\r\n')[1].split('\r\n')[0]).name;
      const file = {
        id: `f${d.files.length + 1}`,
        name,
        size: String(content.length),
        createdTime: new Date().toISOString(),
        content,
      };
      d.files.push(file);
      d.uploads.push(file);
      return json(file);
    }
    if (method === 'DELETE') {
      const id = url.split('/files/')[1];
      d.deleted.push(id);
      d.files = d.files.filter((f) => f.id !== id);
      return json({}, 204);
    }
    if (method === 'POST') {
      d.folder = 'folder1';
      return json({ id: d.folder });
    }
    if (url.includes('alt=media')) {
      const id = url.split('/files/')[1].split('?')[0];
      return json(d.files.find((f) => f.id === id).content);
    }
    const q = decodeURIComponent(url);
    if (q.includes("mimeType='application/vnd.google-apps.folder'"))
      return json({ files: d.folder ? [{ id: d.folder }] : [] });
    return json({ files: [...d.files].sort((a, b) => (a.createdTime < b.createdTime ? 1 : -1)) });
  });
  return d;
};

beforeEach(() => {
  mockStore.clear();
  mockSecure.clear();
  mockAuth.connected = true;
  mockAuth.configured = true;
  jest.clearAllMocks();
});

describe('filesToPrune', () => {
  const at = (iso, id = iso) => ({ id, createdTime: iso });
  test('keeps the newest of each of the last 7 days and 4 weeks', () => {
    // one backup a day for 40 days, ending Thu 17 Dec 2026
    const files = Array.from({ length: 40 }, (_, i) => {
      const d = new Date(2026, 11, 17, 2, 0);
      d.setDate(d.getDate() - i);
      return at(d.toISOString(), `d${i}`);
    });
    const del = filesToPrune(files);
    const kept = files.map((f) => f.id).filter((id) => !del.includes(id));
    // 7 daily (d0..d6) + newest of 4 weeks: d0 (this week), Sun 13 Dec = d4, Sun 6 Dec = d11, Sun 29 Nov = d18
    expect(kept).toEqual(['d0', 'd1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd11', 'd18']);
  });
  test('several backups on one day keep only the newest of that day', () => {
    const files = [at('2026-12-17T10:00:00', 'late'), at('2026-12-17T02:00:00', 'early')];
    expect(filesToPrune(files)).toEqual(['early']);
  });
  test('ignores junk and never deletes a lone backup', () => {
    expect(filesToPrune([at('2026-12-17T10:00:00', 'only'), { id: 'x' }, null])).toEqual([]);
    expect(filesToPrune()).toEqual([]);
  });
});

test('backupFileName is sortable and local', () => {
  expect(backupFileName(new Date(2026, 11, 7, 2, 5))).toBe('wealthmanager-2026-12-07-0205.json');
});

describe('isDue', () => {
  const now = Date.parse('2026-12-17T12:00:00Z');
  test('off, recent, or just failed: not due', () => {
    expect(isDue({ enabled: false }, {}, now)).toBe(false);
    expect(isDue({ enabled: true }, { lastAt: new Date(now - 3600000).toISOString() }, now)).toBe(false);
    expect(isDue({ enabled: true }, { lastErrorAt: new Date(now - 600000).toISOString() }, now)).toBe(false);
  });
  test('never backed up, a day old, or failed over an hour ago: due', () => {
    expect(isDue({ enabled: true }, {}, now)).toBe(true);
    expect(isDue({ enabled: true }, { lastAt: new Date(now - AUTO_EVERY_MS).toISOString() }, now)).toBe(true);
    expect(isDue({ enabled: true }, { lastErrorAt: new Date(now - 2 * 3600000).toISOString() }, now)).toBe(
      true
    );
  });
});

describe('driveBackupView', () => {
  const now = Date.parse('2026-12-17T12:00:00Z');
  const base = { configured: true, connected: true, hasKey: true, settings: { enabled: true }, status: {} };
  const ago = (h) => new Date(now - h * 3600000).toISOString();
  test('setup states', () => {
    expect(driveBackupView({ configured: false }).state).toBe('unavailable');
    expect(driveBackupView({ ...base, connected: false, settings: {} }).state).toBe('connect');
    expect(driveBackupView({ ...base, hasKey: false }).state).toBe('passphrase');
    expect(driveBackupView({ ...base, settings: { enabled: false } }).state).toBe('off');
    expect(driveBackupView(base, now)).toMatchObject({ state: 'waiting', alert: false });
    expect(driveBackupView({ ...base, status: { lastAt: ago(3) } }, now)).toMatchObject({
      state: 'ok',
      alert: false,
    });
  });
  test('sign-in lost while auto backup is on: alert with Reconnect', () => {
    expect(driveBackupView({ ...base, connected: false }, now)).toMatchObject({
      state: 'failing',
      alert: true,
      reconnect: true,
    });
  });
  test('a single network failure after a recent backup is quiet; days of failures alert', () => {
    const quiet = driveBackupView(
      { ...base, status: { lastAt: ago(20), lastErrorAt: ago(1), lastError: 'Google Drive error 503' } },
      now
    );
    expect(quiet).toMatchObject({ state: 'ok', alert: false, error: 'Google Drive error 503' });
    const loud = driveBackupView(
      { ...base, status: { lastAt: ago(72), lastErrorAt: ago(1), lastError: 'Google Drive error 503' } },
      now
    );
    expect(loud).toMatchObject({ state: 'failing', alert: true, reconnect: false });
  });
});

describe('backup to Drive', () => {
  test('needs a passphrase and a Drive connection', async () => {
    expect(await backupToDrive()).toMatchObject({ success: false, error: 'no_passphrase' });
    mockAuth.connected = false;
    expect(await backupToDrive()).toMatchObject({ success: false, error: 'drive_not_connected' });
    expect(googleFetch).not.toHaveBeenCalled();
  });

  test('uploads an encrypted backup into the app folder, records status and counts as a backup', async () => {
    const d = fakeDrive();
    await setDrivePassphrase(PASS);
    await setDriveSettings({ enabled: true, includeFiles: true });
    const r = await backupToDrive();
    expect(r).toMatchObject({ success: true, missing: 0 });
    expect(buildFullBackup).toHaveBeenCalledWith({ includeAttachments: true });
    expect(d.folder).toBe('folder1');
    const envelope = JSON.parse(d.uploads[0].content);
    expect(d.uploads[0].content).not.toContain('transactions');
    expect(decryptBackup(envelope, PASS)).toMatchObject({ transactions: [{ id: 1, amount: 5 }] });
    expect(mockStore.get('last_backup_at')).toBeTruthy();
    expect(JSON.parse(mockStore.get(DRIVE_STATUS_KEY))).toMatchObject({
      lastError: null,
      fileName: r.fileName,
    });
    // a second backup reuses the folder (one POST only)
    await backupToDrive();
    expect(
      googleFetch.mock.calls.filter(([u, i]) => i?.method === 'POST' && !u.includes('upload'))
    ).toHaveLength(1);
  });

  test('a failure is recorded and does not touch last_backup_at', async () => {
    await setDrivePassphrase(PASS);
    googleFetch.mockResolvedValue(json({}, 500));
    const r = await backupToDrive();
    expect(r).toMatchObject({ success: false, error: 'Google Drive error 500' });
    expect(JSON.parse(mockStore.get(DRIVE_STATUS_KEY)).lastErrorAt).toBeTruthy();
    expect(mockStore.get('last_backup_at')).toBeUndefined();
  });

  test('a 403 for missing scope asks to connect Drive', async () => {
    await setDrivePassphrase(PASS);
    googleFetch.mockResolvedValue(json('Request had insufficient authentication scopes.', 403));
    expect(await backupToDrive()).toMatchObject({ error: 'drive_not_connected' });
  });

  test('old backups are pruned after an upload', async () => {
    const d = fakeDrive();
    d.folder = 'folder1';
    d.files = [
      { id: 'old1', createdTime: '2026-12-17T01:00:00.000Z', content: '{}' },
      { id: 'old2', createdTime: '2026-12-17T00:30:00.000Z', content: '{}' },
    ];
    await setDrivePassphrase(PASS);
    await backupToDrive();
    expect(d.deleted.sort()).toEqual(['old1', 'old2']);
    expect(await listDriveBackups()).toHaveLength(1);
  });
});

describe('restore from Drive', () => {
  test('this phone decrypts with the saved key; another passphrase is asked for', async () => {
    const d = fakeDrive();
    await setDrivePassphrase(PASS);
    await backupToDrive();
    const id = d.uploads[0].id;
    expect(await readDriveBackup(id)).toMatchObject({ transactions: [{ id: 1 }] });
    // new phone: a different saved key
    await setDrivePassphrase('another passphrase');
    await expect(readDriveBackup(id)).rejects.toThrow('need_passphrase');
    await expect(readDriveBackup(id, 'wrong passphrase!')).rejects.toThrow('Wrong passphrase');
    expect(await readDriveBackup(id, PASS)).toMatchObject({ transactions: [{ id: 1 }] });
  });
  test('a non-backup file is refused', async () => {
    googleFetch.mockResolvedValue(json('not json'));
    await expect(readDriveBackup('x')).rejects.toThrow('not a WealthManager backup');
  });
});

describe('maybeAutoBackup', () => {
  test('skips when not configured or not due', async () => {
    mockAuth.configured = false;
    expect(await maybeAutoBackup()).toEqual({ skipped: 'not_configured' });
    mockAuth.configured = true;
    expect(await maybeAutoBackup()).toEqual({ skipped: 'not_due' }); // off by default
  });
  test('runs when due and stays quiet until the next day', async () => {
    fakeDrive();
    await setDrivePassphrase(PASS);
    await setDriveSettings({ enabled: true });
    const now = Date.now();
    expect(await maybeAutoBackup(now)).toMatchObject({ success: true });
    expect(await maybeAutoBackup(now + 3600000)).toEqual({ skipped: 'not_due' });
  });
  test('lost sign-in notifies once a day', async () => {
    await setDrivePassphrase(PASS);
    await setDriveSettings({ enabled: true });
    mockAuth.connected = false;
    const now = Date.now();
    await maybeAutoBackup(now);
    await maybeAutoBackup(now + 2 * 3600000); // retried after an hour, no second notification
    expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledTimes(1);
    expect(Notifications.scheduleNotificationAsync.mock.calls[0][0].content).toMatchObject({
      title: 'Drive backup paused',
      data: { screen: 'Backup' },
    });
  });
});

test('loadDriveState gathers what the card needs', async () => {
  await setDrivePassphrase(PASS);
  expect(await loadDriveState()).toMatchObject({
    configured: true,
    connected: true,
    hasKey: true,
    settings: { enabled: false, includeFiles: false },
    status: {},
  });
});
