import {
  topCategories,
  payeeSuggestions,
  orderAccounts,
  checkEntry,
  buildManualTx,
  NOTE_MAX,
} from '../utils/ManualEntry';

const tx = (over) => ({ type: 'expense', amount: 10, fullDate: '2026-11-01T10:00:00Z', ...over });

test('topCategories: most used first, then the list order; other types and unknown ignored', () => {
  const txs = [
    tx({ category: 'Bills' }),
    tx({ category: 'Bills' }),
    tx({ category: 'Food' }),
    tx({ category: 'Weird' }),
    tx({ type: 'income', category: 'Shopping' }),
    tx({ category: 'Transport', deleted: true }),
    null,
  ];
  const list = ['Food', 'Transport', 'Shopping', 'Bills', 'Health', 'Rent'];
  expect(topCategories(txs, 'expense', list)).toEqual(['Bills', 'Food', 'Transport', 'Shopping', 'Health']);
  expect(topCategories(undefined, 'income', ['Salary'])).toEqual(['Salary']);
});

describe('payeeSuggestions', () => {
  const txs = [
    tx({ merchant: 'Swiggy', category: 'Food' }),
    tx({ merchant: 'Swiggy', category: 'Food' }),
    tx({ merchant: 'Swiggy Instamart', category: 'Groceries' }),
    tx({ merchant: 'Zomato' }),
    tx({ type: 'income', counterparty: 'Acme Payroll', category: 'Salary' }),
    tx({ category: 'Food', title: 'Food' }),
  ];
  const rules = [{ kind: 'payee', payeeKey: 'swiggy', category: 'Eating out', tagsAdd: ['#Office'] }];
  test('matches the typed text, most used first, with the rule category and tags', () => {
    expect(payeeSuggestions(txs, 'swi', { rules })).toEqual([
      { name: 'Swiggy', key: 'swiggy', category: 'Eating out', tags: ['office'] },
      { name: 'Swiggy Instamart', key: 'swiggy instamart' },
    ]);
  });
  test('by type; empty query → nothing; capped at n', () => {
    expect(payeeSuggestions(txs, 'acme', { type: 'income' })).toEqual([
      { name: 'Acme Payroll', key: 'acme payroll' },
    ]);
    expect(payeeSuggestions(txs, ' ')).toEqual([]);
    expect(payeeSuggestions(txs, 'a', { n: 1 })).toHaveLength(1);
    expect(payeeSuggestions(undefined, 'a')).toEqual([]);
  });
  test('an exact single match is not suggested again', () => {
    expect(payeeSuggestions(txs, 'zomato')).toEqual([]);
  });
});

test('orderAccounts puts the last used first', () => {
  const a = [{ id: 1 }, { id: 2 }, { id: 3 }];
  expect(orderAccounts(a, '3').map((x) => x.id)).toEqual([3, 1, 2]);
  expect(orderAccounts(a, null).map((x) => x.id)).toEqual([1, 2, 3]);
  expect(orderAccounts(undefined, 1)).toEqual([]);
});

test('checkEntry', () => {
  const now = new Date(2026, 10, 30, 12, 0);
  expect(
    checkEntry({ amount: null, category: '', account: null, when: new Date(2026, 10, 30, 13), now })
  ).toEqual({
    amount: 'Enter an amount more than 0',
    category: 'Pick a category',
    account: 'Pick an account',
    when: "Can't be later than now",
  });
  expect(checkEntry({ amount: 5, category: 'Food', account: {}, when: now, now })).toEqual({});
  expect(checkEntry({ amount: 5, category: 'Food', account: {} })).toEqual({});
});

describe('buildManualTx', () => {
  const when = new Date(2026, 10, 30, 9, 30);
  const account = { id: 'axis', name: 'Axis Bank' };
  test('expense with payee, tags and note', () => {
    expect(
      buildManualTx(
        {
          type: 'expense',
          amount: 349,
          payee: ' Swiggy ',
          category: 'Food',
          account,
          when,
          tags: ['office'],
          note: ' hi ',
        },
        'x'
      )
    ).toEqual({
      id: 'manual_x',
      type: 'expense',
      amount: 349,
      merchant: 'Swiggy',
      nameSource: 'user',
      title: 'Swiggy',
      category: 'Food',
      categorySource: 'user',
      account: 'Axis Bank',
      accountId: 'axis',
      fullDate: when.toISOString(),
      date: '30 Nov 2026',
      tags: ['office'],
      note: 'hi',
      excludeFromReports: false,
      source: 'manual',
    });
  });
  test('income uses counterparty; no payee → title is the category; long note trimmed', () => {
    const inc = buildManualTx({
      type: 'income',
      amount: 1,
      payee: 'Acme',
      category: 'Salary',
      account,
      when,
    });
    expect(inc.counterparty).toBe('Acme');
    expect(inc.merchant).toBeUndefined();
    expect(inc.id).toMatch(/^manual_/);
    const bare = buildManualTx(
      {
        type: 'expense',
        amount: 1,
        payee: '',
        category: 'Food',
        account,
        when,
        note: 'n'.repeat(400),
        notSpending: true,
      },
      'y'
    );
    expect(bare.title).toBe('Food');
    expect(bare.nameSource).toBeUndefined();
    expect(bare.note).toHaveLength(NOTE_MAX);
    expect(bare.excludeFromReports).toBe(true);
  });
});
