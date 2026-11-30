/**
 * Review accounts (Phase 12 A2, design C5.4 / docs/design/Review new accounts found.png).
 * "Accounts": one card per account found in SMS (Phase 15: View details, unknown banks). Add creates it and moves every matching
 * capture to it; Link to existing assigns them to an account the owner already has.
 * "Check": the other review items (pick account, pick wallet, possible self-transfer …).
 */
import React, { useCallback, useMemo, useState } from 'react';
import { Alert, FlatList, Modal, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import Storage from '../data/Storage';
import { getAll, update } from '../data/TransactionRepo';
import {
  addAllDiscoveredAccounts,
  pickCaptureWallet,
  rejectCapture,
  resolveCaptureAccount,
  linkRefund,
  dismissRefund,
  bulkApply,
  undoLastBulk,
} from '../utils/FeatureService';
import { loadCategorised, dropCategorised } from '../utils/NotificationActions';
import UpdateSimilarSheet from '../components/UpdateSimilarSheet';
import { showSnackbar } from '../utils/Snackbar';
import { discoverAccounts, checkItems, groupLabel, isUnknownBank } from '../utils/AccountDiscovery';
import { describeCapture, reviewHint, debitCardQuestion } from '../utils/ReviewText';
import { formatMoney } from '../utils/Format';
import { useTokens } from '../components/Theme';
import { fonts, radius, space } from '../components/tokens';
import ScreenHeader from '../components/ui/ScreenHeader';
import AppButton from '../components/ui/AppButton';
import Card from '../components/ui/Card';
import Segmented from '../components/ui/Segmented';
import { accountInitials } from '../utils/TransactionList';
import { emiSuggestions } from '../utils/LoanLink';
import { loadDismissed } from '../utils/LoanService';
import RefundMatchSheet from '../components/RefundMatchSheet';
import MissedList from '../components/MissedList';
import { loadMissed } from '../utils/MissedSms';
import { formatDayTime } from '../utils/DateTime';
import { payeeOf, payeeName, payeeKey, findSimilar } from '../utils/PayeeMatch';

const SPENDABLE = ['Bank Account', 'Credit Card', 'Cash', 'Wallet'];

const initials = accountInitials;

export const groupSubtitle = (g) => {
  const n = `${g.count} transaction${g.count === 1 ? '' : 's'}`;
  if (g.suggested.type === 'Credit Card')
    return Number.isFinite(g.availableLimit)
      ? `Credit card · limit seen ${formatMoney(g.availableLimit, { maximumFractionDigits: 0 })} · ${n}`
      : `Credit card · ${n}`;
  if (g.suggested.type === 'Wallet') return `Wallet · ${n}`;
  return `Savings account · ${n}`;
};

export default function ReviewAccountsScreen({ navigation, route }) {
  const t = useTokens();
  const [rows, setRows] = useState([]);
  const [accounts, setAccounts] = useState([]);
  // C1: 'missed' | 'new' (Accounts) | 'check'; 'accounts' is accepted too
  const [tab, setTab] = useState(() => {
    const p = route?.params?.tab;
    return p === 'accounts' ? 'new' : p || 'new';
  });
  const [busy, setBusy] = useState(false);
  const [linking, setLinking] = useState(null); // group being linked to an existing account

  const [dismissed, setDismissed] = useState([]); // C4: "Not a loan" payee|amount keys
  const [fromNotif, setFromNotif] = useState([]); // E3: categorised from notification buttons
  const [cats, setCats] = useState([]);
  const [similar, setSimilar] = useState(null); // { result, before, id } while the sheet is open
  const [missed, setMissed] = useState(null); // D4: what Sync now found
  const load = useCallback(async () => {
    setMissed(await loadMissed());
    setAccounts(JSON.parse((await Storage.getItem('user_wealth_accounts')) || '[]'));
    const all = await getAll();
    setRows(all);
    setDismissed(await loadDismissed());
    setFromNotif(await loadCategorised(all)); // E3
    setCats(JSON.parse((await Storage.getItem('user_categories')) || '[]'));
  }, []);
  useFocusEffect(
    useCallback(() => {
      load().catch((e) => Alert.alert('Load error', e.message));
    }, [load])
  );

  const groups = useMemo(() => discoverAccounts(rows), [rows]);
  const missedCount = (missed?.items?.length || 0) + (missed?.unreadable?.length || 0);
  const checks = useMemo(() => checkItems(rows), [rows]);
  // E5: refund-like credits not yet matched to a purchase
  const refundHints = useMemo(
    () => rows.filter((x) => x.refundCandidate && !x.refundOf && !x.refundDismissed),
    [rows]
  );
  const [matching, setMatching] = useState(null);
  const loanHints = useMemo(
    () => emiSuggestions(rows, Object.fromEntries(accounts.map((a) => [String(a.id), a])), dismissed),
    [rows, accounts, dismissed]
  );

  // E3: "apply to similar" for a category chosen on a notification (never applied silently)
  const offerSimilar = async (e) => {
    const tx = rows.find((x) => String(x.id) === String(e.id));
    const before = { ...tx, category: e.from || 'General' };
    const result = findSimilar(before, tx, rows, { categories: cats });
    if (result.matches.length) return setSimilar({ result, before, id: e.id });
    await dropCategorised([e.id]);
    showSnackbar({ text: `No other ${payeeName(tx) || 'similar'} transactions` });
    return load();
  };
  const applySimilar = async ({ ids, changes, future }) => {
    const { before, id } = similar;
    setBusy(true);
    try {
      const { updated } = await bulkApply(ids, changes, {
        ruleKey: future ? payeeKey(before, { categories: cats }) : null,
        ruleLabel: payeeName(before),
      });
      await dropCategorised([id]);
      setSimilar(null);
      await load();
      showSnackbar({
        text: `Updated ${updated} transaction${updated === 1 ? '' : 's'}`,
        duration: 10000,
        action: {
          label: 'Undo',
          onPress: async () => {
            const r = await undoLastBulk().catch(() => null);
            showSnackbar({ text: r ? 'Undone' : 'Nothing to undo' });
            load();
          },
        },
      });
    } catch (err) {
      Alert.alert('Could not update', err.message);
    } finally {
      setBusy(false);
    }
  };
  const closeSimilar = async () => {
    await dropCategorised([similar.id]);
    setSimilar(null);
    load();
  };

  const run = async (action) => {
    setBusy(true);
    try {
      await action();
      await load();
    } catch (e) {
      Alert.alert('Cannot complete', e.message);
    } finally {
      setBusy(false);
    }
  };

  // linking = { name, type, txId, allowCreate }: a discovered group, or a debit card (A11)
  const linkChoices = linking
    ? accounts.filter((a) => SPENDABLE.includes(a.type) && a.type === linking.type)
    : [];
  const linkGroup = (g) => setLinking({ name: g.suggested.name, type: g.suggested.type, txId: g.firstTxId });

  const openDetails = (g) => navigation.navigate('ReviewAccountDetail', { signature: g.signature });
  const renderGroup = ({ item: g }) => {
    const isCard = g.suggested.type === 'Credit Card';
    const unknown = isUnknownBank(g);
    const label = groupLabel(g);
    return (
      <Card testID={`group-${g.signature}`}>
        <View style={styles.groupHead}>
          <View
            style={[
              styles.badge,
              { backgroundColor: unknown ? t.divider : isCard ? t.primarySoft : t.dangerBg },
            ]}
          >
            {unknown ? (
              <Text style={{ color: t.text2, fontFamily: fonts.bold, fontSize: 16 }}>?</Text>
            ) : isCard ? (
              <Ionicons name="card-outline" size={22} color={t.primary} />
            ) : (
              <Text style={{ color: t.dangerText, fontFamily: fonts.bold }}>
                {initials(g.suggested.name)}
              </Text>
            )}
          </View>
          <View style={{ flex: 1 }}>
            <Text style={[styles.groupName, { color: t.text }]}>{label}</Text>
            <Text style={{ color: t.muted, fontFamily: fonts.body, fontSize: 14, marginTop: 2 }}>
              {groupSubtitle(g)}
            </Text>
          </View>
          <Text
            accessibilityRole="button"
            accessibilityLabel={`View details of ${label}`}
            onPress={() => openDetails(g)}
            style={{
              color: t.primary,
              fontFamily: fonts.semibold,
              fontSize: 15,
              textDecorationLine: 'underline',
              minHeight: 44,
              textAlignVertical: 'center',
              paddingVertical: space.md,
              paddingLeft: space.sm,
            }}
          >
            View details
          </Text>
        </View>
        <View style={styles.buttons}>
          <AppButton
            title={isCard ? 'Add card' : 'Add account'}
            accessibilityLabel={`Add ${label}`}
            disabled={busy}
            style={{ flex: 1 }}
            // an unknown bank needs a name first: the details screen asks for it
            onPress={() =>
              unknown ? openDetails(g) : run(() => resolveCaptureAccount(g.firstTxId, { create: true }))
            }
          />
          <AppButton
            title="Link to existing"
            accessibilityLabel={`Link ${g.suggested.name} to an existing account`}
            variant="secondary"
            disabled={busy}
            style={{ flex: 1 }}
            onPress={() => linkGroup(g)}
          />
        </View>
      </Card>
    );
  };

  const renderDebitCard = (tx) => {
    const candidates = accounts.filter((a) =>
      (tx.accountCandidates || []).map(String).includes(String(a.id))
    );
    const only = candidates.length === 1 ? candidates[0] : null;
    const other = () =>
      setLinking({
        name: `Debit Card ••${tx.cardLast4}`,
        type: 'Bank Account',
        txId: tx.id,
        allowCreate: true,
      });
    return (
      <View style={{ marginTop: space.sm }}>
        <Text style={{ color: t.text, fontSize: 15, fontFamily: fonts.semibold }}>
          {debitCardQuestion(tx, only)}
        </Text>
        {tx.groupCount > 1 && (
          <Text style={{ color: t.muted, marginTop: 2 }}>{tx.groupCount} transactions with this card</Text>
        )}
        <View style={styles.buttons}>
          {only ? (
            <AppButton
              title="Yes"
              size="sm"
              style={{ flex: 1 }}
              accessibilityLabel={`Yes, Debit Card ••${tx.cardLast4} is linked to ${only.name}`}
              onPress={() => run(() => resolveCaptureAccount(tx.id, { accountId: only.id }))}
            />
          ) : (
            candidates.map((a) => (
              <AppButton
                key={a.id}
                title={a.name}
                size="sm"
                variant="secondary"
                style={{ flex: 1 }}
                onPress={() => run(() => resolveCaptureAccount(tx.id, { accountId: a.id }))}
              />
            ))
          )}
          <AppButton
            title="Different account"
            size="sm"
            variant="secondary"
            style={{ flex: 1 }}
            onPress={other}
          />
        </View>
      </View>
    );
  };

  const renderCheck = ({ item: tx }) => (
    <Card>
      <Text style={{ color: t.text, fontFamily: fonts.semibold, fontSize: 15 }}>{describeCapture(tx)}</Text>
      <Text style={{ color: t.muted, marginTop: 2 }}>
        {tx.category} · {formatDayTime(tx.fullDate) || tx.date}
      </Text>
      {reviewHint(tx) ? <Text style={{ color: t.warnText, marginTop: 4 }}>{reviewHint(tx)}</Text> : null}
      {tx.reviewReason === 'link_debit_card' && tx.accountUnresolved && renderDebitCard(tx)}
      {tx.reviewReason === 'pick_account' && (
        <View style={styles.chips}>
          {accounts
            .filter((a) => (tx.accountCandidates || []).map(String).includes(String(a.id)))
            .map((a) => (
              <AppButton
                key={a.id}
                title={a.name}
                size="sm"
                variant="secondary"
                style={{ marginRight: space.sm }}
                onPress={() => run(() => resolveCaptureAccount(tx.id, { accountId: a.id }))}
              />
            ))}
        </View>
      )}
      {tx.reviewReason === 'pick_wallet' && (
        <View style={styles.chips}>
          {accounts
            .filter((a) => a.type === 'Wallet')
            .map((a) => (
              <AppButton
                key={a.id}
                title={a.name}
                size="sm"
                variant="secondary"
                style={{ marginRight: space.sm }}
                onPress={() => run(() => pickCaptureWallet(tx.id, a.id))}
              />
            ))}
        </View>
      )}
      <View style={styles.buttons}>
        {!tx.accountUnresolved && (
          <AppButton
            title="Confirm"
            size="sm"
            style={{ flex: 1 }}
            onPress={() => run(() => update(tx.id, { reviewStatus: 'confirmed' }))}
          />
        )}
        <AppButton
          title="Edit"
          size="sm"
          variant="secondary"
          style={{ flex: 1 }}
          onPress={() => navigation.navigate('TransactionDetail', { transaction: tx })}
        />
        <AppButton
          title="Undo"
          size="sm"
          variant="danger"
          style={{ flex: 1 }}
          accessibilityLabel="Undo capture"
          onPress={() =>
            Alert.alert('Undo capture?', 'Delete this transaction and reverse its balance change?', [
              { text: 'Cancel' },
              { text: 'Undo', onPress: () => run(() => rejectCapture(tx.id)) },
            ])
          }
        />
      </View>
    </Card>
  );

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: t.bg }}>
      <ScreenHeader title="Review" onBack={() => navigation.goBack()} />
      <RefundMatchSheet
        visible={!!matching}
        refund={matching}
        txs={rows}
        accountsById={Object.fromEntries(accounts.map((a) => [String(a.id), a]))}
        busy={busy}
        onClose={() => setMatching(null)}
        onLink={(purchaseId) => run(() => linkRefund(matching.id, purchaseId)).then(() => setMatching(null))}
        onNotRefund={() => run(() => dismissRefund(matching.id)).then(() => setMatching(null))}
      />
      <UpdateSimilarSheet
        visible={!!similar}
        result={similar?.result}
        oldName={similar ? payeeName(similar.before) || similar.before.category : ''}
        busy={busy}
        onOnlyThis={() => closeSimilar().catch(() => null)}
        onUpdate={applySimilar}
      />
      {tab === 'new' ? (
        <Text style={[styles.intro, { color: t.text2 }]}>
          We read these accounts from your bank SMS. Add each one once and every matching transaction moves to
          it.
        </Text>
      ) : (
        <View style={{ height: space.md }} />
      )}
      <Segmented
        style={{ marginHorizontal: space.xl, marginBottom: space.md }}
        value={tab}
        onChange={setTab}
        options={[
          ...(missedCount || tab === 'missed' ? [{ value: 'missed', label: `Missed · ${missedCount}` }] : []),
          { value: 'new', label: `Accounts · ${groups.length}` },
          {
            value: 'check',
            label: `Check · ${checks.length + loanHints.length + refundHints.length + (fromNotif.length ? 1 : 0)}`,
          },
        ]}
      />
      {tab === 'missed' ? (
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ flexGrow: 1 }}>
          <MissedList
            missed={missed}
            accounts={accounts}
            categories={cats}
            navigation={navigation}
            onChange={load}
          />
        </ScrollView>
      ) : tab === 'new' ? (
        <FlatList
          data={groups}
          keyExtractor={(g) => g.signature}
          renderItem={renderGroup}
          contentContainerStyle={styles.list}
          ListEmptyComponent={
            <Text style={{ color: t.muted, textAlign: 'center', marginTop: space.xxl }}>
              No new accounts in your SMS.
            </Text>
          }
        />
      ) : (
        <FlatList
          data={checks}
          keyExtractor={(tx) => String(tx.id)}
          renderItem={renderCheck}
          contentContainerStyle={styles.list}
          ListHeaderComponent={
            <View>
              {fromNotif.length ? (
                <Card testID="notif-similar">
                  <Text style={{ color: t.text, fontFamily: fonts.semibold, fontSize: 15 }}>
                    {`You categorised ${fromNotif.length} from notifications · apply to similar?`}
                  </Text>
                  {fromNotif.map((e) => {
                    const tx = rows.find((x) => String(x.id) === String(e.id));
                    return (
                      <View
                        key={e.id}
                        style={{ flexDirection: 'row', alignItems: 'center', marginTop: space.sm }}
                      >
                        <Text style={{ flex: 1, color: t.text2 }}>
                          {`${formatMoney(tx.amount)} at ${payeeOf(tx)} → ${e.to}`}
                        </Text>
                        <AppButton
                          title="Similar"
                          size="sm"
                          variant="secondary"
                          accessibilityLabel={`Apply ${e.to} to similar ${payeeOf(tx)} transactions`}
                          onPress={() =>
                            offerSimilar(e).catch((err) => Alert.alert('Cannot check', err.message))
                          }
                        />
                      </View>
                    );
                  })}
                  <AppButton
                    title="Dismiss"
                    size="sm"
                    variant="secondary"
                    style={{ marginTop: space.sm, alignSelf: 'flex-start' }}
                    onPress={() => dropCategorised().then(load)}
                  />
                </Card>
              ) : null}
              {refundHints.map((r) => (
                <Card key={`refund-${r.id}`} testID={`refund-hint-${r.id}`}>
                  <Text style={{ color: t.text, fontFamily: fonts.semibold, fontSize: 15 }}>
                    {`${formatMoney(r.amount)} from ${payeeOf(r)}`}
                  </Text>
                  <Text style={{ color: t.warnText, marginTop: 4 }}>Looks like a refund.</Text>
                  <AppButton
                    title="Match to a purchase"
                    size="sm"
                    variant="secondary"
                    style={{ marginTop: space.sm, alignSelf: 'flex-start' }}
                    onPress={() => setMatching(r)}
                  />
                </Card>
              ))}
              {loanHints.map((h) => (
                <Card key={h.key} testID={`loan-hint-${h.key}`}>
                  <Text style={{ color: t.text, fontFamily: fonts.semibold, fontSize: 15 }}>
                    {h.payee} · {h.debits.length} auto-debits
                  </Text>
                  <Text style={{ color: t.muted, marginTop: 2 }}>
                    {h.loans.map((l) => `${formatMoney(l.amount)} on day ${l.debitDay}`).join(' · ')}
                  </Text>
                  <Text style={{ color: t.warnText, marginTop: 4 }}>Looks like a loan EMI.</Text>
                  <AppButton
                    title="Link to a loan"
                    size="sm"
                    variant="secondary"
                    style={{ marginTop: space.sm, alignSelf: 'flex-start' }}
                    onPress={() => navigation.navigate('BankEmi', { payee: h.key })}
                  />
                </Card>
              ))}
            </View>
          }
          ListEmptyComponent={
            loanHints.length || refundHints.length || fromNotif.length ? null : (
              <Text style={{ color: t.muted, textAlign: 'center', marginTop: space.xxl }}>
                Nothing to check.
              </Text>
            )
          }
        />
      )}
      {tab === 'new' && groups.length > 0 && (
        <View style={[styles.footer, { borderColor: t.border, backgroundColor: t.bg }]}>
          <AppButton
            title={`Add all ${groups.length} account${groups.length === 1 ? '' : 's'}`}
            size="lg"
            variant="ink"
            loading={busy}
            onPress={() => run(() => addAllDiscoveredAccounts())}
          />
        </View>
      )}

      <Modal visible={!!linking} transparent animationType="slide" onRequestClose={() => setLinking(null)}>
        <View style={styles.sheetWrap}>
          <View style={[styles.sheet, { backgroundColor: t.card }]}>
            <Text style={[styles.groupName, { color: t.text, marginBottom: space.sm }]}>
              Link {linking?.name} to
            </Text>
            <ScrollView style={{ maxHeight: 320 }}>
              {linkChoices.length === 0 ? (
                <Text style={{ color: t.muted }}>
                  You have no {linking?.type === 'Credit Card' ? 'credit cards' : 'accounts of this type'}{' '}
                  yet.
                  {linking?.allowCreate ? '' : ' Use Add instead.'}
                </Text>
              ) : (
                linkChoices.map((a) => (
                  <AppButton
                    key={a.id}
                    title={a.name}
                    variant="secondary"
                    onPress={() => {
                      const { txId } = linking;
                      setLinking(null);
                      run(() => resolveCaptureAccount(txId, { accountId: a.id }));
                    }}
                  />
                ))
              )}
            </ScrollView>
            {linking?.allowCreate && (
              <AppButton
                title="Add as a new account"
                variant="dashed"
                icon="add"
                onPress={() => {
                  const { txId } = linking;
                  setLinking(null);
                  run(() => resolveCaptureAccount(txId, { create: true }));
                }}
              />
            )}
            <AppButton title="Cancel" variant="secondary" onPress={() => setLinking(null)} />
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  intro: {
    fontFamily: fonts.body,
    fontSize: 15,
    lineHeight: 22,
    paddingHorizontal: space.xl,
    marginVertical: space.md,
  },
  list: { paddingHorizontal: space.xl, paddingBottom: 120 },
  groupHead: { flexDirection: 'row', alignItems: 'center', marginBottom: space.md },
  badge: {
    width: 44,
    height: 44,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: space.md,
  },
  groupName: { fontFamily: fonts.semibold, fontSize: 17 },
  buttons: { flexDirection: 'row', gap: space.sm, marginTop: space.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', marginTop: space.sm },
  footer: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    padding: space.xl,
    borderTopWidth: 1,
  },
  sheetWrap: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.35)' },
  sheet: { padding: space.xl, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl },
});
