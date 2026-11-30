import { putAccount } from '../data/Collections';
import { Text, TextInput, useTokens } from '../components/Theme';
import React, { useState, useEffect } from 'react';
import {
  Alert,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { fonts, radius, space } from '../components/tokens';
import { AppButton, Card, Chip, ScreenHeader } from '../components/ui';
import { shortAccountName } from '../utils/TransactionList';
import { fetchMutualFundNAV, fetchStockPrice } from '../utils/InvestmentApi';
import DateTimePicker from '@react-native-community/datetimepicker';
import { parseAmount, parseNonNegative } from '../utils/Format';
import AsyncStorage from '../data/Storage';
import { WALLET_SUBTYPES } from '../utils/TransactionParser';
import { depositValue } from '../utils/DepositValue';
import { scheduleMaturityReminder } from '../utils/MaturityReminder';
import { walletFields, WALLET_PROVIDER_CHOICES as WALLET_PROVIDERS } from '../utils/WalletAccounts';

const DEPOSITS = ['Fixed Deposit', 'Recurring Deposit'];
// B3 (Phase 15): display labels only; the stored type values stay as they were.
const TYPES = [
  ['Mutual Fund', 'Mutual fund'],
  ['Stocks / Equity', 'Stocks / Equity'],
  ['Gold / Silver', 'Gold / Silver'],
  ['Bank Account', 'Bank account'],
  ['Fixed Deposit', 'Fixed deposit'],
  ['Recurring Deposit', 'Recurring deposit'],
  ['Cash', 'Cash'],
  ['Wallet', 'Wallet'],
  ['Provident Fund', 'Provident fund'],
  ['Real Estate', 'Real estate'],
  ['Credit Card', 'Credit card'],
  ['Loan', 'Loan'],
];
export const TYPE_LABEL = Object.fromEntries(TYPES);
const COMPOUNDING = [
  ['quarterly', 'Quarterly'],
  ['monthly', 'Monthly'],
  ['simple', 'Simple'],
];

export default function AddAssetScreen({ navigation, route }) {
  // Common State
  const [nameText, setName] = useState('');
  const [quantity, setQuantity] = useState('');
  // C5.5 "Add" rows on Accounts pass a kind
  const [type, setType] = useState(
    () =>
      ({ mf: 'Mutual Fund', stocks: 'Stocks / Equity', fd: 'Fixed Deposit', other: 'Provident Fund' })[
        route?.params?.kind
      ] || 'Mutual Fund'
  );
  // B3: FD / RD
  const [maturityDate, setMaturityDate] = useState(null);
  const [showMaturityPicker, setShowMaturityPicker] = useState(false);
  const [compounding, setCompounding] = useState('quarterly');
  // B3: platform the SIP is debited to (Groww, Zerodha…)
  const [platform, setPlatform] = useState('');

  // Mutual Fund State
  const [schemeCode, setSchemeCode] = useState('');

  // Stocks/Gold State
  const [stockSymbol, setStockSymbol] = useState('');
  const [currentPrice, setCurrentPrice] = useState('');
  const [fetchingPrice, setFetchingPrice] = useState(false);
  const [goldType, setGoldType] = useState('Digital');
  const [makingCharges, setMakingCharges] = useState('0');

  const [startDate, setStartDate] = useState(new Date());
  const [tenure, setTenure] = useState('');
  const [interestRate, setInterestRate] = useState('');
  const [showPicker, setShowPicker] = useState(false);
  const [walletSubType, setWalletSubType] = useState('UPI Lite');
  const [provider, setProvider] = useState('');
  const [linkedBankId, setLinkedBankId] = useState(null);
  const [bankAccounts, setBankAccounts] = useState([]);
  useEffect(() => {
    AsyncStorage.getItem('user_wealth_accounts')
      .then((json) => setBankAccounts(JSON.parse(json || '[]').filter((a) => a.type === 'Bank Account')))
      .catch(() => setBankAccounts([]));
  }, []);

  // Handle Return from Search Screen
  useEffect(() => {
    if (route.params?.selectedScheme) {
      setSchemeCode(route.params.selectedScheme.code.toString());
      setName(route.params.selectedScheme.name);
      setType('Mutual Fund');
    }
  }, [route.params]);

  // Fetch Live Price (Stocks/Gold)
  const handleFetchPrice = async () => {
    if (!stockSymbol) return;
    setFetchingPrice(true);
    const symbol =
      stockSymbol.toUpperCase().endsWith('.NS') || stockSymbol.toUpperCase().endsWith('.BO')
        ? stockSymbol.toUpperCase()
        : stockSymbol.toUpperCase() + '.NS';
    const data = await fetchStockPrice(symbol);
    if (data) {
      setCurrentPrice(data.price.toString());
      if (!nameText) setName(symbol);
      setStockSymbol(symbol);
    } else {
      Alert.alert('Not Found', "Check symbol. Try 'RELIANCE.NS'");
    }
    setFetchingPrice(false);
  };

  // B3: Loan uses the Phase 13 Liabilities form.
  const pickType = (value) => {
    if (value === 'Loan') navigation.navigate('LoanEdit');
    else setType(value);
  };
  const handleSave = async () => {
    // Wallet: the type is a fine name ("UPI Lite") when none is typed.
    const name = nameText.trim() || (type === 'Wallet' ? walletSubType : '');
    if (!name) {
      Alert.alert('Error', 'Name required');
      return;
    }
    let finalBalance = 0;
    const qty = parseAmount(quantity); // > 0 or null
    let finalUnits = qty || 0;
    const price = parseAmount(currentPrice);
    const making = parseNonNegative(makingCharges) || 0;
    const rate = parseNonNegative(interestRate) || 0;
    const tenureMonths = parseInt(tenure, 10);

    // 1. MUTUAL FUND
    if (type === 'Mutual Fund') {
      if (!schemeCode) {
        Alert.alert('Error', 'Please Search & Select a Fund');
        return;
      }
      if (!finalUnits) {
        Alert.alert('Error', 'Enter a valid number of units');
        return;
      }
      const navData = await fetchMutualFundNAV(schemeCode);
      finalBalance = finalUnits * (navData ? navData.currentNav : 0);
    }
    // 2. STOCKS / GOLD
    else if (type === 'Stocks / Equity' || type === 'Gold / Silver') {
      if (!price || !finalUnits) {
        Alert.alert('Error', 'Enter a valid quantity and price');
        return;
      }
      let baseVal = price * finalUnits;
      if (type === 'Gold / Silver' && goldType === 'Jewellery') {
        finalBalance = baseVal * 0.916 * (1 + making / 100);
      } else {
        finalBalance = baseVal;
      }
    }
    // 4. FD / RD (B3): value grows with interest, see utils/DepositValue
    else if (type === 'Fixed Deposit' || type === 'Recurring Deposit') {
      if (!qty) {
        Alert.alert(
          'Error',
          type === 'Fixed Deposit' ? 'Enter the amount deposited' : 'Enter the monthly instalment'
        );
        return;
      }
      if (!rate) {
        Alert.alert('Error', 'Enter the interest rate');
        return;
      }
      if (type === 'Recurring Deposit' && !(tenureMonths > 0)) {
        Alert.alert('Error', 'Enter the number of months');
        return;
      }
      if (type === 'Fixed Deposit' && maturityDate && maturityDate <= startDate) {
        Alert.alert('Error', 'Maturity must be after the start date');
        return;
      }
      finalBalance =
        depositValue({
          subType: type,
          principal: qty,
          monthly: qty,
          interestRate: rate,
          startDate: startDate.toISOString(),
          tenure: tenureMonths,
          compounding,
          maturityDate: maturityDate ? maturityDate.toISOString() : null,
        }) || 0;
    }
    // 5. OTHERS
    else {
      const bal = parseNonNegative(quantity); // a new account may legitimately start at 0
      if (bal === null) {
        Alert.alert('Error', 'Enter a valid balance');
        return;
      }
      finalBalance = bal;
    }
    const newAsset = {
      id: Date.now(),
      name,
      type: type === 'Stocks / Equity' || type === 'Gold / Silver' ? 'Investment' : type,
      subType: type,
      balance: finalBalance,
      quantity: finalUnits,
      // Mutual Fund Specifics
      schemeCode: type === 'Mutual Fund' ? schemeCode : null,
      // Stock/Gold Specifics
      symbol: type === 'Stocks / Equity' || type === 'Gold / Silver' ? stockSymbol : null,
      goldType: type === 'Gold / Silver' ? goldType : null,
      makingCharges: type === 'Gold / Silver' ? making : 0,
      startDate: DEPOSITS.includes(type) ? startDate.toISOString() : null,
      tenure:
        type === 'Recurring Deposit' && Number.isFinite(tenureMonths) && tenureMonths > 0
          ? tenureMonths
          : null,
      // FD / RD (B3)
      ...(type === 'Fixed Deposit'
        ? { principal: qty, compounding, maturityDate: maturityDate ? maturityDate.toISOString() : null }
        : {}),
      ...(type === 'Recurring Deposit' ? { monthly: qty } : {}),
      ...(platform.trim() ? { platform: platform.trim() } : {}),
      // PF / deposit interest
      interestRate: rate,
      ...(type === 'Wallet' ? walletFields({ name, walletSubType, provider, linkedBankId }) : {}),
    };
    await putAccount(newAsset);
    // B3: maturity reminder 7 days before (permission refused → saved without a reminder)
    if (DEPOSITS.includes(type)) await scheduleMaturityReminder(newAsset).catch(() => {});
    navigation.goBack();
  };
  const t = useTokens();
  const label = TYPE_LABEL[type] || type;
  const heading = { color: t.text2, fontFamily: fonts.semibold, fontSize: 15, marginBottom: space.sm };
  const chips = { flexDirection: 'row', flexWrap: 'wrap', marginBottom: space.lg };
  const hint = { color: t.muted, fontFamily: fonts.body, fontSize: 13, lineHeight: 19, marginTop: space.xs };
  const box = {
    borderWidth: 1,
    borderColor: t.inputBorder,
    borderRadius: radius.md,
    paddingHorizontal: space.lg,
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: t.card,
  };
  const inputText = {
    flex: 1,
    color: t.text,
    fontFamily: fonts.medium,
    fontSize: 17,
    paddingVertical: space.sm,
  };
  const field = (title, value, onChange, props = {}, prefix) => (
    <View style={{ flex: 1, marginTop: space.md }}>
      <Text style={heading}>{title}</Text>
      <View style={box}>
        {prefix ? (
          <Text style={{ color: t.text2, fontFamily: fonts.medium, fontSize: 17, marginRight: space.sm }}>
            {prefix}
          </Text>
        ) : null}
        <TextInput
          accessibilityLabel={title}
          value={value}
          onChangeText={onChange}
          placeholderTextColor={t.placeholder}
          style={inputText}
          {...props}
        />
      </View>
    </View>
  );
  const dateButton = (title, text, onPress) => (
    <View style={{ marginTop: space.md }}>
      <Text style={heading}>{title}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={title} onPress={onPress} style={box}>
        <Text style={{ flex: 1, color: t.text, fontFamily: fonts.medium, fontSize: 17 }}>{text}</Text>
        <Ionicons name="calendar-outline" size={20} color={t.muted} />
      </Pressable>
    </View>
  );
  const choice = (list, value, onPick, keyOf = (x) => x, labelOf = (x) => x) => (
    <View style={chips}>
      {list.map((x) => (
        <Chip
          key={String(keyOf(x))}
          wrap
          label={labelOf(x)}
          selected={value === keyOf(x)}
          onPress={() => onPick(keyOf(x))}
        />
      ))}
    </View>
  );

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: t.bg }}>
      <ScreenHeader title="Add asset" backIcon="close" backLabel="Close" onBack={() => navigation.goBack()} />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView
          contentContainerStyle={{ paddingHorizontal: space.xl, paddingBottom: space.xxl }}
          keyboardShouldPersistTaps="handled"
        >
          <Text style={heading}>What is it?</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
            {TYPES.map(([value, text]) => (
              <Chip
                key={value}
                wrap
                testID={`asset-type-${value}`}
                label={text}
                selected={type === value}
                onPress={() => pickType(value)}
              />
            ))}
          </View>
          <Text style={[hint, { marginBottom: space.lg }]}>
            Loan opens Add loan (Accounts → Liabilities).
          </Text>

          {type === 'Wallet' && (
            <View>
              <Text style={heading}>Wallet type</Text>
              {choice(WALLET_SUBTYPES, walletSubType, setWalletSubType)}
              <Text style={heading}>App</Text>
              {choice(WALLET_PROVIDERS, provider, setProvider)}
              {bankAccounts.length ? (
                <>
                  <Text style={heading}>
                    Topped up from <Text style={{ color: t.muted, fontFamily: fonts.body }}>(optional)</Text>
                  </Text>
                  {choice(
                    bankAccounts,
                    bankAccounts.find((b) => String(b.id) === String(linkedBankId))?.id ?? null,
                    (id) => setLinkedBankId(String(linkedBankId) === String(id) ? null : id),
                    (b) => b.id,
                    (b) => shortAccountName(b.name, b.last4)
                  )}
                </>
              ) : null}
            </View>
          )}

          {type === 'Mutual Fund' && (
            <Card>
              <AppButton
                title="Search mutual fund scheme"
                icon="search"
                variant="secondary"
                onPress={() => navigation.navigate('SearchAsset')}
              />
              {field('Scheme name', nameText, setName, { placeholder: 'Selected fund name' })}
              {field('Units held', quantity, setQuantity, {
                keyboardType: 'numeric',
                placeholder: 'e.g. 450.5',
              })}
            </Card>
          )}

          {type === 'Provident Fund' && (
            <Card>
              {field('Name', nameText, setName, { placeholder: 'e.g. EPF / PPF' })}
              {field(
                'Balance now',
                quantity,
                setQuantity,
                { keyboardType: 'numeric', placeholder: '0' },
                '₹'
              )}
              {field('Interest rate (% a year)', interestRate, setInterestRate, {
                keyboardType: 'numeric',
                placeholder: '8.25',
              })}
            </Card>
          )}

          {(type === 'Stocks / Equity' || type === 'Gold / Silver') && (
            <Card>
              {type === 'Gold / Silver' ? choice(['Digital', 'Jewellery'], goldType, setGoldType) : null}
              <Text style={heading}>{type === 'Gold / Silver' ? 'Live rate symbol' : 'Stock symbol'}</Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
                <View style={[box, { flex: 1 }]}>
                  <TextInput
                    accessibilityLabel="Symbol"
                    style={inputText}
                    value={stockSymbol}
                    onChangeText={setStockSymbol}
                    placeholderTextColor={t.placeholder}
                    placeholder={type === 'Gold / Silver' ? 'e.g. GOLDBEES.NS' : 'e.g. RELIANCE.NS'}
                  />
                </View>
                {fetchingPrice ? (
                  <ActivityIndicator color={t.primary} />
                ) : (
                  <AppButton title="Get price" variant="secondary" onPress={handleFetchPrice} />
                )}
              </View>
              {field('Display name', nameText, setName)}
              <View style={{ flexDirection: 'row', gap: space.md }}>
                {field(type === 'Gold / Silver' ? 'Weight (g)' : 'Quantity', quantity, setQuantity, {
                  keyboardType: 'numeric',
                })}
                {field('Price now', currentPrice, setCurrentPrice, { keyboardType: 'numeric' }, '₹')}
              </View>
              {type === 'Gold / Silver' && goldType === 'Jewellery'
                ? field('Making charges (%)', makingCharges, setMakingCharges, { keyboardType: 'numeric' })
                : null}
            </Card>
          )}

          {/* B3: SIP debits to this platform become transfers into this investment */}
          {['Mutual Fund', 'Stocks / Equity', 'Gold / Silver'].includes(type) && (
            <Card>
              {field('Platform', platform, setPlatform, { placeholder: 'e.g. Groww, Zerodha, Kuvera' })}
              <Text style={hint}>
                SIP debits from your bank to this platform are then counted as a move into this investment,
                not spending.
              </Text>
            </Card>
          )}

          {DEPOSITS.includes(type) && (
            <Card>
              {field('Name', nameText, setName, { placeholder: 'e.g. SBI FD 2027' })}
              {field(
                type === 'Fixed Deposit' ? 'Amount deposited' : 'Monthly instalment',
                quantity,
                setQuantity,
                { keyboardType: 'numeric', placeholder: '0' },
                '₹'
              )}
              {field('Interest rate', interestRate, setInterestRate, {
                keyboardType: 'numeric',
                placeholder: '7.1 (% a year)',
              })}
              {dateButton('Start date', startDate.toDateString(), () => setShowPicker(true))}
              {showPicker && (
                <DateTimePicker
                  value={startDate}
                  mode="date"
                  onChange={(e, d) => {
                    setShowPicker(false);
                    if (d) setStartDate(d);
                  }}
                />
              )}
              {type === 'Fixed Deposit' ? (
                <>
                  {dateButton(
                    'Maturity date',
                    maturityDate ? maturityDate.toDateString() : 'Pick a date (for the reminder)',
                    () => setShowMaturityPicker(true)
                  )}
                  {showMaturityPicker && (
                    <DateTimePicker
                      value={
                        maturityDate ||
                        new Date(startDate.getFullYear() + 1, startDate.getMonth(), startDate.getDate())
                      }
                      mode="date"
                      onChange={(e, d) => {
                        setShowMaturityPicker(false);
                        if (d) setMaturityDate(d);
                      }}
                    />
                  )}
                  <Text style={[heading, { marginTop: space.md }]}>Interest compounds</Text>
                  {choice(
                    COMPOUNDING,
                    compounding,
                    setCompounding,
                    (c) => c[0],
                    (c) => c[1]
                  )}
                </>
              ) : (
                field('Number of months', tenure, setTenure, { keyboardType: 'numeric', placeholder: '12' })
              )}
              <Text style={hint}>
                The value grows with interest every day until maturity. You get a reminder 7 days before it
                matures.
              </Text>
            </Card>
          )}

          {['Bank Account', 'Credit Card', 'Real Estate', 'Cash', 'Wallet'].includes(type) && (
            <Card>
              {field('Name', nameText, setName, {
                placeholder: type === 'Wallet' ? walletSubType : 'e.g. HDFC Savings',
              })}
              {field(
                'Balance now',
                quantity,
                setQuantity,
                { keyboardType: 'numeric', placeholder: '0' },
                '₹'
              )}
            </Card>
          )}
        </ScrollView>
        <View style={{ padding: space.lg, borderTopWidth: 1, borderColor: t.border, backgroundColor: t.bg }}>
          <AppButton
            title={`Add ${label === 'Stocks / Equity' || label === 'Gold / Silver' ? label : label.toLowerCase()}`}
            size="lg"
            onPress={handleSave}
          />
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
