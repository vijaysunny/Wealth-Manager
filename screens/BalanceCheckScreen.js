/**
 * Balance check (weekly reminder): type the balance each bank, wallet and cash account really has.
 * Banks send no SMS under ₹500, so a lower real balance means payments were not tracked. For a gap
 * the owner can add the payments one by one, or save the rest as one "Unrecorded spends" entry.
 * Missed items in Review are offered first, since adding them shrinks the gap.
 */
import React, { useCallback, useState } from 'react';
import { Alert, ScrollView, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import Storage from '../data/Storage';
import { useTokens } from '../components/Theme';
import { fonts, radius, space } from '../components/tokens';
import { AppButton, Banner, Card, EmptyState, ScreenHeader } from '../components/ui';
import { computeReconcile, isCheckable } from '../utils/WalletReconcile';
import { reconcileWallet } from '../utils/FeatureService';
import { formatMoney, parseNonNegative } from '../utils/Format';
import { loadMissed } from '../utils/MissedSms';

export const BALANCE_CHECK_KEY = 'balance_check_last'; // ISO of the last check

/** The gap line for one account, or null before a balance is typed. */
export const gapFor = (account, text) => {
  if (String(text ?? '').trim() === '') return null;
  const value = parseNonNegative(text);
  if (value == null) return { error: 'Enter the balance (0 or more)' };
  return computeReconcile(account, value);
};

export default function BalanceCheckScreen({ navigation }) {
  const t = useTokens();
  const [accounts, setAccounts] = useState([]);
  const [entered, setEntered] = useState({});
  const [missed, setMissed] = useState(0);
  const [done, setDone] = useState({}); // id → 'saved' | 'matches'
  const [requestIds] = useState(() => ({}));

  const load = useCallback(async () => {
    const all = JSON.parse((await Storage.getItem('user_wealth_accounts')) || '[]');
    setAccounts(all.filter(isCheckable));
    setMissed(((await loadMissed().catch(() => null))?.items || []).length);
  }, []);
  useFocusEffect(
    useCallback(() => {
      load().catch((e) => Alert.alert('Load error', e.message));
    }, [load])
  );

  const markChecked = () => Storage.setItem(BALANCE_CHECK_KEY, new Date().toISOString());

  const save = (account, mode) => {
    const value = parseNonNegative(entered[account.id]);
    requestIds[account.id] = requestIds[account.id] || `check_${account.id}_${Date.now()}`;
    return reconcileWallet(account.id, value, { requestId: requestIds[account.id], mode })
      .then(async () => {
        await markChecked();
        setDone((d) => ({ ...d, [account.id]: 'saved' }));
        await load();
      })
      .catch((e) => Alert.alert('Could not save', e.message));
  };

  const confirmGap = (account, gap) => {
    if (gap.action === 'expense')
      Alert.alert(
        'Save the gap?',
        `${formatMoney(gap.diff)} left ${account.name} without a message. Save it as one "Unrecorded spends" entry? Add the ones you remember first.`,
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Save', onPress: () => save(account, 'income') },
        ]
      );
    else
      Alert.alert(
        'Balance is higher',
        `${account.name} has ${formatMoney(-gap.diff)} more than tracked. Save a balance correction?`,
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Save correction', onPress: () => save(account, 'income') },
        ]
      );
  };

  const box = {
    borderWidth: 1,
    borderColor: t.inputBorder,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    color: t.text,
    fontFamily: fonts.body,
    fontSize: 16,
    marginTop: space.sm,
  };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: t.bg }}>
      <ScreenHeader title="Balance check" onBack={() => navigation.goBack()} />
      <ScrollView
        contentContainerStyle={{ paddingHorizontal: space.xl, paddingBottom: space.xxl }}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={{ color: t.text2, fontFamily: fonts.body, fontSize: 15, marginBottom: space.md }}>
          Type the balance your bank or wallet app shows now. If it is lower than tracked, some payments were
          missed: banks send no SMS under ₹500.
        </Text>
        {missed > 0 ? (
          <Banner
            testID="balance-missed-banner"
            tone="warn"
            title={`${missed} payment${missed === 1 ? '' : 's'} waiting in Review`}
            body="Add them first. The gap gets smaller."
            action={{
              label: 'Open Review',
              onPress: () => navigation.navigate('ReviewAccounts', { tab: 'missed' }),
            }}
          />
        ) : null}
        {!accounts.length ? (
          <EmptyState
            icon="wallet-outline"
            title="No bank or wallet accounts yet"
            body="Add an account under Accounts to check its balance."
          />
        ) : null}
        {accounts.map((a) => {
          const gap = gapFor(a, entered[a.id]);
          const state = done[a.id];
          let line = null;
          if (state === 'saved') line = { text: 'Saved. Balance now matches.', color: t.income };
          else if (gap?.error) line = { text: gap.error, color: t.dangerText };
          else if (gap?.action === 'none') line = { text: 'Matches. Nothing missed.', color: t.income };
          else if (gap?.action === 'expense')
            line = { text: `${formatMoney(gap.diff)} not tracked`, color: t.warnText };
          else if (gap?.action === 'income')
            line = { text: `${formatMoney(-gap.diff)} more than tracked`, color: t.warnText };
          return (
            <Card key={a.id} testID={`check-${a.id}`}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                <Text style={{ color: t.text, fontFamily: fonts.semibold, fontSize: 16, flex: 1 }}>
                  {a.name}
                </Text>
                <Text style={{ color: t.muted, fontFamily: fonts.body, fontSize: 14 }}>
                  Tracked {formatMoney(Number(a.balance) || 0)}
                </Text>
              </View>
              <TextInput
                testID={`balance-${a.id}`}
                accessibilityLabel={`Balance now in ${a.name}`}
                placeholder="Balance now"
                placeholderTextColor={t.placeholder}
                keyboardType="decimal-pad"
                value={entered[a.id] || ''}
                onChangeText={(v) => {
                  setEntered((e) => ({ ...e, [a.id]: v }));
                  setDone((d) => ({ ...d, [a.id]: undefined }));
                }}
                onEndEditing={() => gapFor(a, entered[a.id])?.action === 'none' && markChecked()}
                style={box}
              />
              {line ? (
                <Text
                  style={{ color: line.color, fontFamily: fonts.medium, fontSize: 14, marginTop: space.sm }}
                >
                  {line.text}
                </Text>
              ) : null}
              {!state && (gap?.action === 'expense' || gap?.action === 'income') ? (
                <View style={{ flexDirection: 'row', gap: space.sm, marginTop: space.md, flexWrap: 'wrap' }}>
                  {gap.action === 'expense' ? (
                    <AppButton
                      title="Add a payment"
                      size="sm"
                      variant="secondary"
                      icon="add"
                      onPress={() =>
                        navigation.navigate('AddTransaction', { prefill: { accountName: a.name } })
                      }
                    />
                  ) : null}
                  <AppButton
                    title={gap.action === 'expense' ? 'Save gap' : 'Save correction'}
                    size="sm"
                    onPress={() => confirmGap(a, gap)}
                  />
                </View>
              ) : null}
            </Card>
          );
        })}
      </ScrollView>
    </SafeAreaView>
  );
}
