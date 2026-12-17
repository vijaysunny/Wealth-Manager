/**
 * Home sync row (Phase 15 D2, docs/design/31-home-sync.png): when SMS were last checked, a
 * "Sync now" button (long-press or ⋯ for how far back) and, while Review → Missed has items, the
 * "missed transactions found" card. Sync now never adds anything by itself (utils/MissedSms).
 */
import React, { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import DateTimePicker from '@react-native-community/datetimepicker';
import { useFocusEffect } from '@react-navigation/native';
import Storage from '../data/Storage';
import { useTokens } from './Theme';
import { fonts, radius, space } from './tokens';
import OptionSheet from './ui/OptionSheet';
import { LAST_SYNC_KEY } from '../utils/SmsSync';
import { loadMissed, syncStatus, MAX_DAYS } from '../utils/MissedSms';
import { syncNow } from '../utils/SyncNow';
import { showSnackbar } from '../utils/Snackbar';

const DAY = 24 * 60 * 60 * 1000;

export default function SyncRow({ navigation }) {
  const t = useTokens();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null); // 'no_permission' | 'scan_failed'
  const [mailProblem, setMailProblem] = useState(null); // 'reconnect' | 'failed'
  const [missed, setMissed] = useState(null);
  const [lastAuto, setLastAuto] = useState(null);
  const [menu, setMenu] = useState(false);
  const [picking, setPicking] = useState(false);

  const load = useCallback(async () => {
    setLastAuto(await Storage.getItem(LAST_SYNC_KEY));
    setMissed(await loadMissed());
  }, []);
  useFocusEffect(
    useCallback(() => {
      load().catch(() => null);
    }, [load])
  );

  const run = async (opts = {}) => {
    setMenu(false);
    setBusy(true);
    setProblem(null);
    setMailProblem(null);
    try {
      const r = await syncNow(opts);
      setMailProblem(r.mail.reconnect ? 'reconnect' : r.mail.status === 'error' ? 'failed' : null);
      if (r.status !== 'ok') setProblem(r.status);
      else if (!r.found && !r.unreadable) showSnackbar({ text: 'Up to date' });
      await load();
    } catch {
      setProblem('scan_failed');
    } finally {
      setBusy(false);
    }
  };

  const status = syncStatus({ lastAuto, missed });
  const count = missed?.items?.length || 0;
  const unread = missed?.unreadable?.length || 0;
  const warn = problem !== null;
  return (
    <View>
      <View
        testID="sync-row"
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          backgroundColor: warn ? t.warnBg : t.card,
          borderColor: warn ? t.warnBorder : t.border,
          borderWidth: 1,
          borderRadius: radius.lg,
          padding: space.md,
          marginBottom: space.md,
          gap: space.sm,
        }}
      >
        <Ionicons
          name={warn ? 'warning-outline' : busy ? 'sync-outline' : 'checkmark'}
          size={20}
          color={warn ? t.warnText : busy ? t.muted : t.income}
        />
        <View style={{ flex: 1 }}>
          {busy ? (
            <Text style={{ color: t.text, fontFamily: fonts.semibold, fontSize: 15 }}>
              Checking SMS and email…
            </Text>
          ) : problem === 'no_permission' ? (
            <Text style={{ color: t.warnText, fontFamily: fonts.medium, fontSize: 15 }}>
              {"Can't read SMS: permission is off. "}
              <Text
                accessibilityRole="link"
                onPress={() => navigation.navigate('Main', { screen: 'SettingsTab' })}
                style={{ fontFamily: fonts.bold, textDecorationLine: 'underline' }}
              >
                Fix it
              </Text>
            </Text>
          ) : problem === 'scan_failed' ? (
            <Text style={{ color: t.warnText, fontFamily: fonts.medium, fontSize: 15 }}>
              {"Couldn't read SMS. Try again."}
            </Text>
          ) : (
            <>
              <Text style={{ color: t.text, fontFamily: fonts.semibold, fontSize: 15 }}>{status.title}</Text>
              <Text style={{ color: t.muted, fontFamily: fonts.body, fontSize: 13, marginTop: 2 }}>
                {status.sub}
              </Text>
            </>
          )}
        </View>
        <Pressable
          testID="sync-now"
          accessibilityRole="button"
          accessibilityLabel={busy ? 'Checking SMS and email' : 'Sync now'}
          accessibilityHint="Long-press to choose how far back"
          accessibilityState={{ disabled: busy, busy }}
          disabled={busy}
          onPress={() => run()}
          onLongPress={() => setMenu(true)}
          style={({ pressed }) => ({
            flexDirection: 'row',
            alignItems: 'center',
            minHeight: 40,
            paddingHorizontal: space.md,
            borderRadius: radius.md,
            borderWidth: 1,
            borderColor: busy ? t.border : t.inputBorder,
            backgroundColor: t.card,
            opacity: pressed ? 0.6 : busy ? 0.6 : 1,
            gap: space.xs,
          })}
        >
          {busy ? (
            <ActivityIndicator size="small" color={t.muted} />
          ) : (
            <Ionicons name="refresh" size={18} color={t.primary} />
          )}
          <Text style={{ color: busy ? t.muted : t.primary, fontFamily: fonts.semibold, fontSize: 15 }}>
            Sync now
          </Text>
        </Pressable>
        <Pressable
          testID="sync-more"
          accessibilityRole="button"
          accessibilityLabel="How far back to check"
          disabled={busy}
          onPress={() => setMenu(true)}
          hitSlop={8}
          style={{ width: 28, minHeight: 40, alignItems: 'center', justifyContent: 'center' }}
        >
          <Ionicons name="ellipsis-vertical" size={18} color={t.muted} />
        </Pressable>
      </View>

      {mailProblem ? (
        <Text
          testID="mail-problem"
          style={{
            color: t.warnText,
            fontFamily: fonts.medium,
            fontSize: 14,
            marginTop: -space.sm,
            marginBottom: space.md,
            paddingHorizontal: space.xs,
          }}
        >
          {mailProblem === 'reconnect'
            ? 'Gmail sign-in expired, so bank emails were not checked. '
            : "Couldn't read bank emails. Try again. "}
          {mailProblem === 'reconnect' ? (
            <Text
              accessibilityRole="link"
              onPress={() => navigation.navigate('Main', { screen: 'SettingsTab' })}
              style={{ fontFamily: fonts.bold, textDecorationLine: 'underline' }}
            >
              Reconnect
            </Text>
          ) : null}
        </Text>
      ) : null}

      {count > 0 ? (
        <Pressable
          testID="missed-card"
          accessibilityRole="button"
          onPress={() => navigation.navigate('ReviewAccounts', { tab: 'missed' })}
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            backgroundColor: t.primarySoft,
            borderColor: t.primarySoft,
            borderWidth: 1,
            borderRadius: radius.lg,
            padding: space.lg,
            marginBottom: space.md,
            gap: space.md,
          }}
        >
          <View
            style={{
              width: 40,
              height: 40,
              borderRadius: radius.md,
              backgroundColor: t.primary,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Ionicons name="mail-outline" size={20} color={t.onPrimary} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={{ color: t.text, fontFamily: fonts.semibold, fontSize: 16 }}>
              {`${count} missed transaction${count === 1 ? '' : 's'} found`}
            </Text>
            <Text style={{ color: t.text2, fontFamily: fonts.body, fontSize: 14, marginTop: 2 }}>
              {`Pick the ones to add${unread ? ` · ${unread} SMS couldn't be read` : ''}`}
            </Text>
          </View>
          <Ionicons name="chevron-forward" size={20} color={t.primary} />
        </Pressable>
      ) : null}

      <OptionSheet
        visible={menu}
        title="Check SMS and email from"
        options={[
          { value: 7, label: 'Last 7 days' },
          { value: 30, label: 'Last 30 days' },
          { value: 'since', label: 'Since a date…', sublabel: `Up to ${MAX_DAYS} days back` },
        ]}
        onSelect={(v) => {
          if (v === 'since') {
            setMenu(false);
            setPicking(true);
          } else run({ days: v });
        }}
        onClose={() => setMenu(false)}
      />
      {picking ? (
        <DateTimePicker
          testID="sync-since"
          value={new Date(Date.now() - 7 * DAY)}
          mode="date"
          minimumDate={new Date(Date.now() - MAX_DAYS * DAY)}
          maximumDate={new Date()}
          onChange={(_, d) => {
            setPicking(false);
            if (d) run({ since: d.toISOString() });
          }}
        />
      ) : null}
    </View>
  );
}
