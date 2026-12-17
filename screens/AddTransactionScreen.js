/**
 * Add expense / Add income (Phase 15 A2, docs/design/29-add-expense.png).
 * Route 'AddTransaction' with params { type: 'expense' | 'income', prefill?, scanBill? }; the old
 * 'Expense' and 'Income' routes open this screen with their type (ExpenseRoute / IncomeRoute).
 * prefill: { amount, category, date, accountName, payee, note, type }.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import DateTimePicker from '@react-native-community/datetimepicker';
import { useFocusEffect } from '@react-navigation/native';
import { useTokens } from '../components/Theme';
import { fonts, radius, space } from '../components/tokens';
import { AppButton, AppSwitch, Card, Chip, OptionSheet, ScreenHeader, Segmented } from '../components/ui';
import TagEditor, { withPendingTag } from '../components/TagEditor';
import Storage from '../data/Storage';
import { putAccount } from '../data/Collections';
import { add, getAll, update } from '../data/TransactionRepo';
import { addAttachment } from '../utils/Attachments';
import { pickAnyFile, pickFromCamera } from '../utils/AttachmentPickers';
import { parseAmount } from '../utils/Format';
import { recentTags } from '../utils/Tags';
import { dropUnreadable } from '../utils/MissedSms';
import { noteLogged } from '../utils/LogReminders';
import { shortAccountName } from '../utils/TransactionList';
import { combineDateTime, formatDay, formatTime, isFuture } from '../utils/DateTime';
import {
  DEFAULT_EXPENSE_CATS,
  INCOME_CATS,
  NOTE_MAX,
  SPENDABLE,
  buildManualTx,
  checkEntry,
  orderAccounts,
  payeeSuggestions,
  topCategories,
} from '../utils/ManualEntry';

export const LAST_ACCOUNT_KEY = 'last_manual_account';

export default function AddTransactionScreen({ navigation, route, defaultType = 'expense' }) {
  const t = useTokens();
  const params = route?.params || {};
  const [type, setType] = useState(params.type || params.prefill?.type || defaultType);
  const [amount, setAmount] = useState('');
  const [payee, setPayee] = useState('');
  const [payeeFocused, setPayeeFocused] = useState(false);
  const [accountId, setAccountId] = useState(null);
  const [category, setCategory] = useState('');
  const [when, setWhen] = useState(() => new Date());
  const [picker, setPicker] = useState(null); // 'date' | 'time'
  const [tags, setTags] = useState([]);
  const [tagInput, setTagInput] = useState('');
  const [note, setNote] = useState('');
  const [files, setFiles] = useState([]);
  const [notSpending, setNotSpending] = useState(false);
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [data, setData] = useState({ accounts: [], expenseCats: DEFAULT_EXPENSE_CATS, txs: [], rules: [] });
  const payeeRef = useRef(null);
  const noteRef = useRef(null);
  const loaded = useRef(false);

  const list = type === 'income' ? INCOME_CATS : data.expenseCats;
  const top = useMemo(() => topCategories(data.txs, type, list), [data.txs, type, list]);
  const account = data.accounts.find((a) => String(a.id) === String(accountId)) || null;
  const suggestions = useMemo(
    () => (payeeFocused ? payeeSuggestions(data.txs, payee, { type, rules: data.rules }) : []),
    [payeeFocused, data, payee, type]
  );
  const future = isFuture(when);

  const load = useCallback(async () => {
    const all = JSON.parse((await Storage.getItem('user_wealth_accounts')) || '[]');
    let spendable = all.filter((a) => SPENDABLE.includes(a.type));
    if (!spendable.length) {
      spendable = [{ name: 'Cash', type: 'Cash', id: 'default_cash', balance: 0 }];
      if (!all.length) await putAccount(spendable[0]);
    }
    const last = await Storage.getItem(LAST_ACCOUNT_KEY);
    const accounts = orderAccounts(spendable, last);
    const saved = JSON.parse((await Storage.getItem('user_categories')) || 'null');
    const expenseCats = Array.isArray(saved) && saved.length ? saved : DEFAULT_EXPENSE_CATS;
    const rules = JSON.parse((await Storage.getItem('category_rules')) || '[]');
    const txs = await getAll();
    setData({ accounts, expenseCats, txs, rules: Array.isArray(rules) ? rules : [] });
    if (!loaded.current) {
      loaded.current = true;
      setAccountId((prev) => prev ?? accounts[0]?.id ?? null);
      const startType = params.type || params.prefill?.type || defaultType;
      const cats = startType === 'income' ? INCOME_CATS : expenseCats;
      setCategory((prev) => prev || topCategories(txs, startType, cats)[0] || '');
    }
    const p = params.prefill;
    if (p) {
      if (p.amount != null && p.amount !== '') setAmount(String(p.amount));
      if (p.payee) setPayee(p.payee);
      if (p.note) setNote(p.note);
      const cats = (p.type || type) === 'income' ? INCOME_CATS : expenseCats;
      if (p.category && (cats.includes(p.category) || (p.type || type) !== 'income')) setCategory(p.category);
      if (p.date) {
        const d = new Date(p.date);
        if (!Number.isNaN(d.getTime())) setWhen(d);
      }
      if (p.accountName) {
        const name = String(p.accountName).toLowerCase();
        const match = accounts.find((a) => a.name.toLowerCase().includes(name));
        if (match) setAccountId(match.id);
      }
      navigation.setParams?.({ prefill: null });
    }
  }, [params.prefill]); // eslint-disable-line react-hooks/exhaustive-deps
  useFocusEffect(
    useCallback(() => {
      load().catch((e) => Alert.alert('Load error', e.message));
    }, [load])
  );

  const addFile = async (pick) => {
    try {
      const f = await pick();
      if (f) setFiles((prev) => [...prev, f]);
    } catch (e) {
      Alert.alert('File', e.message);
    }
  };
  // B1 "Scan bill" from Home: open the camera once
  useEffect(() => {
    if (params.scanBill) {
      navigation.setParams?.({ scanBill: false });
      addFile(pickFromCamera);
    }
  }, [params.scanBill]); // eslint-disable-line react-hooks/exhaustive-deps

  const switchType = (next) => {
    if (next === type) return;
    setType(next);
    const cats = next === 'income' ? INCOME_CATS : data.expenseCats;
    setCategory(topCategories(data.txs, next, cats)[0] || '');
    setAccountId(data.accounts[0]?.id ?? null);
    setErrors({});
  };

  const pickPayee = (s) => {
    setPayee(s.name);
    setPayeeFocused(false);
    if (s.category) setCategory(s.category);
    if (s.tags?.length) setTags((prev) => [...prev, ...s.tags.filter((g) => !prev.includes(g))]);
    noteRef.current?.focus?.();
  };

  const save = async () => {
    const value = parseAmount(amount);
    const e = checkEntry({ amount: value, category, account, when });
    setErrors(e);
    if (Object.keys(e).length) return;
    setSaving(true);
    try {
      const tx = buildManualTx({
        type,
        amount: value,
        payee,
        category,
        account,
        when,
        tags: withPendingTag(tags, tagInput),
        note,
        notSpending,
      });
      await add(tx);
      if (files.length) {
        try {
          let row = tx;
          for (const f of files) row = await addAttachment(row, f);
          await update(tx.id, { attachments: row.attachments });
        } catch (err) {
          Alert.alert('Saved without the file', err.message);
        }
      }
      await Storage.setItem(LAST_ACCOUNT_KEY, String(account.id));
      noteLogged().catch(() => null); // quiets the next "log your payments" reminder
      // D4 "Add by hand" from an SMS that couldn't be read: it leaves Review → Missed
      if (params.fromUnreadable) await dropUnreadable(params.fromUnreadable).catch(() => null);
      navigation.goBack();
    } catch (err) {
      Alert.alert('Could not save', err.message);
    } finally {
      setSaving(false);
    }
  };

  const income = type === 'income';
  const heading = { color: t.text2, fontFamily: fonts.semibold, fontSize: 15, marginBottom: space.sm };
  const optional = <Text style={{ color: t.muted, fontFamily: fonts.body }}> (optional)</Text>;
  const errorText = (key) =>
    errors[key] ? (
      <Text
        testID={`error-${key}`}
        style={{ color: t.dangerText, fontFamily: fonts.medium, fontSize: 13, marginTop: 2 }}
      >
        {errors[key]}
      </Text>
    ) : null;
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
  const section = { marginTop: space.lg };
  const whenButton = (mode, icon, text) => (
    <Pressable
      testID={`when-${mode}`}
      accessibilityRole="button"
      accessibilityLabel={`${mode === 'date' ? 'Date' : 'Time'}, ${text}`}
      onPress={() => setPicker(mode)}
      style={[
        box,
        { flex: mode === 'date' ? 1.3 : 1, flexDirection: 'row', alignItems: 'center', gap: space.md },
      ]}
    >
      <Ionicons name={icon} size={20} color={t.muted} />
      <Text style={{ color: t.text, fontFamily: fonts.medium, fontSize: 17, flexShrink: 1 }}>{text}</Text>
    </Pressable>
  );

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: t.bg }}>
      <ScreenHeader
        title={income ? 'Add income' : 'Add expense'}
        backIcon="close"
        backLabel="Close"
        onBack={() => navigation.goBack()}
      />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <ScrollView
          contentContainerStyle={{ paddingHorizontal: space.xl, paddingBottom: space.xxl }}
          keyboardShouldPersistTaps="handled"
        >
          <Segmented
            options={[
              { value: 'expense', label: 'Expense' },
              { value: 'income', label: 'Income' },
            ]}
            value={type}
            onChange={switchType}
            style={{ marginBottom: space.lg }}
          />

          <Card>
            <Text style={heading}>Amount</Text>
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              <Text
                style={{ color: t.text2, fontFamily: fonts.display, fontSize: 30, marginRight: space.sm }}
              >
                ₹
              </Text>
              <TextInput
                testID="amount-input"
                accessibilityLabel="Amount"
                value={amount}
                onChangeText={setAmount}
                keyboardType="decimal-pad"
                placeholder="0"
                placeholderTextColor={t.placeholder}
                autoFocus
                returnKeyType="next"
                onSubmitEditing={() => payeeRef.current?.focus?.()}
                style={{
                  flex: 1,
                  color: t.text,
                  fontFamily: fonts.display,
                  fontSize: 40,
                  paddingVertical: 0,
                }}
              />
            </View>
            {errorText('amount')}
          </Card>

          <View style={{ marginTop: space.sm }}>
            <Text style={heading}>
              {income ? 'Received from' : 'Paid to'}
              {optional}
            </Text>
            <View style={box}>
              <TextInput
                ref={payeeRef}
                testID="payee-input"
                accessibilityLabel={income ? 'Received from' : 'Paid to'}
                value={payee}
                onChangeText={setPayee}
                onFocus={() => setPayeeFocused(true)}
                onBlur={() => setTimeout(() => setPayeeFocused(false), 150)}
                placeholder={income ? 'e.g. Employer' : 'e.g. Swiggy'}
                placeholderTextColor={t.placeholder}
                returnKeyType="next"
                onSubmitEditing={() => noteRef.current?.focus?.()}
                style={inputText}
              />
            </View>
            {suggestions.length ? (
              <View
                testID="payee-suggestions"
                style={{
                  backgroundColor: t.card,
                  borderColor: t.border,
                  borderWidth: 1,
                  borderRadius: radius.md,
                  marginTop: space.xs,
                }}
              >
                {suggestions.map((s) => (
                  <Pressable
                    key={s.key}
                    accessibilityRole="button"
                    accessibilityLabel={`Use ${s.name}`}
                    onPress={() => pickPayee(s)}
                    style={{ paddingHorizontal: space.lg, paddingVertical: space.md, minHeight: 44 }}
                  >
                    <Text style={{ color: t.text, fontFamily: fonts.medium, fontSize: 16 }}>{s.name}</Text>
                    {s.category || s.tags ? (
                      <Text style={{ color: t.muted, fontFamily: fonts.body, fontSize: 13 }}>
                        {[s.category, ...(s.tags || []).map((g) => `#${g}`)].filter(Boolean).join(' · ')}
                      </Text>
                    ) : null}
                  </Pressable>
                ))}
              </View>
            ) : null}
          </View>

          <View style={section}>
            <Text style={heading}>{income ? 'Received in' : 'Paid from'}</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled">
              {data.accounts.map((a) => (
                <Chip
                  key={String(a.id)}
                  wrap
                  label={shortAccountName(a.name, a.last4)}
                  selected={String(a.id) === String(accountId)}
                  onPress={() => setAccountId(a.id)}
                />
              ))}
            </ScrollView>
            {errorText('account')}
          </View>

          <View style={section}>
            <Text style={heading}>Category</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
              {(top.includes(category) || !category ? top : [category, ...top.slice(0, -1)]).map((c) => (
                <Chip key={c} wrap label={c} selected={c === category} onPress={() => setCategory(c)} />
              ))}
              <Chip wrap label="All categories" icon="apps-outline" onPress={() => setSheet(true)} />
            </View>
            {errorText('category')}
          </View>

          <View style={section}>
            <Text style={heading}>When</Text>
            <View style={{ flexDirection: 'row', gap: space.md }}>
              {whenButton('date', 'calendar-outline', formatDay(when))}
              {whenButton('time', 'time-outline', formatTime(when))}
            </View>
            {future ? (
              <Text
                testID="error-when"
                style={{ color: t.dangerText, fontFamily: fonts.medium, fontSize: 13, marginTop: 2 }}
              >
                {"Can't be later than now"}
              </Text>
            ) : null}
          </View>

          <View style={section}>
            <Text style={heading}>Tags</Text>
            <TagEditor
              tags={tags}
              onChange={setTags}
              suggestions={recentTags(data.txs, 12)}
              input={tagInput}
              onInputChange={setTagInput}
            />
          </View>

          <View style={section}>
            <Text style={heading}>
              Note
              {optional}
            </Text>
            <View style={[box, { minHeight: 72 }]}>
              <TextInput
                ref={noteRef}
                testID="note-input"
                accessibilityLabel="Note"
                value={note}
                onChangeText={setNote}
                multiline
                maxLength={NOTE_MAX}
                placeholder="e.g. Lunch with the team"
                placeholderTextColor={t.placeholder}
                style={[inputText, { textAlignVertical: 'top' }]}
              />
            </View>
          </View>

          {files.length ? (
            <View style={section}>
              {files.map((f, i) => (
                <View
                  key={`${f.uri}-${i}`}
                  testID="bill-attached"
                  style={{ flexDirection: 'row', alignItems: 'center', minHeight: 44 }}
                >
                  <Ionicons name="attach" size={18} color={t.primary} />
                  <Text
                    numberOfLines={1}
                    style={{
                      flex: 1,
                      color: t.text,
                      fontFamily: fonts.body,
                      fontSize: 15,
                      marginLeft: space.xs,
                    }}
                  >
                    {f.name}
                  </Text>
                  <Text
                    accessibilityRole="button"
                    accessibilityLabel={`Remove ${f.name}`}
                    onPress={() => setFiles((prev) => prev.filter((_, j) => j !== i))}
                    style={{ color: t.danger, fontFamily: fonts.semibold, fontSize: 15, padding: space.sm }}
                  >
                    Remove
                  </Text>
                </View>
              ))}
            </View>
          ) : null}
          <View style={[section, { flexDirection: 'row', gap: space.md }]}>
            <View style={{ flex: 1 }}>
              <AppButton
                title="Photo of bill"
                icon="camera-outline"
                variant="secondary"
                onPress={() => addFile(pickFromCamera)}
              />
            </View>
            <View style={{ flex: 1 }}>
              <AppButton
                title="Attach a file"
                icon="document-outline"
                variant="secondary"
                onPress={() => addFile(pickAnyFile)}
              />
            </View>
          </View>

          <Card style={{ marginTop: space.lg }}>
            <AppSwitch
              label={income ? 'Not income' : 'Not spending'}
              sublabel="Leave it out of budgets and reports, e.g. moving money between your accounts"
              value={notSpending}
              onValueChange={setNotSpending}
            />
          </Card>
        </ScrollView>
        <View
          style={{
            padding: space.lg,
            borderTopWidth: 1,
            borderColor: t.border,
            backgroundColor: t.bg,
            minHeight: 84,
          }}
        >
          <AppButton
            testID="save-tx"
            title={income ? 'Save income' : 'Save expense'}
            size="lg"
            loading={saving}
            disabled={saving || future}
            onPress={save}
          />
        </View>
      </KeyboardAvoidingView>

      {picker ? (
        <DateTimePicker
          testID="add-picker"
          value={when}
          mode={picker}
          is24Hour={false}
          maximumDate={picker === 'date' ? new Date() : undefined}
          onChange={(_, picked) => {
            const mode = picker;
            setPicker(null);
            if (picked)
              setWhen(mode === 'date' ? combineDateTime(picked, when) : combineDateTime(when, picked));
          }}
        />
      ) : null}
      <OptionSheet
        visible={sheet}
        title="Category"
        value={category}
        options={list.map((c) => ({ value: c, label: c }))}
        onSelect={(v) => {
          setCategory(v);
          setSheet(false);
        }}
        onClose={() => setSheet(false)}
      />
    </SafeAreaView>
  );
}

/** The old 'Expense' and 'Income' routes (Home quick actions, Accounts "Add spend", prefill). */
export const ExpenseRoute = (props) => <AddTransactionScreen {...props} defaultType="expense" />;
export const IncomeRoute = (props) => <AddTransactionScreen {...props} defaultType="income" />;
