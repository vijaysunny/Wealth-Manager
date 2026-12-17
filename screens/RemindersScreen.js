/**
 * Reminders (Settings → Reminders): the owner's list of "log your payments" reminders and the
 * weekly balance check. Banks send no SMS under ₹500, so these are how small payments get in.
 * Each reminder: label, time, days, on/off. "Quiet when logged" skips one when a payment was added
 * in the last 2 hours. Every change is saved and re-planned straight away (utils/LogReminders).
 */
import React, { useCallback, useState } from 'react';
import { Alert, Pressable, ScrollView, Switch, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import DateTimePicker from '@react-native-community/datetimepicker';
import { useTokens } from '../components/Theme';
import { fonts, radius, space } from '../components/tokens';
import { AppButton, AppSwitch, Card, ListRow, ScreenHeader, Section } from '../components/ui';
import {
  ALL_DAYS,
  MAX_REMINDERS,
  daysLabel,
  loadReminders,
  quietEnabled,
  saveReminders,
  setQuiet,
  timeLabel,
} from '../utils/LogReminders';
import { notificationsAllowed } from '../utils/NotificationService';

const DAY_LETTERS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export default function RemindersScreen({ navigation }) {
  const t = useTokens();
  const [list, setList] = useState([]);
  const [quiet, setQuietState] = useState(true);
  const [editing, setEditing] = useState(null); // reminder id
  const [picking, setPicking] = useState(null); // reminder id whose time is being picked
  const [allowed, setAllowed] = useState(true);

  const load = useCallback(async () => {
    setList(await loadReminders());
    setQuietState(await quietEnabled());
    setAllowed((await notificationsAllowed().catch(() => true)) !== false);
  }, []);
  useFocusEffect(
    useCallback(() => {
      load().catch((e) => Alert.alert('Load error', e.message));
    }, [load])
  );

  const commit = async (next) => {
    setList(next);
    try {
      setList(await saveReminders(next));
    } catch (e) {
      Alert.alert('Reminders', `Could not save. ${e.message}`);
    }
  };
  const change = (id, patch) => commit(list.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  const addReminder = () => {
    const r = {
      id: `r_${Date.now()}`,
      kind: 'log',
      label: 'Log your payments',
      hour: 18,
      minute: 0,
      days: [...ALL_DAYS],
      on: true,
    };
    commit([...list, r]);
    setEditing(r.id);
  };

  const remove = (r) =>
    Alert.alert('Delete reminder?', `"${r.label}" at ${timeLabel(r)} stops.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          setEditing(null);
          commit(list.filter((x) => x.id !== r.id));
        },
      },
    ]);

  const toggleDay = (r, d) => {
    const days = r.days.includes(d) ? r.days.filter((x) => x !== d) : [...r.days, d];
    if (!days.length) return; // at least one day; switch it off instead
    change(r.id, { days });
  };

  const pickTime = (r) => (_, date) => {
    setPicking(null);
    if (date) change(r.id, { hour: date.getHours(), minute: date.getMinutes() });
  };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: t.bg }}>
      <ScreenHeader title="Reminders" onBack={() => navigation.goBack()} />
      <ScrollView
        contentContainerStyle={{ paddingHorizontal: space.xl, paddingBottom: space.xxl }}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={{ color: t.text2, fontFamily: fonts.body, fontSize: 15 }}>
          Banks send no SMS for payments under ₹500. A reminder asks you to add cash and small UPI payments.
          Reply to it with &quot;120 tea&quot; to save one without opening the app.
        </Text>
        {!allowed ? (
          <Text
            testID="reminders-blocked"
            style={{ color: t.dangerText, fontFamily: fonts.medium, fontSize: 14, marginTop: space.md }}
          >
            Notifications are off for WealthManager, so reminders can&apos;t show. Turn them on in Android
            settings.
          </Text>
        ) : null}

        <Section title="Your reminders">
          {list.map((r) => {
            const open = editing === r.id;
            return (
              <Card key={r.id} testID={`reminder-${r.id}`} padding={0}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${r.label}, ${timeLabel(r)}, ${daysLabel(r.days)}. ${open ? 'Close' : 'Edit'}`}
                  onPress={() => setEditing(open ? null : r.id)}
                  style={{ flexDirection: 'row', alignItems: 'center', padding: space.lg }}
                >
                  <View
                    style={{
                      width: 36,
                      height: 36,
                      borderRadius: radius.pill,
                      backgroundColor: t.primarySoft,
                      alignItems: 'center',
                      justifyContent: 'center',
                      marginRight: space.md,
                    }}
                  >
                    <Ionicons
                      name={r.kind === 'balance' ? 'scale-outline' : 'alarm-outline'}
                      size={20}
                      color={t.primary}
                    />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text
                      style={{ color: r.on ? t.text : t.muted, fontFamily: fonts.semibold, fontSize: 16 }}
                    >
                      {timeLabel(r)}
                    </Text>
                    <Text style={{ color: t.muted, fontFamily: fonts.body, fontSize: 13, marginTop: 2 }}>
                      {r.label} · {daysLabel(r.days)}
                    </Text>
                  </View>
                  <Switch
                    testID={`reminder-switch-${r.id}`}
                    accessibilityLabel={`${r.label} on`}
                    value={r.on}
                    onValueChange={(on) => change(r.id, { on })}
                    trackColor={{ false: t.switchOff, true: t.primary }}
                    thumbColor="#FFFFFF"
                  />
                </Pressable>
                {open ? (
                  <View
                    style={{
                      borderTopWidth: 1,
                      borderColor: t.divider,
                      padding: space.lg,
                      gap: space.md,
                    }}
                  >
                    <TextInput
                      testID={`reminder-label-${r.id}`}
                      accessibilityLabel="Reminder text"
                      defaultValue={r.label}
                      maxLength={60}
                      onEndEditing={(e) => {
                        const label = e.nativeEvent.text.trim();
                        if (label && label !== r.label) change(r.id, { label });
                      }}
                      style={{
                        borderWidth: 1,
                        borderColor: t.inputBorder,
                        borderRadius: radius.md,
                        paddingHorizontal: space.md,
                        paddingVertical: space.sm,
                        color: t.text,
                        fontFamily: fonts.body,
                        fontSize: 16,
                      }}
                    />
                    <ListRow
                      testID={`reminder-time-${r.id}`}
                      label="Time"
                      value={timeLabel(r)}
                      onPress={() => setPicking(r.id)}
                    />
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                      {DAY_LETTERS.map((letter, d) => {
                        const on = r.days.includes(d);
                        return (
                          <Pressable
                            key={d}
                            testID={`reminder-day-${r.id}-${d}`}
                            accessibilityRole="checkbox"
                            accessibilityState={{ checked: on }}
                            accessibilityLabel={DAY_NAMES[d]}
                            onPress={() => toggleDay(r, d)}
                            style={{
                              width: 38,
                              height: 38,
                              borderRadius: radius.pill,
                              alignItems: 'center',
                              justifyContent: 'center',
                              backgroundColor: on ? t.primary : t.card,
                              borderWidth: 1,
                              borderColor: on ? t.primary : t.inputBorder,
                            }}
                          >
                            <Text
                              style={{
                                color: on ? t.onPrimary : t.text2,
                                fontFamily: fonts.semibold,
                                fontSize: 14,
                              }}
                            >
                              {letter}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                    <View style={{ flexDirection: 'row', gap: space.sm }}>
                      <AppButton
                        title="Delete"
                        size="sm"
                        variant="danger"
                        icon="trash-outline"
                        onPress={() => remove(r)}
                      />
                      <AppButton
                        title="Done"
                        size="sm"
                        variant="secondary"
                        onPress={() => setEditing(null)}
                      />
                    </View>
                    {picking === r.id ? (
                      <DateTimePicker
                        testID={`reminder-time-picker-${r.id}`}
                        value={new Date(2000, 0, 1, r.hour, r.minute)}
                        mode="time"
                        onChange={pickTime(r)}
                      />
                    ) : null}
                  </View>
                ) : null}
              </Card>
            );
          })}
          {list.length < MAX_REMINDERS ? (
            <AppButton title="Add reminder" variant="dashed" icon="add" onPress={addReminder} />
          ) : null}
        </Section>

        <Section title="Options">
          <Card>
            <AppSwitch
              testID="quiet-switch"
              label="Quiet when logged"
              sublabel="Skip a reminder if you added a payment in the last 2 hours"
              value={quiet}
              onValueChange={async (on) => {
                setQuietState(on);
                await setQuiet(on);
              }}
            />
            <View style={{ height: 1, backgroundColor: t.divider }} />
            <ListRow
              label="Balance check now"
              sublabel="Compare tracked balances with your bank app"
              onPress={() => navigation.navigate('BalanceCheck')}
            />
          </Card>
          <Text style={{ color: t.muted, fontFamily: fonts.body, fontSize: 13, paddingHorizontal: space.sm }}>
            Each reminder has Quick add, Snooze 1 h and Done for today. Tap it to open Add transaction.
          </Text>
        </Section>
      </ScrollView>
    </SafeAreaView>
  );
}
