/**
 * QuickAdd: save a payment typed into a reminder notification ("120 tea") without opening the app.
 * The category comes from the payee's history (else a keyword guess), the account from a named
 * last word ("cash", "axis"), else the last account used in Add transaction.
 */
import Storage from '../data/Storage';
import { add, getAll } from '../data/TransactionRepo';
import { buildManualTx } from './ManualEntry';
import { categoryFromHistory } from './EmailMatch';
import { guessCategory } from './TransactionParser';
import { parseQuickAdd, quickAddAccount, LAST_LOGGED_KEY } from './LogReminders';

export const QUICK_ADD_TAG = 'Quick add';
const LAST_ACCOUNT_KEY = 'last_manual_account'; // same as AddTransactionScreen

/**
 * Returns { status: 'saved', tx } | { status: 'unreadable', text } | { status: 'no_account' }.
 * deps: { add, rows, accounts, now } for tests.
 */
export const quickAdd = async (text, deps = {}) => {
  const now = deps.now || new Date();
  const accounts = deps.accounts || JSON.parse((await Storage.getItem('user_wealth_accounts')) || '[]');
  const parsed = parseQuickAdd(
    text,
    accounts.map((a) => a.name)
  );
  if (!parsed) return { status: 'unreadable', text: String(text || '') };
  const account = quickAddAccount(accounts, {
    hint: parsed.accountHint,
    lastId: await Storage.getItem(LAST_ACCOUNT_KEY),
  });
  if (!account) return { status: 'no_account', text: String(text || '') };
  const rows = deps.rows || (await getAll());
  const fromHistory = parsed.payee ? categoryFromHistory(parsed.payee, rows) : null;
  const guessed = parsed.payee ? guessCategory(parsed.payee) : 'General';
  const tx = buildManualTx({
    type: 'expense',
    amount: parsed.amount,
    payee: parsed.payee,
    category: fromHistory || guessed || 'General',
    account,
    when: now,
    tags: [QUICK_ADD_TAG],
  });
  await (deps.add || add)(tx);
  await Storage.setItem(LAST_LOGGED_KEY, now.toISOString());
  return { status: 'saved', tx };
};
