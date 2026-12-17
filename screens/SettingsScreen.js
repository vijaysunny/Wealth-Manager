/**
 * Settings: profile card, SMS banners (A8), then grouped cards with an icon and a status line on
 * each row: Sync · Reminders & notifications · Money · Backup & security · More · Reset.
 * Categories, Backup & restore, Reminders and Balance check are their own screens; AI settings
 * live in AI assistant. Reset settings keeps data; Delete all data asks to back up first and
 * needs DELETE typed.
 */
import { BUTTONS_KEY } from '../utils/NotificationActions';
import React, { useCallback, useEffect, useState } from 'react';
import { Alert, AppState, Linking, Platform, ScrollView, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as SecureStore from 'expo-secure-store';
import Storage from '../data/Storage';
import { importAxioData } from '../utils/AxioImporter';
import { APP_VERSION } from '../utils/appInfo';
import {
  setSmsTracking,
  hasReceivePermission,
  smsPermissionStatus,
  syncTrackingWithFlag,
} from '../utils/SmsTracking';
import { smsBanner } from '../utils/PermissionHealth';
import { requestSmsPermission } from '../components/RealSmsReader';
import {
  signInWithGoogle,
  signOutGmail,
  isGmailConnected,
  syncGmailTransactions,
  GMAIL_SYNC_KEY,
  getGmailStartDate,
  setGmailStartDate,
  MAX_START_DAYS,
} from '../utils/GmailTracker';
import DateTimePicker from '@react-native-community/datetimepicker';
import { formatDay } from '../utils/DateTime';
import { isGmailEnabled, isAiAvailable } from '../utils/Features';
import { backupStatus, LAST_BACKUP_KEY } from '../utils/BackupReminder';
import { loadAiSettings, getApiKey, aiSummary } from '../utils/ai/AiConfig';
import { PROVIDERS } from '../utils/ai/AiProviders';
import { LOCK_KEY, enableAppLock } from '../components/AppLock';
import { useAppTheme } from '../components/Theme';
import { Ionicons } from '@expo/vector-icons';
import { fonts, radius, space } from '../components/tokens';
import { AppButton, AppSwitch, Banner, ListRow, Section, TextSheet } from '../components/ui';
import { loadReminders } from '../utils/LogReminders';
import { loadDriveState, driveBackupView } from '../utils/DriveBackup';
import { BALANCE_CHECK_KEY } from './BalanceCheckScreen';
import { RESET_SETTINGS_TEXT, deleteAllData, resetSettings } from '../utils/ResetApp';
import { backupLine, balanceCheckLine, gmailLine, initials, remindersLine } from '../utils/SettingsView';
import { loadCategories } from './CategoriesScreen';
import { suppressNextLock } from '../utils/LockSuppress';
import { findMissedSms } from '../utils/MissedSms';

const Group = ({ children, t }) => (
  <View
    style={{
      backgroundColor: t.card,
      borderColor: t.border,
      borderWidth: 1,
      borderRadius: radius.lg,
      paddingHorizontal: space.lg,
    }}
  >
    {children}
  </View>
);
const Divider = ({ t }) => <View style={{ height: 1, backgroundColor: t.divider, marginLeft: 48 }} />;
/** The tinted icon at the start of each row. */
const Icon = ({ name, t, tone = 'primary' }) => (
  <View
    style={{
      width: 36,
      height: 36,
      borderRadius: radius.md,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: tone === 'danger' ? t.dangerBg : t.primarySoft,
    }}
  >
    <Ionicons name={name} size={20} color={tone === 'danger' ? t.danger : t.primary} />
  </View>
);

export default function SettingsScreen({ navigation }) {
  const { dark, setDark, t } = useAppTheme();
  const [name, setName] = useState('');
  const [upi, setUpi] = useState(''); // E4: shared in People reminders
  const [editingUpi, setEditingUpi] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [catCount, setCatCount] = useState(0);
  const [accCount, setAccCount] = useState(0);
  const [smsAutoTrack, setSmsAutoTrack] = useState(true); // the saved flag
  const [smsPermission, setSmsPermission] = useState(false);
  const [scanning, setScanning] = useState(false);
  // D2: same as Sync now on Home, 30 days back; what it finds waits in Review → Missed
  const scanOld = async () => {
    if (scanning) return;
    setScanning(true);
    try {
      const r = await findMissedSms({ days: 30 });
      if (r.status === 'no_permission') Alert.alert('SMS', "Can't read SMS: permission is off.");
      else if (r.status !== 'ok') Alert.alert('SMS', "Couldn't read SMS. Try again.");
      else navigation.navigate('ReviewAccounts', { tab: 'missed' });
    } finally {
      setScanning(false);
    }
  };
  const [smsLastState, setSmsLastState] = useState('denied');
  const [reminders, setReminders] = useState([]);
  const [balanceChecked, setBalanceChecked] = useState(null);
  const [gmailLast, setGmailLast] = useState(null);
  const [drive, setDrive] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [catButtons, setCatButtons] = useState(true); // E3
  const [locked, setLocked] = useState(false);
  const [backup, setBackup] = useState(null);
  const [aiLine, setAiLine] = useState('');
  const [gmailConnected, setGmailConnected] = useState(false);
  const [gmailSyncing, setGmailSyncing] = useState(false);
  const [gmailStart, setGmailStart] = useState(null); // ms: "Read emails from"
  const [pickingStart, setPickingStart] = useState(false);

  const load = useCallback(async () => {
    setName((await Storage.getItem('user_name')) || '');
    setUpi((await Storage.getItem('owner_upi_id')) || '');
    setCatCount((await loadCategories()).length);
    setAccCount(JSON.parse((await Storage.getItem('user_wealth_accounts')) || '[]').length);
    setSmsAutoTrack((await Storage.getItem('sms_auto_track_enabled')) !== 'false');
    setSmsPermission(await hasReceivePermission());
    setSmsLastState(await smsPermissionStatus());
    setReminders(await loadReminders());
    setBalanceChecked(await Storage.getItem(BALANCE_CHECK_KEY));
    setGmailLast(await Storage.getItem(GMAIL_SYNC_KEY));
    setDrive(driveBackupView(await loadDriveState().catch(() => ({ configured: false }))));
    setCatButtons((await Storage.getItem(BUTTONS_KEY)) !== 'false');
    setBackup(backupStatus(await Storage.getItem(LAST_BACKUP_KEY)));
    setLocked((await SecureStore.getItemAsync(LOCK_KEY).catch(() => null)) === 'true');
    setGmailConnected(isGmailEnabled() && (await isGmailConnected()));
    setGmailStart(await getGmailStartDate());
    if (isAiAvailable()) {
      const keys = Object.fromEntries(
        await Promise.all(Object.keys(PROVIDERS).map(async (id) => [id, !!(await getApiKey(id))]))
      );
      setAiLine(aiSummary(await loadAiSettings(), keys));
    }
  }, []);

  useEffect(() => {
    load().catch((e) => console.warn('Settings load failed:', e?.message || e));
    const unsubscribe = navigation?.addListener?.('focus', () => load().catch(() => {}));
    // A8: re-check when the owner comes back from App info, and start the listener if now allowed
    const sub = AppState.addEventListener('change', async (state) => {
      if (state !== 'active') return;
      try {
        setSmsPermission(await hasReceivePermission());
        setSmsLastState(await smsPermissionStatus());
        await syncTrackingWithFlag();
      } catch {
        // ignore: the next focus reloads
      }
    });
    return () => {
      sub.remove();
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }, [load, navigation]);

  const toggleSmsTracking = async (val) => {
    if (val && !smsPermission) {
      // Turning ON: the permission prompt must come from the UI, not from background code.
      // Both READ_SMS and RECEIVE_SMS are needed; if Android blocks them, keep the owner's choice
      // and show the banner with the steps instead of silently turning the switch off (A8).
      const perm = await requestSmsPermission();
      setSmsPermission(perm.granted);
      setSmsLastState(perm.state);
    }
    setSmsAutoTrack(val);
    await setSmsTracking(val); // saves the flag and starts / stops the listener right now
  };

  const saveUpi = async () => {
    await Storage.setItem('owner_upi_id', upi.trim());
    setEditingUpi(false);
  };

  const saveName = async () => {
    await Storage.setItem('user_name', name.trim());
    setEditingName(false);
  };

  const gmailPress = async () => {
    if (gmailConnected) {
      Alert.alert(
        'Disconnect Gmail',
        'Stop syncing Gmail bank emails? This signs out of Google, so Drive backup stops too until you reconnect.',
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Disconnect',
            style: 'destructive',
            onPress: async () => {
              await signOutGmail();
              setGmailConnected(false);
            },
          },
        ]
      );
      return;
    }
    Alert.alert(
      'Connect Gmail',
      "WealthManager reads only your banks' alert emails (read-only). Transactions it finds wait in Review → Missed; nothing is added without you.",
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Connect',
          onPress: async () => {
            suppressNextLock();
            const result = await signInWithGoogle();
            if (result.success) {
              setGmailConnected(true);
              // the owner chooses how far back to read; nothing is added without Review
              Alert.alert(
                'Gmail connected',
                'Choose the date to start reading bank emails from. What is found waits in Review → Missed for you to pick.',
                [{ text: 'Choose date', onPress: () => setPickingStart(true) }]
              );
            } else if (result.error === 'not_configured') {
              Alert.alert(
                'Setup required',
                'Set EXPO_PUBLIC_GOOGLE_CLIENT_ID and the Google OAuth redirect first.'
              );
            } else {
              Alert.alert('Could not connect', String(result.error));
            }
          },
        },
      ]
    );
  };

  const gmailSync = async () => {
    setGmailSyncing(true);
    const r = await syncGmailTransactions();
    setGmailSyncing(false);
    setGmailLast(await Storage.getItem(GMAIL_SYNC_KEY));
    if (r.status === 'ok') {
      if (r.found) navigation.navigate('ReviewAccounts', { tab: 'missed' });
      else Alert.alert('Gmail', `Read ${r.read} bank email${r.read === 1 ? '' : 's'}. Nothing new to add.`);
    } else if (r.status === 'not_connected' || r.error === 'token_expired') {
      setGmailConnected(false);
      Alert.alert(
        'Gmail sign-in expired',
        'Connect Gmail again. Google asks every 7 days while the app is in testing.'
      );
    } else Alert.alert('Gmail', `Couldn't read bank emails. ${r.error || ''}`.trim());
  };

  const pickStart = async (_, date) => {
    setPickingStart(false);
    if (!date) return;
    setGmailStart(await setGmailStartDate(date));
    await gmailSync();
  };

  const axioImport = () =>
    Alert.alert('Import Axio data', 'Select your Axio Excel or CSV file.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Select file',
        onPress: async () => {
          const res = await importAxioData();
          if (res.success) Alert.alert('Imported', `${res.count} transactions imported.`);
          else Alert.alert('Import failed', 'Could not read the file.');
        },
      },
    ]);

  const resetPress = () =>
    Alert.alert('Reset settings?', RESET_SETTINGS_TEXT, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Reset',
        style: 'destructive',
        onPress: async () => {
          try {
            await resetSettings();
            setDark(false);
            await load();
            Alert.alert('Settings reset', 'Your data was not changed.');
          } catch (e) {
            Alert.alert('Could not reset', e.message);
          }
        },
      },
    ]);

  const deletePress = () =>
    Alert.alert(
      'Delete all data?',
      'Every transaction, account, budget, goal and setting on this phone is erased, and Gmail and Drive are disconnected. Backups already in Google Drive stay. This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Back up first', onPress: () => navigation.navigate('Backup') },
        { text: 'Continue', style: 'destructive', onPress: () => setConfirmDelete(true) },
      ]
    );

  const deleteConfirmed = async (text) => {
    if (text.trim() !== 'DELETE') {
      Alert.alert('Not deleted', 'Type DELETE in capital letters to confirm.');
      return;
    }
    setConfirmDelete(false);
    try {
      await deleteAllData();
      Alert.alert('All data deleted', 'Close the app and open it again to start fresh.');
      await load();
    } catch (e) {
      Alert.alert('Could not delete', e.message);
    }
  };

  const smsBannerKind = smsBanner({
    platform: Platform.OS,
    flag: smsAutoTrack,
    permission: smsPermission,
    lastState: smsLastState,
  });

  const field = {
    flex: 1,
    color: t.text,
    fontFamily: fonts.body,
    fontSize: 16,
    borderBottomWidth: 1,
    borderColor: t.primary,
    paddingVertical: space.sm,
  };

  return (
    <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: t.bg }}>
      <ScrollView
        contentContainerStyle={{ paddingHorizontal: space.xl, paddingBottom: space.xxl }}
        keyboardShouldPersistTaps="handled"
      >
        <Text
          accessibilityRole="header"
          style={{
            color: t.text,
            fontFamily: fonts.display,
            fontSize: 30,
            paddingTop: space.lg,
            paddingBottom: space.md,
          }}
        >
          Settings
        </Text>

        <Group t={t}>
          <View
            testID="profile-card"
            style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: space.lg }}
          >
            <View
              style={{
                width: 52,
                height: 52,
                borderRadius: radius.pill,
                backgroundColor: t.primary,
                alignItems: 'center',
                justifyContent: 'center',
                marginRight: space.md,
              }}
            >
              <Text style={{ color: t.onPrimary, fontFamily: fonts.display, fontSize: 20 }}>
                {initials(name)}
              </Text>
            </View>
            <View style={{ flex: 1 }}>
              {editingName ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
                  <TextInput
                    testID="name-input"
                    accessibilityLabel="Your name"
                    value={name}
                    onChangeText={setName}
                    autoFocus
                    onSubmitEditing={saveName}
                    style={field}
                  />
                  <AppButton title="Save" size="sm" onPress={saveName} />
                </View>
              ) : (
                <ListRow
                  label={name || 'Add your name'}
                  accessibilityLabel={`Your name, ${name || 'Not set'}`}
                  onPress={() => setEditingName(true)}
                  chevron={false}
                  right={<Ionicons name="create-outline" size={18} color={t.muted} />}
                />
              )}
            </View>
          </View>
          <Divider t={t} />
          {editingUpi ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 52, gap: space.sm }}>
              <TextInput
                testID="upi-input"
                accessibilityLabel="Your UPI ID"
                value={upi}
                onChangeText={setUpi}
                autoFocus
                autoCapitalize="none"
                placeholder="name@bank"
                placeholderTextColor={t.placeholder}
                onSubmitEditing={saveUpi}
                style={field}
              />
              <AppButton title="Save" size="sm" onPress={saveUpi} />
            </View>
          ) : (
            <ListRow
              left={<Icon name="qr-code-outline" t={t} />}
              label="Your UPI ID"
              sublabel="Shared when you remind someone to pay you back"
              value={upi || 'Not set'}
              onPress={() => setEditingUpi(true)}
            />
          )}
        </Group>

        {smsBannerKind === 'blocked' && (
          <Banner
            testID="sms-blocked-banner"
            tone="danger"
            title="SMS tracking is blocked"
            body="Android blocks SMS access for apps installed from an APK. Open App info, tap ⋮, then Allow restricted settings. Then allow SMS under Permissions."
            action={{ label: 'Open App info', onPress: () => (suppressNextLock(), Linking.openSettings()) }}
            style={{ marginTop: space.lg }}
          />
        )}
        {smsBannerKind === 'needed' && (
          <Banner
            testID="sms-needed-banner"
            tone="warn"
            title="SMS permission needed"
            body="Auto-tracking is on but the app cannot read or receive SMS. Allow Read and Receive SMS."
            action={{ label: 'Allow SMS', onPress: () => toggleSmsTracking(true) }}
            style={{ marginTop: space.lg }}
          />
        )}

        <Section title="Sync">
          <Group t={t}>
            <AppSwitch
              left={<Icon name="chatbubbles-outline" t={t} />}
              label="Read bank SMS automatically"
              sublabel="Needs Read + Receive SMS"
              value={smsAutoTrack && smsPermission}
              onValueChange={toggleSmsTracking}
            />
            {isGmailEnabled() && (
              <>
                <Divider t={t} />
                <ListRow
                  left={<Icon name="mail-outline" t={t} />}
                  label={gmailConnected ? 'Gmail connected' : 'Connect Gmail'}
                  sublabel={gmailLine({
                    connected: gmailConnected,
                    syncing: gmailSyncing,
                    lastIso: gmailLast,
                  })}
                  onPress={gmailPress}
                />
                {gmailConnected && (
                  <>
                    <Divider t={t} />
                    <ListRow
                      testID="gmail-start"
                      left={<Icon name="calendar-outline" t={t} />}
                      label="Read emails from"
                      value={gmailStart ? formatDay(gmailStart) : 'Choose a date'}
                      onPress={() => setPickingStart(true)}
                    />
                    <Divider t={t} />
                    <ListRow
                      left={<Icon name="refresh-outline" t={t} />}
                      label="Check bank emails now"
                      onPress={() => !gmailSyncing && gmailSync()}
                    />
                  </>
                )}
                {pickingStart ? (
                  <DateTimePicker
                    testID="gmail-start-picker"
                    value={new Date(gmailStart || Date.now() - 7 * 86400000)}
                    mode="date"
                    minimumDate={new Date(Date.now() - MAX_START_DAYS * 86400000)}
                    maximumDate={new Date()}
                    onChange={pickStart}
                  />
                ) : null}
              </>
            )}
            <Divider t={t} />
            <ListRow
              left={<Icon name="time-outline" t={t} />}
              label="Scan old SMS now"
              value={scanning ? 'Checking…' : 'Last 30 days'}
              onPress={scanOld}
            />
            <Divider t={t} />
            <ListRow
              left={<Icon name="checkmark-done-outline" t={t} />}
              label="Review captured transactions"
              onPress={() => navigation.navigate('ReviewAccounts', { tab: 'check' })}
            />
          </Group>
        </Section>

        <Section title="Reminders & notifications">
          <Group t={t}>
            <ListRow
              testID="reminders-row"
              left={<Icon name="alarm-outline" t={t} />}
              label="Reminders"
              sublabel={remindersLine(reminders)}
              value={`${reminders.filter((r) => r.on).length} on`}
              onPress={() => navigation.navigate('Reminders')}
            />
            <Divider t={t} />
            <ListRow
              left={<Icon name="scale-outline" t={t} />}
              label="Balance check"
              sublabel={balanceCheckLine(balanceChecked)}
              onPress={() => navigation.navigate('BalanceCheck')}
            />
            <Divider t={t} />
            <AppSwitch
              testID="cat-buttons-switch"
              left={<Icon name="pricetags-outline" t={t} />}
              label="Category buttons on notifications"
              sublabel="Pick a category straight from the SMS alert"
              value={catButtons}
              onValueChange={async (on) => {
                setCatButtons(on);
                await Storage.setItem(BUTTONS_KEY, on ? 'true' : 'false');
              }}
            />
          </Group>
        </Section>

        <Section title="Money">
          <Group t={t}>
            <ListRow
              left={<Icon name="wallet-outline" t={t} />}
              label="Accounts & cards"
              value={String(accCount)}
              onPress={() => navigation.navigate('Main', { screen: 'AccountsTab' })}
            />
            <Divider t={t} />
            <ListRow
              left={<Icon name="grid-outline" t={t} />}
              label="Categories"
              value={String(catCount)}
              onPress={() => navigation.navigate('Categories')}
            />
            <Divider t={t} />
            <ListRow
              left={<Icon name="swap-horizontal-outline" t={t} />}
              label="New transfer between accounts"
              onPress={() => navigation.navigate('MoneyTool', { tab: 'Transfers' })}
            />
            <Divider t={t} />
            <ListRow
              left={<Icon name="repeat-outline" t={t} />}
              label="Recurring transactions"
              onPress={() => navigation.navigate('Recurring')}
            />
            <Divider t={t} />
            <ListRow
              left={<Icon name="document-text-outline" t={t} />}
              label="Import bank statement"
              sublabel="Excel or PDF"
              onPress={() => navigation.navigate('Import')}
            />
            <Divider t={t} />
            <ListRow
              left={<Icon name="download-outline" t={t} />}
              label="Import Axio report"
              onPress={axioImport}
            />
          </Group>
        </Section>

        <Section title="Backup & security">
          <Group t={t}>
            <ListRow
              left={<Icon name="cloud-upload-outline" t={t} />}
              label="Backup & restore"
              sublabel={backupLine(backup, drive)}
              onPress={() => navigation.navigate('Backup')}
            />
            <Divider t={t} />
            <AppSwitch
              left={<Icon name="finger-print-outline" t={t} />}
              label="Fingerprint lock"
              value={locked}
              onValueChange={async (v) => {
                try {
                  await enableAppLock(v);
                  setLocked(v);
                } catch (e) {
                  Alert.alert('App lock', e.message);
                }
              }}
            />
            <Divider t={t} />
            <AppSwitch
              left={<Icon name="moon-outline" t={t} />}
              label="Dark mode"
              value={dark}
              onValueChange={(v) => setDark(v)}
            />
          </Group>
        </Section>

        <Section title="More">
          <Group t={t}>
            {isAiAvailable() && (
              <>
                <ListRow
                  left={<Icon name="sparkles-outline" t={t} />}
                  label="AI assistant"
                  sublabel={aiLine}
                  onPress={() => navigation.navigate('AiAssistant')}
                />
                <Divider t={t} />
              </>
            )}
            <ListRow
              left={<Icon name="information-circle-outline" t={t} />}
              label="Version"
              value={APP_VERSION}
            />
          </Group>
        </Section>

        <Section title="Reset">
          <Group t={t}>
            <ListRow
              left={<Icon name="refresh-circle-outline" t={t} />}
              label="Reset settings"
              sublabel="Defaults for reminders, buttons and dark mode. Data is kept."
              onPress={resetPress}
            />
            <Divider t={t} />
            <ListRow
              left={<Icon name="trash-outline" t={t} tone="danger" />}
              label="Delete all data"
              sublabel="Erase everything on this phone"
              onPress={deletePress}
            />
          </Group>
        </Section>
      </ScrollView>
      <TextSheet
        visible={confirmDelete}
        title="Type DELETE to erase everything"
        label="Type DELETE to confirm"
        placeholder="DELETE"
        action="Delete all data"
        autoCapitalize="characters"
        onSubmit={deleteConfirmed}
        onClose={() => setConfirmDelete(false)}
      />
    </SafeAreaView>
  );
}
