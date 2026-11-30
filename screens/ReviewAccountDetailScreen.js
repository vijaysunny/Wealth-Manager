/**
 * Account found in SMS (Phase 15 C2, docs/design/33-review-details.png).
 * Route 'ReviewAccountDetail', params { signature } (a discoverAccounts group). Name the account,
 * see every capture with its SMS text, tick the ones to add. Unticked ones stay in the group.
 */
import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from '@react-navigation/native';
import { useTokens } from '../components/Theme';
import { fonts, radius, space } from '../components/tokens';
import { AppButton, Banner, Card, MoneyText, ScreenHeader, Segmented } from '../components/ui';
import { getAll, update } from '../data/TransactionRepo';
import { findGroup, groupLabel, isUnknownBank } from '../utils/AccountDiscovery';
import { rejectCapture, rejectCaptures, resolveCaptureGroup, restoreRejected } from '../utils/FeatureService';
import { findSms } from '../components/RealSmsReader';
import { payeeOf } from '../utils/PayeeMatch';
import { formatDayTime } from '../utils/DateTime';
import { showSnackbar } from '../utils/Snackbar';

const TYPES = [
  { value: 'Bank Account', label: 'Savings' },
  { value: 'Credit Card', label: 'Credit card' },
  { value: 'Wallet', label: 'Wallet' },
];

/** "Name" is required; last digits are 2–6 digits or empty. */
export const detailFormError = ({ name, last4 }) => {
  if (!String(name || '').trim()) return 'Give the account a name';
  if (last4 && !/^\d{2,6}$/.test(last4)) return 'Last digits: 2 to 6 numbers';
  return null;
};

/** The box with the SMS text ("SMS FROM XY-BANKSM"), or why there is none. */
export function SmsBox({ tx, onFind, finding }) {
  const t = useTokens();
  const box = {
    backgroundColor: t.bg,
    borderRadius: radius.md,
    padding: space.md,
    marginTop: space.sm,
  };
  if (tx.sms?.body)
    return (
      <View testID={`sms-${tx.id}`} style={box}>
        <Text style={{ color: t.muted, fontFamily: fonts.bold, fontSize: 12, letterSpacing: 0.5 }}>
          {`SMS FROM ${String(tx.sms.sender || 'BANK').toUpperCase()}`}
        </Text>
        <Text
          selectable
          style={{ color: t.text, fontFamily: fonts.body, fontSize: 15, lineHeight: 22, marginTop: 4 }}
        >
          {tx.sms.body}
        </Text>
      </View>
    );
  if (tx.gmailMsgId)
    return tx.gmailSubject ? (
      <View style={box}>
        <Text
          style={{ color: t.text, fontFamily: fonts.body, fontSize: 15 }}
        >{`From Gmail: ${tx.gmailSubject}`}</Text>
      </View>
    ) : null;
  return (
    <View style={[box, { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: space.sm }]}>
      <Text style={{ color: t.muted, fontFamily: fonts.body, fontSize: 14, flexShrink: 1 }}>
        SMS text wasn&apos;t saved for this one
      </Text>
      {onFind ? (
        <AppButton title="Find SMS" size="sm" variant="secondary" loading={finding} onPress={onFind} />
      ) : null}
    </View>
  );
}

