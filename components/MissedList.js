/**
 * Review → Missed (Phase 15 D4, docs/design/32-review-missed.png): what Sync now found. Nothing
 * is added until the owner ticks it and taps "Add N selected". Likely duplicates come unticked
 * on a soft amber background with their reason. SMS that couldn't be read wait below with
 * "Not a transaction" and "Add by hand".
 */
import React, { useState } from 'react';
import { Alert, Pressable, Text, View } from 'react-native';
import { useTokens } from './Theme';
import { fonts, space } from './tokens';
import AppButton from './ui/AppButton';
import Card from './ui/Card';
import OptionSheet from './ui/OptionSheet';
import { syncNow } from '../utils/SyncNow';
import { Checkbox, SmsBox } from './SmsBox';
import { payeeOf } from '../utils/PayeeMatch';
import { shortAccountName } from '../utils/TransactionList';
import { formatDayTime, formatTime } from '../utils/DateTime';
import { formatMoney } from '../utils/Format';
import { bulkDelete } from '../utils/FeatureService';
import {
  addMissed,
  dropUnreadable,
  ignoreMissed,
  prefillFromSms,
  restoreMissed,
  setTicked,
  tickedTotals,
  updateMissed,
} from '../utils/MissedSms';
import { showSnackbar } from '../utils/Snackbar';
import { DEFAULT_EXPENSE_CATS, INCOME_CATS, SPENDABLE } from '../utils/ManualEntry';

const intro = (missed) => {
  if (!missed?.at) return 'Nothing is added until you pick.';
  const when = new Date(missed.at);
  const today = new Date().toDateString() === when.toDateString();
  const span = missed.since ? 'since the date you picked' : `last ${missed.days || 7} days`;
  return `Sync now found these in your SMS (${span}, ${today ? 'today' : formatDayTime(when).split(',')[0]} ${formatTime(when)}). Nothing is added until you pick.`;
};

