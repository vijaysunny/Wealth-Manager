/**
 * ManualEntry (Phase 15 A2) - pure helpers for Add expense / Add income.
 */
import { payeeKey, payeeName } from './PayeeMatch';
import { normalizeTag } from './Tags';

export const DEFAULT_EXPENSE_CATS = ['Food', 'Transport', 'Shopping', 'Bills'];
export const INCOME_CATS = ['Salary', 'Business', 'Interest', 'Gift', 'Sold Item', 'Refund', 'Bonus'];
export const SPENDABLE = ['Bank Account', 'Credit Card', 'Cash', 'Wallet'];
export const NOTE_MAX = 300;

const live = (txs) => (txs || []).filter((x) => x && !x.deleted);

/** The first n categories by use for this type; unused ones from `list` fill up in list order. */
export const topCategories = (txs, type, list, n = 5) => {
  const count = new Map();
  for (const tx of live(txs))
    if (tx.type === type && tx.category && list.includes(tx.category))
      count.set(tx.category, (count.get(tx.category) || 0) + 1);
  const used = [...count.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => c);
  return [...used, ...list.filter((c) => !used.includes(c))].slice(0, n);
};

/**
 * Up to n payees the owner already has that match what's typed, most used first:
 * [{ name, key, category?, tags? }]. category/tags come from that payee's rule (Phase 14 A6).
 */
export const payeeSuggestions = (txs, query, { type = 'expense', rules = [], n = 5 } = {}) => {
  const q = String(query || '')
    .trim()
    .toLowerCase();
  if (!q) return [];
  const byKey = new Map();
  for (const tx of live(txs)) {
    if (tx.type !== type) continue;
    const name = payeeName(tx);
    const key = payeeKey(tx);
    if (!name || !key || !name.toLowerCase().includes(q)) continue;
    const hit = byKey.get(key) || { name, key, uses: 0 };
    hit.uses += 1;
    byKey.set(key, hit);
  }
  return [...byKey.values()]
    .filter((p) => p.name.toLowerCase() !== q || byKey.size > 1)
    .sort((a, b) => b.uses - a.uses || a.name.localeCompare(b.name))
    .slice(0, n)
    .map(({ name, key }) => {
      const rule = (rules || []).find((r) => r.kind === 'payee' && r.payeeKey === key);
      return {
        name,
        key,
        ...(rule?.category ? { category: rule.category } : {}),
        ...(rule?.tagsAdd?.length ? { tags: rule.tagsAdd.map(normalizeTag).filter(Boolean) } : {}),
      };
    });
};

/** Accounts with the last used one first. */
export const orderAccounts = (accounts, lastId) => {
  const list = [...(accounts || [])];
  const i = list.findIndex((a) => lastId != null && String(a.id) === String(lastId));
  if (i > 0) list.unshift(...list.splice(i, 1));
  return list;
};

/** Inline errors for the form ({} when it can be saved). */
export const checkEntry = ({ amount, category, account, when, now = new Date() }) => {
  const e = {};
  if (!(amount > 0)) e.amount = 'Enter an amount more than 0';
  if (!category) e.category = 'Pick a category';
  if (!account) e.account = 'Pick an account';
  if (when && when.getTime() > now.getTime() + 60000) e.when = "Can't be later than now";
  return e;
};

/** The row Add expense / Add income saves. */
export const buildManualTx = (
  { type, amount, payee, category, account, when, tags = [], note = '', notSpending = false },
  idSeed = `${Date.now()}_${Math.random()}`
) => {
  const name = String(payee || '').trim();
  const text = String(note || '')
    .trim()
    .slice(0, NOTE_MAX);
  return {
    id: `manual_${idSeed}`,
    type,
    amount,
    ...(name ? { [type === 'income' ? 'counterparty' : 'merchant']: name, nameSource: 'user' } : {}),
    title: name || category,
    category,
    categorySource: 'user',
    account: account.name,
    accountId: account.id,
    fullDate: when.toISOString(),
    date: when.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }),
    tags,
    ...(text ? { note: text } : {}),
    excludeFromReports: !!notSpending,
    source: 'manual',
  };
};
