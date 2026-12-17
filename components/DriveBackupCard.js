/**
 * DriveBackupCard - Backup & restore → Google Drive: connect, passphrase, daily switch,
 * include files, back up now, restore from a Drive backup (handed to onRestore for the usual
 * Merge / Replace confirm). Hidden when no Google client is configured.
 */
import React, { useCallback, useState } from 'react';
import { Alert, Text, TextInput, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { useTokens } from './Theme';
import { fonts, radius, space } from './tokens';
import { AppButton, AppSwitch, Banner, Card, ListRow, Section } from './ui';
import { DRIVE_SCOPE, signInWithGoogle } from '../utils/GoogleAuth';
import {
  backupToDrive,
  driveBackupView,
  listDriveBackups,
  loadDriveState,
  readDriveBackup,
  setDrivePassphrase,
  setDriveSettings,
} from '../utils/DriveBackup';
import { formatDayTime } from '../utils/DateTime';
import { sizeLabel } from '../utils/Attachments';
import { suppressNextLock } from '../utils/LockSuppress';

const CANCELLED = ['cancel', 'dismiss', 'locked'];
// PBKDF2 blocks the JS thread for a few seconds: let the spinner paint first.
const nextFrame = () => new Promise((r) => setTimeout(r, 50));

export default function DriveBackupCard({ onRestore }) {
  const t = useTokens();
  const [state, setState] = useState(null);
  const [busy, setBusy] = useState(null);
  const [pass, setPass] = useState('');
  const [changing, setChanging] = useState(false);
  const [files, setFiles] = useState(null);
  const [restorePass, setRestorePass] = useState('');
  const [askPass, setAskPass] = useState(false);

  const load = useCallback(async () => setState(await loadDriveState()), []);
  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  if (!state?.configured) return null;
  const view = driveBackupView(state);

  const run = async (label, task) => {
    if (busy) return;
    setBusy(label);
    try {
      await task();
    } catch (e) {
      Alert.alert('Could not complete', e.message);
    } finally {
      setBusy(null);
      load();
    }
  };

  const connect = () =>
    run('connect', async () => {
      suppressNextLock();
      const r = await signInWithGoogle([DRIVE_SCOPE]);
      if (r.success || CANCELLED.includes(r.error)) return;
      Alert.alert(
        'Could not connect',
        r.error === 'scope_denied'
          ? 'Allow access to "the specific Google Drive files you use with this app" so backups can be saved.'
          : r.error
      );
    });

  const savePass = () =>
    run('key', async () => {
      await nextFrame();
      await setDrivePassphrase(pass);
      setRestorePass(pass); // a new phone usually restores with the same passphrase next
      setPass('');
      setChanging(false);
      if (!state.hasKey) await setDriveSettings({ enabled: true });
      Alert.alert(
        'Passphrase saved',
        'Write it down. You need it to restore on a new phone; it cannot be recovered.'
      );
    });

  const backupNow = () =>
    run('backup', async () => {
      const r = await backupToDrive();
      if (!r.success) return Alert.alert('Backup failed', r.message);
      Alert.alert(
        'Backed up',
        `Saved ${r.fileName} to Google Drive.` +
          (r.missing ? `\n${r.missing} attached file(s) were not found and are left out.` : '')
      );
    });

  const showBackups = () => run('list', async () => setFiles(await listDriveBackups()));

  const restoreFile = (file) =>
    run('restore', async () => {
      try {
        onRestore(await readDriveBackup(file.id, restorePass));
        setRestorePass('');
      } catch (e) {
        if (e.message !== 'need_passphrase') throw e;
        setAskPass(true);
        Alert.alert(
          'Passphrase needed',
          'This backup was made with a different passphrase. Type it in the box above the list, then tap the backup again.'
        );
      }
    });

  const body = (text) => (
    <Text style={{ color: t.text2, fontFamily: fonts.body, fontSize: 15, lineHeight: 22 }}>{text}</Text>
  );
  const input = (value, onChangeText, label, testID) => (
    <TextInput
      testID={testID}
      accessibilityLabel={label}
      secureTextEntry
      autoCapitalize="none"
      value={value}
      onChangeText={onChangeText}
      placeholder={label}
      placeholderTextColor={t.placeholder}
      style={{
        borderWidth: 1,
        borderColor: t.inputBorder,
        borderRadius: radius.md,
        padding: space.md,
        marginTop: space.md,
        color: t.text,
        fontFamily: fonts.body,
        fontSize: 16,
      }}
    />
  );

  const alert = view.alert ? (
    <Banner
      testID="drive-alert"
      tone="warn"
      title={view.title}
      body={view.error}
      action={
        !state.connected
          ? undefined
          : view.reconnect
            ? { label: 'Reconnect Google', onPress: connect }
            : { label: 'Try again', onPress: backupNow }
      }
      style={{ marginBottom: space.md }}
    />
  ) : null;

  let content;
  if (view.state === 'connect' || (view.reconnect && !state.connected)) {
    content = (
      <>
        {body(
          'Saves an encrypted backup to a "WealthManager Backups" folder in your Google Drive once a day. The app can only see files it creates there.'
        )}
        <AppButton
          testID="drive-connect"
          title={view.reconnect ? 'Reconnect Google' : 'Connect Google Drive'}
          icon="logo-google"
          loading={busy === 'connect'}
          style={{ marginTop: space.md }}
          onPress={connect}
        />
      </>
    );
  } else if (view.state === 'passphrase' || changing) {
    content = (
      <>
        {body(
          changing
            ? 'New backups will use the new passphrase. Older backups still need the old one.'
            : 'Drive backups are always encrypted. Choose a passphrase of at least 10 characters and write it down: without it a backup cannot be opened.'
        )}
        {input(pass, setPass, 'Drive backup passphrase', 'drive-passphrase')}
        <AppButton
          testID="drive-save-passphrase"
          title="Save passphrase"
          icon="key-outline"
          disabled={pass.length < 10}
          loading={busy === 'key'}
          style={{ marginTop: space.md }}
          onPress={savePass}
        />
        {changing ? (
          <AppButton
            title="Cancel"
            variant="secondary"
            style={{ marginTop: space.sm }}
            onPress={() => {
              setChanging(false);
              setPass('');
            }}
          />
        ) : null}
      </>
    );
  } else {
    const st = state.status || {};
    content = (
      <>
        <Text testID="drive-last" style={{ color: t.text, fontFamily: fonts.semibold, fontSize: 16 }}>
          {view.lastAt
            ? `Last Drive backup: ${formatDayTime(view.lastAt)}${st.bytes ? ` · ${sizeLabel(st.bytes)}` : ''}`
            : 'No Drive backup yet'}
        </Text>
        {view.error && !view.alert ? (
          <Text style={{ color: t.warnText, fontFamily: fonts.body, fontSize: 14, marginTop: space.xs }}>
            Last try failed: {view.error}
          </Text>
        ) : null}
        <View style={{ marginTop: space.md }}>
          <AppSwitch
            testID="drive-daily"
            label="Back up every day"
            sublabel="Runs in the background about once a day"
            value={!!state.settings.enabled}
            onValueChange={(v) => run('settings', () => setDriveSettings({ enabled: v }))}
          />
          <AppSwitch
            testID="drive-files"
            label="Include bills and files"
            sublabel="Makes each backup larger"
            value={!!state.settings.includeFiles}
            onValueChange={(v) => run('settings', () => setDriveSettings({ includeFiles: v }))}
          />
        </View>
        <AppButton
          testID="drive-backup-now"
          title="Back up to Drive now"
          icon="cloud-upload-outline"
          loading={busy === 'backup'}
          style={{ marginTop: space.md }}
          onPress={backupNow}
        />
        <AppButton
          testID="drive-restore"
          title="Restore from Drive"
          variant="secondary"
          icon="cloud-download-outline"
          loading={busy === 'list'}
          style={{ marginTop: space.sm }}
          onPress={showBackups}
        />
        {files ? (
          <View testID="drive-files-list" style={{ marginTop: space.md }}>
            {askPass
              ? input(restorePass, setRestorePass, "This backup's passphrase", 'drive-restore-pass')
              : null}
            {files.length === 0
              ? body('No backups in Google Drive yet.')
              : files.map((f, i) => (
                  <ListRow
                    key={f.id}
                    testID={`drive-file-${i}`}
                    label={formatDayTime(f.createdTime)}
                    sublabel={sizeLabel(Number(f.size))}
                    divider={i > 0}
                    onPress={() => restoreFile(f)}
                  />
                ))}
          </View>
        ) : null}
        <AppButton
          title="Change passphrase"
          variant="secondary"
          icon="key-outline"
          style={{ marginTop: space.sm }}
          onPress={() => setChanging(true)}
        />
      </>
    );
  }

  return (
    <Section title="Google Drive">
      <Card>
        {alert}
        {content}
      </Card>
    </Section>
  );
}
