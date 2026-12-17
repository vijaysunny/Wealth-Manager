/**
 * Phase 15 C2/D4 shared bits: the grey SMS box ("SMS FROM XY-BANKSM" + text, or why there is
 * none, with Find SMS) and a square checkbox (accessibilityRole checkbox, mixed for Select all).
 */
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTokens } from './Theme';
import { fonts, radius, space } from './tokens';
import AppButton from './ui/AppButton';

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
          {`${tx.sms.kind === 'email' ? 'EMAIL' : 'SMS'} FROM ${String(tx.sms.sender || 'BANK').toUpperCase()}`}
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
