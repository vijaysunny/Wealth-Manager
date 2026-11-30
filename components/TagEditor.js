/**
 * TagEditor (Phase 15 A4): the owner's tags as removable chips, an "Add a tag" input and recent
 * suggestions. Space, comma or Enter commits; pasting "a, b c" adds three. System tags are kept in
 * `tags` but never shown. Shared by Add transaction and Edit transaction.
 *
 * The input text can be controlled (input / onInputChange) so the parent can add a tag still in
 * the box when it saves (withPendingTag).
 */
import React, { useState } from 'react';
import { Text, TextInput, View } from 'react-native';
import { useTokens } from './Theme';
import { fonts, radius, space } from './tokens';
import Chip from './ui/Chip';
import { normalizeTag, visibleTags } from '../utils/Tags';

const SEPARATOR = /[\s,]+/;

/** Commits every finished word of text; returns the new tags and what's left to type. Pure. */
export const splitTagInput = (tags = [], text = '') => {
  const parts = String(text).split(SEPARATOR);
  const rest = parts.pop();
  const next = [...tags];
  for (const p of parts) {
    const g = normalizeTag(p);
    if (g && !next.includes(g)) next.push(g);
  }
  return { tags: next, rest };
};

/** Tags with the text still in the input added (used on save). Pure. */
export const withPendingTag = (tags = [], input = '') => {
  const g = normalizeTag(input);
  return g && !tags.includes(g) ? [...tags, g] : tags;
};

export default function TagEditor({
  tags = [],
  onChange,
  suggestions = [],
  input: inputProp,
  onInputChange,
  testID = 'tag-input',
  max = 6,
}) {
  const t = useTokens();
  const [own, setOwn] = useState('');
  const input = inputProp ?? own;
  const setInput = onInputChange || setOwn;
  const shown = visibleTags(tags);
  const recent = suggestions.filter((g) => !tags.includes(g)).slice(0, max);

  const change = (text) => {
    if (!SEPARATOR.test(text)) return setInput(text);
    const out = splitTagInput(tags, text);
    if (out.tags.length !== tags.length) onChange(out.tags);
    setInput(out.rest);
  };
  const commit = () => {
    const next = withPendingTag(tags, input);
    if (next !== tags) onChange(next);
    setInput('');
  };

  return (
    <View>
      {shown.length ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
          {shown.map((g) => (
            <Chip
              key={g}
              tone="tag"
              label={`#${g}`}
              removeLabel={`Remove tag ${g}`}
              onRemove={() => onChange(tags.filter((x) => x !== g))}
            />
          ))}
        </View>
      ) : null}
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          borderWidth: 1,
          borderColor: t.inputBorder,
          borderRadius: radius.md,
          paddingHorizontal: space.md,
          minHeight: 48,
          marginTop: space.xs,
          backgroundColor: t.card,
        }}
      >
        <Text style={{ color: t.muted, fontFamily: fonts.semibold, fontSize: 16, marginRight: space.xs }}>
          #
        </Text>
        <TextInput
          testID={testID}
          accessibilityLabel="Add a tag"
          value={input}
          onChangeText={change}
          onSubmitEditing={commit}
          onBlur={commit}
          blurOnSubmit={false}
          returnKeyType="done"
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="Add a tag"
          placeholderTextColor={t.placeholder}
          style={{ flex: 1, color: t.text, fontFamily: fonts.body, fontSize: 16, paddingVertical: space.sm }}
        />
      </View>
      {recent.length ? (
        <>
          <Text
            style={{
              color: t.muted,
              fontFamily: fonts.semibold,
              fontSize: 13,
              marginTop: space.md,
              marginBottom: space.sm,
            }}
          >
            Recent
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
            {recent.map((g) => (
              <Chip key={g} label={`#${g}`} onPress={() => onChange([...tags, g])} />
            ))}
          </View>
        </>
      ) : null}
    </View>
  );
}
