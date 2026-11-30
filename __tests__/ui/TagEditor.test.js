import React, { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react-native';
import TagEditor, { splitTagInput, withPendingTag } from '../../components/TagEditor';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

let latest;
function Host({ initial = [], suggestions = [], controlled = false }) {
  const [tags, setTags] = useState(initial);
  const [input, setInput] = useState('');
  latest = tags;
  return (
    <TagEditor
      tags={tags}
      onChange={setTags}
      suggestions={suggestions}
      {...(controlled ? { input, onInputChange: setInput } : {})}
    />
  );
}
const input = () => screen.getByLabelText('Add a tag');

test.each([' ', ','])('separator %p commits the word', (sep) => {
  render(<Host />);
  fireEvent.changeText(input(), `Office${sep}`);
  expect(latest).toEqual(['office']);
  expect(input().props.value).toBe('');
});

test('Enter commits; blur commits; empty input commits nothing', () => {
  render(<Host controlled />);
  fireEvent.changeText(input(), '#Team');
  fireEvent(input(), 'submitEditing');
  expect(latest).toEqual(['team']);
  fireEvent.changeText(input(), 'lunch');
  fireEvent(input(), 'blur');
  expect(latest).toEqual(['team', 'lunch']);
  fireEvent(input(), 'submitEditing');
  expect(latest).toEqual(['team', 'lunch']);
});

test('pasting "a, b c" adds three; duplicates ignored', () => {
  render(<Host initial={['a']} />);
  fireEvent.changeText(input(), 'a, b c ');
  expect(latest).toEqual(['a', 'b', 'c']);
  fireEvent.changeText(input(), 'b,');
  expect(latest).toEqual(['a', 'b', 'c']);
});

test('system tags hidden but kept; remove button label', () => {
  render(<Host initial={['auto-sms', 'office']} />);
  expect(screen.queryByText('#auto-sms')).toBeNull();
  fireEvent.press(screen.getByRole('button', { name: 'Remove tag office' }));
  expect(latest).toEqual(['auto-sms']);
});

test('Recent suggestions: up to 6, not already chosen; tap adds', () => {
  render(<Host initial={['x']} suggestions={['x', 'a', 'b', 'c', 'd', 'e', 'f', 'g']} />);
  expect(screen.getByText('Recent')).toBeTruthy();
  expect(screen.queryByRole('button', { name: '#x' })).toBeNull();
  expect(screen.queryByRole('button', { name: '#g' })).toBeNull();
  fireEvent.press(screen.getByRole('button', { name: '#a' }));
  expect(latest).toEqual(['x', 'a']);
});

test('pure helpers', () => {
  expect(splitTagInput(['a'], 'b c,d')).toEqual({ tags: ['a', 'b', 'c'], rest: 'd' });
  expect(splitTagInput(undefined, undefined)).toEqual({ tags: [], rest: '' });
  const tags = ['a'];
  expect(withPendingTag(tags, '  ')).toBe(tags);
  expect(withPendingTag(tags, 'a')).toBe(tags);
  expect(withPendingTag(tags, '#New')).toEqual(['a', 'new']);
  expect(withPendingTag(undefined, undefined)).toEqual([]);
});