export default function MissedList({ missed, accounts = [], categories, navigation, onChange }) {
  const t = useTokens();
  const [open, setOpen] = useState(new Set());
  const [busy, setBusy] = useState(false);
  const [fixing, setFixing] = useState(null); // { item, what: null | 'category' | 'account' }
  const items = missed?.items || [];
  const unreadable = missed?.unreadable || [];
  const ticked = items.filter((x) => x.ticked);
  const unticked = items.filter((x) => !x.ticked);
  const totals = tickedTotals(items);
  const all = items.length > 0 && ticked.length === items.length;
  const some = ticked.length > 0 && !all;
  const spendable = accounts.filter((a) => SPENDABLE.includes(a.type));

  const act = async (fn) => {
    setBusy(true);
    try {
      await fn();
      await onChange();
    } catch (e) {
      Alert.alert('Could not complete', e.message);
    } finally {
      setBusy(false);
    }
  };
  const toggleOpen = (id) => {
    const next = new Set(open);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setOpen(next);
  };

  const add = () =>
    act(async () => {
      const chosen = ticked.map((x) => ({ ...x }));
      const r = await addMissed(chosen.map((x) => x.id));
      showSnackbar({
        text: `Added ${r.added} transaction${r.added === 1 ? '' : 's'}`,
        duration: 10000,
        action: {
          label: 'Undo',
          onPress: async () => {
            await bulkDelete(r.addedIds).catch(() => null);
            await restoreMissed(chosen.filter((x) => r.addedIds.includes(x.id)));
            onChange();
          },
        },
      });
    });
  const ignore = () =>
    Alert.alert(
      `Ignore ${unticked.length} transaction${unticked.length === 1 ? '' : 's'}?`,
      'They are not offered again.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Ignore',
          style: 'destructive',
          onPress: () => act(() => ignoreMissed(unticked.map((x) => x.id))),
        },
      ]
    );

  if (!items.length && !unreadable.length)
    return (
      <View
        testID="missed-empty"
        style={{ alignItems: 'center', paddingHorizontal: space.xl, marginTop: space.xxl }}
      >
        <Text style={{ color: t.muted, fontFamily: fonts.body, fontSize: 15, textAlign: 'center' }}>
          Nothing missed. Sync now checks the last 7 days of SMS.
        </Text>
        <AppButton
          title="Sync now"
          icon="refresh"
          variant="secondary"
          loading={busy}
          style={{ marginTop: space.lg }}
          onPress={() => act(() => syncNow())}
        />
      </View>
    );

  const cats = (item) =>
    item.type === 'income' ? INCOME_CATS : categories?.length ? categories : DEFAULT_EXPENSE_CATS;
  return (
    <View style={{ flex: 1 }}>
      <View style={{ paddingHorizontal: space.xl, paddingBottom: 120 }}>
        <Text
          style={{
            color: t.text2,
            fontFamily: fonts.body,
            fontSize: 15,
            lineHeight: 22,
            marginBottom: space.md,
          }}
        >
          {intro(missed)}
        </Text>
        {items.length ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: space.sm }}>
            <Checkbox
              testID="select-all"
              label="Select all"
              checked={all}
              mixed={some}
              onPress={() =>
                act(() =>
                  setTicked(
                    items.map((x) => x.id),
                    !all
                  )
                )
              }
            />
            <Text style={{ flex: 1, color: t.text, fontFamily: fonts.semibold, fontSize: 15 }}>
              {`${ticked.length} of ${items.length} selected`}
            </Text>
            <Text testID="missed-totals" style={{ color: t.muted, fontFamily: fonts.body, fontSize: 14 }}>
              {[
                totals.out ? `${formatMoney(totals.out, { maximumFractionDigits: 0 })} out` : null,
                totals.in ? `${formatMoney(totals.in, { maximumFractionDigits: 0 })} in` : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </Text>
          </View>
        ) : null}
        {items.map((x) => {
          const id = String(x.id);
          const acc = accounts.find((a) => String(a.id) === String(x.accountId));
          const accName = shortAccountName(acc?.name || x.account || '', acc?.last4 || x.last4);
          const dup = !!x.likelyDuplicateOf;
          const sign = x.type === 'income' ? '+' : x.type === 'expense' ? '−' : '';
          return (
            <Card
              key={id}
              testID={`missed-${id}`}
              padding={space.md}
              style={dup ? { backgroundColor: t.warnBg, borderColor: t.warnBorder } : null}
            >
              <View style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
                <Checkbox
                  testID={`tick-${id}`}
                  label={`Add ${payeeOf(x)}`}
                  checked={!!x.ticked}
                  onPress={() => act(() => setTicked([x.id], !x.ticked))}
                />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Fix ${payeeOf(x)} before adding`}
                  onPress={() => setFixing({ item: x, what: null })}
                  style={{ flex: 1, flexDirection: 'row', paddingLeft: space.xs }}
                >
                  <View style={{ flex: 1, paddingRight: space.sm }}>
                    <Text style={{ color: t.text, fontFamily: fonts.semibold, fontSize: 16 }}>
                      {payeeOf(x)}
                    </Text>
                    <Text style={{ color: t.muted, fontFamily: fonts.body, fontSize: 14, marginTop: 2 }}>
                      {[accName, formatDayTime(x.fullDate)].filter(Boolean).join(' · ')}
                    </Text>
                    {dup ? (
                      <Text
                        style={{ color: t.warnText, fontFamily: fonts.medium, fontSize: 13, marginTop: 4 }}
                      >
                        {x.duplicateReason}
                      </Text>
                    ) : null}
                  </View>
                  <Text
                    style={{
                      color: x.type === 'income' ? t.income : x.type === 'expense' ? t.expense : t.text,
                      fontFamily: fonts.semibold,
                      fontSize: 16,
                    }}
                  >
                    {`${sign}${formatMoney(x.amount)}`}
                  </Text>
                </Pressable>
              </View>
              <View style={{ paddingLeft: 48 }}>
                <Text
                  accessibilityRole="button"
                  onPress={() => toggleOpen(id)}
                  style={{
                    color: t.primary,
                    fontFamily: fonts.semibold,
                    fontSize: 14,
                    paddingVertical: space.xs,
                  }}
                >
                  {`${open.has(id) ? 'Hide' : 'Show'} ${x.sms?.kind === 'email' ? 'email' : 'SMS'}`}
                </Text>
                {open.has(id) ? <SmsBox tx={x} /> : null}
              </View>
            </Card>
          );
        })}

        {unreadable.length ? (
          <>
            <Text
              style={{
                color: t.text,
                fontFamily: fonts.semibold,
                fontSize: 17,
                marginTop: space.lg,
                marginBottom: space.sm,
              }}
            >
              {`Couldn't read · ${unreadable.length}`}
            </Text>
            {unreadable.map((u) => (
              <Card key={u.id} testID={`unreadable-${u.id}`} padding={space.md}>
                <Text style={{ color: t.muted, fontFamily: fonts.bold, fontSize: 12, letterSpacing: 0.5 }}>
                  {`SMS FROM ${String(u.sender || 'BANK').toUpperCase()}${u.date ? ` · ${formatDayTime(u.date)}` : ''}`}
                </Text>
                <Text
                  selectable
                  style={{
                    color: t.text,
                    fontFamily: fonts.body,
                    fontSize: 15,
                    lineHeight: 22,
                    marginTop: 4,
                  }}
                >
                  {u.body}
                </Text>
                <View style={{ flexDirection: 'row', gap: space.sm, marginTop: space.sm }}>
                  <AppButton
                    title="Not a transaction"
                    size="sm"
                    variant="secondary"
                    style={{ flex: 1 }}
                    onPress={() => act(() => dropUnreadable(u.id))}
                  />
                  <AppButton
                    title="Add by hand"
                    size="sm"
                    style={{ flex: 1 }}
                    onPress={() => {
                      const p = prefillFromSms(u);
                      navigation.navigate('AddTransaction', {
                        type: p.type,
                        prefill: p,
                        fromUnreadable: u.id,
                      });
                    }}
                  />
                </View>
              </Card>
            ))}
          </>
        ) : null}
      </View>

      {items.length ? (
        <View
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            bottom: 0,
            flexDirection: 'row',
            gap: space.md,
            padding: space.lg,
            borderTopWidth: 1,
            borderColor: t.border,
            backgroundColor: t.bg,
          }}
        >
          <AppButton
            title={`Ignore ${unticked.length}`}
            variant="secondary"
            style={{ flex: 1 }}
            disabled={busy || !unticked.length}
            onPress={ignore}
          />
          <AppButton
            testID="add-selected"
            title={`Add ${ticked.length} selected`}
            style={{ flex: 1.4 }}
            loading={busy}
            disabled={busy || !ticked.length}
            onPress={add}
          />
        </View>
      ) : null}

      <OptionSheet
        visible={!!fixing && !fixing.what}
        title="Before adding"
        options={
          fixing
            ? [
                { value: 'category', label: `Category: ${fixing.item.category || 'None'}` },
                {
                  value: 'account',
                  label: `Account: ${shortAccountName(fixing.item.account || '', fixing.item.last4) || 'Not set'}`,
                },
              ]
            : []
        }
        onSelect={(what) => setFixing((f) => ({ ...f, what }))}
        onClose={() => setFixing(null)}
      />
      <OptionSheet
        visible={fixing?.what === 'category'}
        title="Category"
        value={fixing?.item.category}
        options={fixing ? cats(fixing.item).map((c) => ({ value: c, label: c })) : []}
        onSelect={(category) => {
          const { item } = fixing;
          setFixing(null);
          act(() => updateMissed(item.id, { category, categorySource: 'user' }));
        }}
        onClose={() => setFixing(null)}
      />
      <OptionSheet
        visible={fixing?.what === 'account'}
        title="Account"
        value={fixing?.item.accountId}
        options={spendable.map((a) => ({
          value: a.id,
          label: shortAccountName(a.name, a.last4),
          sublabel: a.type,
        }))}
        onSelect={(accountId) => {
          const { item } = fixing;
          const a = spendable.find((x) => String(x.id) === String(accountId));
          setFixing(null);
          act(() => updateMissed(item.id, { accountId: a.id, account: a.name }));
        }}
        onClose={() => setFixing(null)}
      />
    </View>
  );
}
