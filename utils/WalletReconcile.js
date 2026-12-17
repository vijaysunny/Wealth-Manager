/**
 * WalletReconcile.js (plan A4.1) - pure. Most UPI Lite payments send no bank SMS, so the
 * owner periodically types the balance the UPI app shows; the gap becomes one entry.
 * The weekly balance check (screens/BalanceCheckScreen) does the same for bank and cash accounts:
 * payments under ₹500 send no SMS, so the bank balance shows what was missed.
 */
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

/**
 * { diff, action } for a wallet: diff = tracked − entered.
 *   diff > 0 → 'expense' "Unrecorded wallet spends" for diff
 *   diff < 0 → 'income' "Wallet correction" (or 'topup' transfer from the linked bank)
 *   diff = 0 → 'none'
 */
/** Accounts the balance check can reconcile: money you spend from, not cards or loans. */
export const CHECKABLE_TYPES = ['Bank Account', 'Wallet', 'Cash'];
export const isCheckable = (account) => !!account && CHECKABLE_TYPES.includes(account.type);

export const computeReconcile = (account, entered) => {
  const value = Number(entered);
  if (!isCheckable(account)) throw new Error('Choose a bank, wallet or cash account');
  if (!Number.isFinite(value) || value < 0) throw new Error('Enter the balance shown in the app (0 or more)');
  const diff = round2(Number(account.balance || 0) - value);
  return { diff, action: diff > 0 ? 'expense' : diff < 0 ? 'income' : 'none' };
};

/** The transaction that closes the gap. mode: 'income' (default) or 'topup' for diff < 0. */
export const reconcileTransaction = (
  account,
  entered,
  { id, mode = 'income', category, now = new Date() } = {}
) => {
  const { diff, action } = computeReconcile(account, entered);
  if (action === 'none') return null;
  const base = {
    id,
    amount: Math.abs(diff),
    fullDate: now.toISOString(),
    accountId: account.id,
    account: account.name,
    source: 'wallet_reconcile',
    reconciled: true,
    tags: ['Reconciled'],
  };
  if (action === 'expense')
    return {
      ...base,
      type: 'expense',
      title: account.type === 'Wallet' ? 'Unrecorded wallet spends' : 'Unrecorded spends',
      category: category || 'General',
    };
  if (mode === 'topup') {
    if (!account.linkedBankId) throw new Error('Link a bank to this wallet to record a top-up');
    return {
      ...base,
      type: 'transfer',
      transferKind: 'wallet_topup',
      title: 'Wallet top-up (not captured)',
      category: 'Wallet Top-up',
      accountId: account.linkedBankId,
      account: undefined,
      toAccountId: account.id,
      toAccount: account.name,
    };
  }
  const correction = account.type === 'Wallet' ? 'Wallet correction' : 'Balance correction';
  return { ...base, type: 'income', title: correction, category: category || correction };
};

/** A7.9: a wallet below zero means spends/top-ups were missed - prompt a reconcile. Never throws. */
export const needsReconcile = (account) =>
  !!account && account.type === 'Wallet' && Number(account.balance) < 0;