export function Checkbox({ checked, mixed = false, onPress, label, testID }) {
  const t = useTokens();
  const on = checked || mixed;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={{ checked: mixed ? 'mixed' : !!checked }}
      onPress={onPress}
      hitSlop={8}
      style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
    >
      <View
        style={{
          width: 24,
          height: 24,
          borderRadius: 6,
          borderWidth: 2,
          borderColor: on ? t.primary : t.muted,
          backgroundColor: on ? t.primary : 'transparent',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {on ? <Ionicons name={mixed ? 'remove' : 'checkmark'} size={16} color={t.onPrimary} /> : null}
      </View>
    </Pressable>
  );
}

export default function ReviewAccountDetailScreen({ navigation, route }) {
  const t = useTokens();
  const signature = route?.params?.signature;
  const [group, setGroup] = useState(null);
  const [rows, setRows] = useState([]);
  const [ticked, setTicked] = useState(new Set());
  const [open, setOpen] = useState(new Set());
  const [form, setForm] = useState({ name: '', type: 'Bank Account', last4: '' });
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [finding, setFinding] = useState(null);
  const first = useRef(true);

  const load = useCallback(async () => {
    const all = await getAll();
    const g = findGroup(all, signature);
    if (!g) {
      if (first.current) {
        navigation.goBack();
        showSnackbar({ text: 'Already added' });
      }
      return null;
    }
    const byId = Object.fromEntries(all.map((r) => [String(r.id), r]));
    const list = g.txIds
      .map((id) => byId[String(id)])
      .filter(Boolean)
      .sort((a, b) => new Date(b.fullDate) - new Date(a.fullDate));
    setGroup(g);
    setRows(list);
    if (first.current) {
      first.current = false;
      const unknown = isUnknownBank(g);
      setForm({
        name: unknown ? '' : g.suggested.name || '',
        type: TYPES.some((x) => x.value === g.suggested.type) ? g.suggested.type : 'Bank Account',
        last4: String(g.suggested.last4 || g.cardLast4 || ''),
      });
      setTicked(new Set(list.map((r) => String(r.id))));
      setOpen(new Set(list.length ? [String(list[0].id)] : []));
    } else {
      // rows that left the group (added elsewhere) can't stay ticked
      setTicked((prev) => new Set([...prev].filter((id) => list.some((r) => String(r.id) === id))));
    }
    return g;
  }, [signature, navigation]);
  useFocusEffect(
    useCallback(() => {
      load().catch((e) => Alert.alert('Load error', e.message));
    }, [load])
  );

  const n = ticked.size;
  const error = detailFormError(form);
  const unknown = group ? isUnknownBank(group) : false;
  const sender = useMemo(() => rows.find((r) => r.sms?.sender)?.sms.sender || null, [rows]);
  const label = group ? form.name.trim() || groupLabel(group) : '';

  const toggle = (set, setter, id) => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setter(next);
  };

  const notATransaction = async (tx) => {
    try {
      await rejectCapture(tx.id);
      await load();
      showSnackbar({
        text: 'Removed',
        duration: 10000,
        action: {
          label: 'Undo',
          onPress: async () => {
            await restoreRejected(tx).catch(() => null);
            setTicked((prev) => new Set([...prev, String(tx.id)]));
            load();
          },
        },
      });
    } catch (e) {
      Alert.alert('Could not remove', e.message);
    }
  };

  const find = async (tx) => {
    setFinding(tx.id);
    try {
      const sms = await findSms({ at: tx.fullDate, amount: tx.amount });
      if (!sms) return showSnackbar({ text: 'No matching SMS in the inbox' });
      await update(tx.id, { sms });
      await load();
    } finally {
      setFinding(null);
    }
  };

  const add = async () => {
    setTried(true);
    if (error || !n) return;
    setBusy(true);
    try {
      const r = await resolveCaptureGroup(signature, {
        name: form.name.trim(),
        type: form.type,
        last4: form.last4,
        txIds: [...ticked],
      });
      navigation.goBack();
      showSnackbar({
        text: `Added ${form.name.trim()} with ${r.resolved} transaction${r.resolved === 1 ? '' : 's'}`,
      });
    } catch (e) {
      Alert.alert('Could not add', e.message);
      load();
    } finally {
      setBusy(false);
    }
  };

  const notMine = () =>
    Alert.alert(
      `Remove all ${rows.length} transactions from ${label}?`,
      'They are not added again when SMS are read.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: async () => {
            try {
              await rejectCaptures(rows.map((r) => r.id));
              navigation.goBack();
              showSnackbar({ text: `Removed ${rows.length} transaction${rows.length === 1 ? '' : 's'}` });
            } catch (e) {
              Alert.alert('Could not remove', e.message);
            }
          },
        },
      ]
    );

  if (!group) return <SafeAreaView style={{ flex: 1, backgroundColor: t.bg }} />;
  const heading = { color: t.text2, fontFamily: fonts.semibold, fontSize: 15, marginBottom: space.sm };
  const box = {
    borderWidth: 1,
    borderColor: t.inputBorder,
    borderRadius: radius.md,
    paddingHorizontal: space.lg,
    minHeight: 52,
    backgroundColor: t.card,
    justifyContent: 'center',
  };
  const inputText = { color: t.text, fontFamily: fonts.medium, fontSize: 17, paddingVertical: space.sm };
  const digits = form.last4 || group.suggested.last4;

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: t.bg }}>
      <ScreenHeader title="Account found in SMS" onBack={() => navigation.goBack()} />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView
          contentContainerStyle={{ paddingHorizontal: space.xl, paddingBottom: space.xxl }}
          keyboardShouldPersistTaps="handled"
        >
          {unknown ? (
            <Banner
              tone="warn"
              title="We couldn't tell which bank this is"
              body="Read the message below, then give the account a name."
            />
          ) : null}
          <Card>
            <Text style={heading}>Account name</Text>
            <View style={box}>
              <TextInput
                testID="account-name"
                accessibilityLabel="Account name"
                value={form.name}
                onChangeText={(name) => setForm((f) => ({ ...f, name }))}
                placeholder="e.g. Canara Bank savings"
                placeholderTextColor={t.placeholder}
                style={inputText}
              />
            </View>
            <Text style={[heading, { marginTop: space.md }]}>Type</Text>
            <Segmented
              options={TYPES}
              value={form.type}
              onChange={(type) => setForm((f) => ({ ...f, type }))}
            />
            <Text style={[heading, { marginTop: space.md }]}>Last digits</Text>
            <View style={box}>
              <TextInput
                testID="account-digits"
                accessibilityLabel="Last digits"
                value={form.last4}
                onChangeText={(v) => setForm((f) => ({ ...f, last4: v.replace(/\D/g, '').slice(0, 6) }))}
                keyboardType="number-pad"
                placeholder="e.g. 4417"
                placeholderTextColor={t.placeholder}
                style={inputText}
              />
            </View>
            {tried && error ? (
              <Text
                testID="form-error"
                style={{ color: t.dangerText, fontFamily: fonts.medium, fontSize: 13, marginTop: 4 }}
              >
                {error}
              </Text>
            ) : null}
            {sender ? (
              <Text
                style={{
                  color: t.muted,
                  fontFamily: fonts.body,
                  fontSize: 13,
                  lineHeight: 19,
                  marginTop: space.md,
                }}
              >
                {`Sender ${sender}. Future SMS from this sender${digits ? ` for ••${digits}` : ''} go to this account.`}
              </Text>
            ) : null}
          </Card>

          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              marginTop: space.md,
              marginBottom: space.sm,
            }}
          >
            <Text style={{ flex: 1, color: t.text, fontFamily: fonts.semibold, fontSize: 17 }}>
              Transactions
            </Text>
            <Text
              style={{ color: t.muted, fontFamily: fonts.body, fontSize: 14 }}
            >{`${n} of ${rows.length} selected`}</Text>
          </View>
          {rows.map((tx) => {
            const id = String(tx.id);
            const expanded = open.has(id);
            return (
              <Card key={id} testID={`row-${id}`} padding={space.md}>
                <View style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
                  <Checkbox
                    testID={`tick-${id}`}
                    checked={ticked.has(id)}
                    label={`Add ${payeeOf(tx)}`}
                    onPress={() => toggle(ticked, setTicked, id)}
                  />
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${payeeOf(tx)}, ${expanded ? 'hide' : 'show'} SMS`}
                    onPress={() => toggle(open, setOpen, id)}
                    style={{ flex: 1, paddingLeft: space.xs }}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
                      <View style={{ flex: 1, paddingRight: space.sm }}>
                        <Text style={{ color: t.text, fontFamily: fonts.semibold, fontSize: 16 }}>
                          {payeeOf(tx)}
                        </Text>
                        <Text style={{ color: t.muted, fontFamily: fonts.body, fontSize: 14, marginTop: 2 }}>
                          {[tx.category, formatDayTime(tx.fullDate)].filter(Boolean).join(' · ')}
                        </Text>
                      </View>
                      <MoneyText amount={tx.amount} type={tx.type} />
                    </View>
                  </Pressable>
                </View>
                {expanded ? (
                  <View style={{ paddingLeft: 48 }}>
                    <SmsBox tx={tx} finding={finding === tx.id} onFind={() => find(tx)} />
                    <View
                      style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.lg, marginTop: space.sm }}
                    >
                      <Text
                        accessibilityRole="button"
                        onPress={() => navigation.navigate('TransactionDetail', { transaction: tx })}
                        style={{
                          color: t.primary,
                          fontFamily: fonts.semibold,
                          fontSize: 15,
                          paddingVertical: space.sm,
                        }}
                      >
                        Open transaction
                      </Text>
                      <Text
                        accessibilityRole="button"
                        onPress={() => notATransaction(tx)}
                        style={{
                          color: t.danger,
                          fontFamily: fonts.semibold,
                          fontSize: 15,
                          paddingVertical: space.sm,
                        }}
                      >
                        Not a transaction
                      </Text>
                      <Text
                        accessibilityRole="button"
                        onPress={() => toggle(open, setOpen, id)}
                        style={{
                          color: t.muted,
                          fontFamily: fonts.semibold,
                          fontSize: 15,
                          paddingVertical: space.sm,
                        }}
                      >
                        Hide SMS
                      </Text>
                    </View>
                  </View>
                ) : null}
              </Card>
            );
          })}
          <Text
            style={{
              color: t.muted,
              fontFamily: fonts.body,
              fontSize: 13,
              lineHeight: 19,
              marginTop: space.sm,
            }}
          >
            Unticked transactions stay here until you add or remove them. &quot;Not my account&quot; removes
            every transaction listed.
          </Text>
        </ScrollView>
        <View
          style={{
            flexDirection: 'row',
            gap: space.md,
            padding: space.lg,
            borderTopWidth: 1,
            borderColor: t.border,
            backgroundColor: t.bg,
          }}
        >
          <AppButton
            title="Not my account"
            variant="danger"
            style={{ flex: 1 }}
            disabled={busy}
            onPress={notMine}
          />
          <AppButton
            testID="add-with"
            title={`Add with ${n}`}
            style={{ flex: 1.3 }}
            loading={busy}
            disabled={busy || n === 0 || !form.name.trim()}
            onPress={add}
          />
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
