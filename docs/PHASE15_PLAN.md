# WealthManager — Phase 15 Claude Code Plan: better add form, readable labels, Review details, Sync now

Put this file at `docs/PHASE15_PLAN.md`. Requested by the owner on 30 Nov 2026 after testing on the phone. Phase 14's open bugs (list totals, IOUs and refunds on delete, bill reminders, the quiet confirmation) are already fixed in `ade5433` and earlier, so they are not repeated here.

- **Part A:** Add expense / Add income get a **time**, **tags**, payee and note (one shared screen)
- **Part B:** text cut off on the Add asset screen (and 10 other old screens): fix the cause, redo the Add asset layout
- **Part C:** Review → **View details** for each account found in SMS: the transactions, their SMS text, pick which ones to add, name the account
- **Part D:** **Sync now** on Home: re-read recent SMS when automatic capture missed something; the results wait in Review → **Missed**, each with a checkbox
- **Part E:** testing; **Part F:** order of work and definition of done

## Visual reference: `docs/design/`

Where an image and the text differ, follow the text. Payees, dates, amounts and SMS text in the images are examples.

| Image | Screen | Spec |
|---|---|---|
| `29-add-expense.png` | Add expense with payee, date + time, tags, note | A2 |
| `30-add-asset.png` | Add asset with full chip labels | B3 |
| `31-home-sync.png` | Home: sync status row, Sync now, "missed transactions found" card, syncing and error states | D2 |
| `32-review-missed.png` | Review → Missed: pick the transactions to add, SMS text, a likely duplicate, an SMS that couldn't be read | D4 |
| `04-review-accounts.png` (updated) | Review → Accounts: three tabs, **View details** on each card | C1 |
| `33-review-details.png` | Account found in SMS: name it, see each transaction with its SMS, pick which to add | C2 |

## 0. Ground rules

Same as `docs/PHASE12_PLAN.md` §0, `PHASE13_PLAN.md` §0 and `PHASE14_PLAN.md` §0:
- Start green: `npm ci`, `npm run lint`, `npm run format:check`, `npm run test:tz`, `npm run test:coverage`.
- One commit per task ID; test first for pure logic; money uses `round2`.
- **SMS text stays on the phone.** It may be stored in the database (C3) and shown on screen, but never logged (`console.*`), never sent to Gemini unless the owner has AI parsing on (existing behaviour), and never put in notifications or exports.
- Phone checks are **pending** in `docs/device-test-results.md` until the owner confirms them.

---

# PART A — Add expense / income: time, tags, payee, note

### A1. What's there now

- `screens/ExpenseScreen.js` and `screens/IncomeScreen.js` are two near-copies of the old style: amount, account chips, category chips, a **date-only** picker (`mode="date"`, shown as `date.toDateString()`), "Exclude from reports" and (expense only) "Photograph the bill".
- No tags, no time, no payee (the title is just the category name), no note.
- They use the system font through `components/Theme` `Text` (see B1).
- `EditTransactionScreen` already has tags (inline: `normalizeTag`, `recentTags`, `visibleTags`, suggestions) but also only a **date** picker.

### A2. One new screen: `screens/AddTransactionScreen.js` (`29-add-expense.png`)

- Route `AddTransaction` with `params.type` = `'expense' | 'income'`. Keep the route names `Expense` and `Income` as thin wrappers (or navigation aliases) that open it with the type, so Home's quick actions, `WealthScreen` (`navigate('Expense', …)`), `SavingsScreen` and `route.params.prefill` / `route.params.scanBill` keep working. Delete the two old screens once nothing imports them.
- Top: Expense | Income segmented control (switching keeps amount, date/time, tags and note; resets category and account to that type's defaults).
- **Fields, in this order:**
  1. **Amount** (required, `parseAmount`, > 0).
  2. **Paid to** (expense) / **Received from** (income), optional. Stored as `merchant` (expense) or `counterparty` (income); `title` = that name, or the category when empty (today's behaviour). `nameSource: 'user'`.
     - While typing, suggest up to 5 payees the owner already has (`payeeName` over `getAll()`, most used first). Picking one whose payee rule (Phase 14 A6) sets a category **preselects** that category and adds its tags; the owner can still change them.
  3. **Paid from** / **Received in**: horizontally scrolling account chips with full names (`shortAccountName(name, last4)`, no `numberOfLines` cut), the last used account first (`last_manual_account` in Storage).
  4. **Category**: the first 5 categories by use (expense or income list) + **All categories** → the existing category `OptionSheet`. `categorySource: 'user'`.
  5. **When**: two buttons, **date** ("Mon, 30 Nov") and **time** ("12:04 pm"), each opening the native `DateTimePicker` (`mode="date"`, then `mode="time"`, `is24Hour={false}`). Default: now. Combine into one local `Date` (see A3). It can't be later than now: if the picked time today is in the future, show the error under the row "Can't be later than now" and disable Save.
  6. **Tags**: new shared component `components/TagEditor.js` (A4).
  7. **Note**, optional, multiline, max 300 characters → `tx.note`. EditTransaction has no note field today: add a "Note" field there (editable, under Tags) in the same task.
  8. **Photo of bill** / **Attach a file**: `pickFromCamera` and `pickAnyFile` from `utils/AttachmentPickers`; attachments are added after `add()` exactly as `ExpenseScreen` does today. Show the attached file names with a Remove button.
  9. **Not spending** switch (was "Exclude from Reports?") → `excludeFromReports`.
- Sticky **Save expense** / **Save income** button at the bottom (84 px bar, like the other new screens). Validation errors show inline under the field (not `Alert`), and the button stays enabled so the owner can see what's missing.
- The saved row: `{ id: manual_…, type, amount, merchant|counterparty, title, category, categorySource: 'user', nameSource: 'user', account, accountId, fullDate: <ISO of the combined date+time>, date: <'30 Nov 2026'>, tags, note, excludeFromReports, source: 'manual' }`, saved with `add()` (balance delta, as now).
- Keyboard: the amount field is focused on open; "Next" moves amount → payee → note; the screen scrolls the focused field above the keyboard (`KeyboardAvoidingView` + `ScrollView keyboardShouldPersistTaps="handled"`).
- Styling: tokens and `components/ui` only (`Chip`, `Segmented`, `AppButton`, `AppSwitch`, `ScreenHeader`), `fonts.*` everywhere, no hex colours in the file.

### A3. Time everywhere: `utils/DateTime.js` (new, pure)

- `combineDateTime(datePart, timePart)` → a new `Date` with the calendar day of the first and hours/minutes of the second (seconds 0), in **local** time.
- `formatDay(d)` → "Mon, 30 Nov" (adds the year when it isn't this year: "Mon, 30 Nov 2025"); `formatTime(d)` → "12:04 pm" (`en-IN`, lowercase am/pm); `formatDayTime(d)` → "30 Nov, 12:04 pm".
- `isFuture(d, now)` with a one-minute grace.
- **EditTransactionScreen:** add the same time button next to the date (replace the single date field with the date + time pair, keep `maximumDate`). Changing only the time is an edit like any other (no "update similar" sheet: `diffEdit` ignores it already).
- **Show the time:**
  - transaction detail: the date line becomes "30 Nov 2026, 12:04 pm";
  - Transactions list rows (`components/ui/TransactionRow`): when the list is grouped by day (Newest/Oldest), the subtitle ends with the time ("Food · Axis ••0973 · 12:04 pm") instead of repeating the date; flat sorts keep the date and add the time ("30 Nov, 12:04 pm");
  - Review rows (C2, D4).
- Old manual rows only have the time they were saved at; that's fine, nothing is migrated.

### A4. `components/TagEditor.js` (shared)

- Props: `tags`, `onChange`, `suggestions` (from `recentTags(allTxs, 12)`), `testID`.
- Shows the owner's tags (`visibleTags`, system tags hidden) as removable `Chip tone="tag"` ("#office ×", remove label "Remove tag office"), then an inline input "Add a tag". Space, comma or Enter commits (`normalizeTag`); pasting "a, b c" adds three. Duplicates are ignored. A tag still in the input when saving is added (same as EditTransaction's `pendingTag`).
- "Recent" suggestions below (up to 6, not already chosen); tapping one adds it.
- Replace EditTransaction's inline tag code with this component (behaviour unchanged; its existing tests must keep passing).

---

# PART B — Text cut off on Add asset (and other old screens)

### B1. Cause

Owner's screenshot (Add asset, Wallet): every chip shows its full width but the label is cut: "Mutual" (Mutual Fund), "Stocks /" (Stocks / Equity), "Cas" (Cash), "Walle", "Loa", "FASTa", "PhoneP", "BHI", "CRE", "MobiKwi", "Othe".

- `AddAssetScreen` (and 10 other old screens: `AddGoalScreen`, `AnalyticsScreen`, `EditAssetScreen`, `ExpenseScreen`, `ImportScreen`, `IncomeScreen`, `RecurringScreen`, `SavingsScreen`, `SearchAssetScreen`, `ToolsScreen`) render text with **no `fontFamily`**, so Android uses the phone maker's system font. On OnePlus/Oppo/Realme phones that font is measured narrower than it's drawn, so React Native sizes the chip for the full label and then the last word or letters wrap onto a line that isn't shown. The screenshot also shows a large system font size, which makes it worse. The redesigned screens don't have the problem because they always set `fonts.*` (Inter).

### B2. Fix it once, in `components/Theme.js`

- New pure helper in `components/tokens.js`: `withAppFont(style)`:
  - if the flattened style has a `fontFamily`, return it unchanged;
  - otherwise pick the Inter file from `fontWeight` (`'700'|'bold'|'800'|'900'` → `fonts.bold`, `'600'` → `fonts.semibold`, `'500'` → `fonts.medium`, else `fonts.body`) and **remove `fontWeight`** (Android doesn't fake weights on a custom font; it would draw the wrong one);
  - `fontStyle: 'italic'` stays (Inter has no italic file here, so it's drawn slanted; acceptable).
- `themed(Text)` and `themed(TextInput)` apply `withAppFont` after the colour defaults. All 11 old screens get Inter without touching each one.
- If fonts failed to load (`fontError` in `App.js`), skip the helper (pass a flag through the theme context), so text still shows in the system font.
- `maxFontSizeMultiplier={1.4}` on the themed Text by default (only when the caller didn't set one): large system font sizes still grow text, but chips and buttons can't be pushed past their layout. Don't set `allowFontScaling={false}`.

### B3. Add asset layout (`30-add-asset.png`)

- Use `components/ui/Chip` (wrapping rows, `fonts.medium`, 40 px high, the label never truncated: remove `numberOfLines` from Chip when a new `wrap` prop is set, so a very long bank name wraps inside the chip instead of being cut).
- Labels (display only; the stored `type` values stay exactly as today, e.g. `'Mutual Fund'`, so existing assets and `EditAssetScreen` keep working): Mutual fund, Stocks / Equity, Gold / Silver, Bank account, Fixed deposit, Recurring deposit, Cash, Wallet, Provident fund, Real estate, Credit card, Loan.
- **Loan** navigates to `LoanEdit` (the Phase 13 Liabilities form) instead of the old loan form in this screen; remove that old form. Existing loan assets already open in `LoanEdit` from `EditAssetScreen`.
- Wallet: "Wallet type" (`WALLET_SUBTYPES`), "App" (provider list, add **MobiKwik** if missing), "Topped up from (optional)" (bank accounts, full `shortAccountName`).
- Name + "Balance now" fields in a card; sticky "Add <type>" button (e.g. "Add wallet").
- Keep every field of the other asset forms; only the look and the chip component change. Tokens and `fonts.*` only.

### B4. Check the other ten screens

After B2, open each of the 10 screens on the emulator with **Settings → Display → Font size = largest** and look for cut text, overlapping rows and buttons without spacing. Fix what you find in the same task (spacing with `space.*`, `flexWrap`, `minHeight` instead of fixed `height` on rows). Note each screen checked in the commit message.

---

# PART C — Review → View details

### C1. Review tabs and cards (`04-review-accounts.png`, updated)

- Review gets three tabs: **Missed · N** (D4, hidden when 0 and no sync result is open), **Accounts · N** (was "New accounts"), **Check · N**. `route.params.tab` accepts `'missed' | 'new' | 'check'` (`'new'` stays for old links).
- Each account card gets **View details** on the right of its title (a 44 px tall text button) → `ReviewAccountDetail` with `{ signature }` (the `discoverAccounts` group signature).
- When the bank isn't known (`bankName` is `'Unknown Bank'` or empty), the card says **"Unknown bank ••4417"** and a "?" badge, and **Add account** opens the details screen instead of adding straight away (a name is needed first).

### C2. New screen `screens/ReviewAccountDetailScreen.js` (`33-review-details.png`)

- Loads the group again by signature (`discoverAccounts(await getAll())`); if it's gone (resolved elsewhere), go back with a snackbar "Already added".
- **Unknown bank** banner (only for unknown banks): "We couldn't tell which bank this is. Read the message below, then give the account a name."
- **Account form:** Account name (prefilled with the suggestion, e.g. "Axis Bank ••0973"; empty with placeholder for unknown banks; required), Type (Savings / Credit card / Wallet, from `suggested.type`), Last digits (prefilled from `suggested.last4`, digits only, 2–6).
  - Footnote: "Sender XY-BANKSM. Future SMS from this sender for ••4417 go to this account." Sender comes from C3; hide the line when unknown.
- **Transactions:** every capture in the group, newest first, each with a checkbox (all ticked by default), payee, category, `formatDayTime`, amount. Tapping a row expands its **SMS text** (C3) in a grey box headed "SMS FROM <SENDER>"; "Hide SMS" collapses it. The first row starts expanded.
  - Per row: **Open transaction** (`TransactionDetail`) and **Not a transaction** (`rejectCapture`, row disappears, snackbar with Undo for 10 s that restores it).
  - Header shows "N of M selected".
- **Bottom bar:**
  - **Add with N** (primary, disabled when N = 0 or the name is empty): creates the account with the typed name/type/digits and moves **only the ticked** captures to it.
  - **Not my account** (secondary, danger text): confirm "Remove all M transactions from <name>?" → `rejectCapture` for each (one atomic call, see C4). Removed captures are remembered in `rejected_sources`, so syncing doesn't bring them back.
  - Unticked captures stay pending in the group (footnote says so).

### C3. Keep the SMS text with each capture

- `RealSmsReader.scanBankSms` already returns `body` and `sender` per item; `utils/SmsSync.smsToTransaction` and `InstantSmsListener` drop them. Store them on new SMS captures as `sms: { sender, body }` (body trimmed to 600 characters).
- Gmail captures: `sms` stays empty; details show "From Gmail: <subject>" if the subject is already stored, else nothing.
- Older captures without `sms`: the details row shows "SMS text wasn't saved for this one" and a **Find SMS** button → new `RealSmsReader.findSms({ at: tx.fullDate, amount })` reads the inbox from 2 minutes before to 2 minutes after and returns the first message whose parsed amount matches; if found, show it and save it on the row (`update(tx.id, { sms })`).
- Exports (CSV/XLSX), Gemini prompts (except the existing opt-in AI parsing) and notifications must not include `sms`. Backups include it (they're encrypted).
- README `## Privacy`: one line saying bank SMS text is now kept on the phone with each transaction.

### C4. `FeatureService.resolveCaptureGroup(signature, { name, type, last4, txIds })` (new)

- Same as `resolveCaptureAccount(id, { create: true })` but: uses the typed name/type/last4 for the new account, and moves only `txIds` (all must belong to the group, else throw "These transactions changed, reopen the list").
- The A2 follow-up in `resolveCaptureAccount` (other pending captures that now match) still runs, **except** for rows of this group that were left unticked.
- Saves `{ sender, last4 } → accountId` in a new `sender_accounts` list, and `AccountResolver` uses it: a future SMS from that sender whose last digits match goes to that account even though the bank name is unknown. (Keep this mapping in backups.)
- `rejectCaptures(ids)`: `rejectCapture` for many in one `atomic` call.
- Atomic like the existing function; balances move only for the ticked rows.

---

# PART D — Sync now (Home) and Review → Missed

### D1. When it's needed

Automatic capture (`InstantSmsListener`, `syncSms` on app start and in `BackgroundSync`) can miss messages: the phone killed the app, SMS permission was off for a while, the parser couldn't read a format, or a scan failed. **Sync now** re-reads recent SMS on demand. Unlike the automatic sync, it **doesn't add anything by itself**: what it finds waits in Review → Missed until the owner picks.

### D2. Home (`31-home-sync.png`)

- Under the greeting, a **sync row**: a status icon, "SMS checked <relative time>" (from `LAST_SYNC_KEY`, or the time of the last Sync now) with a second line, and a **Sync now** button (outlined, refresh icon, 40 px high, label "Sync now").
- Tap → the button shows a spinner and is disabled; the row says "Checking SMS…". Runs `findMissedSms()` (D3).
- Results:
  - **nothing new** → row: "SMS checked just now · Read <N> bank messages from the last 7 days", plus a snackbar "Up to date";
  - **found** → a blue card under the row: "<N> missed transactions found · Pick the ones to add" (+ " · <U> SMS couldn't be read" when U > 0) → Review → Missed. The card stays while Missed has items;
  - **permission off / blocked** → amber row: "Can't read SMS: permission is off. **Fix it**" → the existing permission steps in Settings;
  - **scan failed** → amber row: "Couldn't read SMS. Try again." (the button stays).
- **Long-press Sync now** (or a "…" next to it) offers how far back: **Last 7 days** (default), **Last 30 days**, **Since <date>** (date picker, max 90 days). Settings → "Scan old SMS now" (`SettingsScreen` `ListRow`) runs the same flow with 30 days and opens Review → Missed, and the old `ScanSmsScreen` is removed (its "save all" becomes "pick and add" in Missed).
- Sync now doesn't move `LAST_SYNC_KEY`; that marker stays owned by the automatic sync.

### D3. `utils/MissedSms.js` (new; pure core + thin storage wrappers)

- `findMissedSms({ days = 7, since, scan = scanBankSms, now })`:
  1. `scan(minDate)`; not ok → `{ status: 'scan_failed' | 'no_permission' }`.
  2. Each parsed item → `smsToTransaction(item)` (with `sms: { sender, body }`, C3). Drop it when `createDedupIndex(await getAll()).check(tx)` says it's already stored, when its source is in `rejected_sources`, or when it's already in the Missed list.
  3. **Likely duplicate inside the batch:** same amount, within 3 minutes, one on a bank account and one on UPI Lite/wallet, or same `refNo` → keep both but mark the later one `{ likelyDuplicateOf: <id>, ticked: false }` with the reason "Same amount a minute after …: probably one payment".
  4. **Couldn't read:** `res.unparsed` items from bank-like senders whose text has a money pattern (`/(?:rs\.?|inr|₹)\s?[\d,]+(?:\.\d{1,2})?/i`) and isn't an OTP or a promotion (`otp|one time password|offer|cashback upto|apply now` → skip). Stored as `{ id, sender, body, date }`. If the owner has AI parsing on, run the existing `aiParseUnparsed` first and move the ones it reads into the found list (tagged `ai`).
  5. Save `{ at, days, read: <messages read>, items: [...], unreadable: [...] }` to Storage `sms_missed` (replacing the previous result, but **keeping** items from the previous result the owner hasn't acted on).
  6. Return `{ status: 'ok', read, found: items.length, unreadable: unreadable.length }`.
- `loadMissed()`, `addMissed(ids)`, `ignoreMissed(ids)`, `dropUnreadable(id)`.
- `addMissed(ids)`: `saveWithDedup(selected, { balanceMode: 'captured' })` (the normal capture path: account resolution, transfers, refunds, rules, review status). Rows that land on an unknown account appear in Review → Accounts as usual. Remove the added ones from `sms_missed`. Returns `{ added, skipped }`.
- `ignoreMissed(ids)`: add their sources (`sms:<smsId>`) to `rejected_sources` and remove them from `sms_missed`.

### D4. Review → Missed (`32-review-missed.png`)

- Intro: "Sync now found these in your SMS (last 7 days, today 12:04 pm). Nothing is added until you pick."
- Header row: a tri-state **Select all** checkbox, "3 of 4 selected", and the selected totals "₹1,912 out · ₹500 in".
- Rows (all ticked by default except likely duplicates): checkbox, payee, `<account> · <formatDayTime>`, signed amount in expense/income colour; "Show SMS" expands the SMS box (sender + body, as C2). A likely duplicate has a soft amber background and its reason line.
- Tapping the row body (not the checkbox) opens a sheet to fix the **category** or **account** before adding (writes into the pending item only).
- **Couldn't read · N** section: each SMS (sender, date/time, text) with **Not a transaction** (drops it) and **Add by hand** → `AddTransaction` prefilled with amount (first money match), date/time from the SMS and type guessed from "debited/spent" vs "credited/received"; the SMS is dropped from the list once saved.
- Bottom bar: **Ignore N** (unticked ones; confirm) and **Add N selected** (primary). After adding: snackbar "Added 3 transactions" with **Undo** (10 s, deletes exactly those rows via the existing `bulkDelete`, which restores balances and puts them back into Missed).
- Empty state: "Nothing missed. Sync now checks the last 7 days of SMS." with a Sync now button.

### D5. Balances for older SMS (important)

A missed SMS is often **older** than the account's balance. Example: the 27 Nov Zepto debit carries "Bal ₹8,410", but on 29 Nov another SMS already set the balance to ₹6,900. Today `BalanceService.applyCapturedToAccounts` would set the balance back to ₹8,410, and the debit's delta would count the payment twice when the later balance already included it.

- In `applyCapturedToAccounts`, for a capture **older than the account's `lastUpdated`** when `lastUpdated` came from an SMS balance (`balanceSource: 'sms'`, set when an `extractedBalance` is applied; add this field):
  - don't overwrite the balance with its `extractedBalance`;
  - don't apply its delta either (the later balance already includes it);
  - mark the row `balanceApplied: false` so `reverseOnAccounts` (delete/undo) doesn't move the balance back.
- Same idea for credit cards: if the card's outstanding came from an available-limit SMS later than the capture (`utils/CardMath.js`), don't add the capture again.
- Newer captures behave exactly as now. Manual (`delta`) rows are unchanged.
- This also fixes the same, rarer case in the automatic sync (an SMS read late).

---

# PART E — Testing

### E1. Unit (pure)

| File | Cases |
|---|---|
| `DateTime.test.js` | `combineDateTime` keeps the day of the first and the time of the second, across midnight and month ends; DST-free in IST and UTC; `formatDay` adds the year only for another year; `formatTime` "12:04 pm", "12:00 am"; `isFuture` with one-minute grace |
| `tokens.withAppFont.test.js` | no fontFamily + each weight → the right Inter file and no `fontWeight`; an existing fontFamily is untouched; arrays of styles are flattened; `null` style |
| `TagEditor.test.js` (RNTL) | space/comma/Enter commit; paste of "a, b c" → three; duplicates ignored; system tags hidden; remove button label; suggestion tap |
| `MissedSms.test.js` | stored rows (by smsId, refNo, bodyHash) are skipped; `rejected_sources` skipped; items already in the list not duplicated; untouched old items kept on the next sync; likely-duplicate marking (bank + UPI Lite within 3 min, same refNo) and its unticked default; unreadable filter keeps a money SMS and drops OTP/promo; scan failure and no permission statuses; `addMissed` uses the capture path and removes added items; `ignoreMissed` writes `rejected_sources` |
| `BalanceService.test.js` (extend) | an older capture after a newer SMS balance: balance unchanged, no delta, `balanceApplied: false`; deleting it doesn't move the balance; a newer capture still overwrites; the card equivalent; manual rows unchanged |
| `AccountDiscovery.test.js` (extend) | unknown bank group label "Unknown bank ••4417"; group lookup by signature |
| `FeatureService.resolveCaptureGroup.test.js` | only ticked rows move; the typed name/type/last4 are used; unticked rows stay pending; ids from another group throw; `sender_accounts` saved and used by `AccountResolver` for the next SMS; `rejectCaptures` atomic |
| `SmsSync.test.js` (extend) | `sms: { sender, body }` stored and trimmed to 600; never in `console.*` (spy) |
| `HistoryExport.test.js` (new) | `exportHistory` CSV/XLSX rows contain no `sms` text |

### E2. Screen tests (RNTL)

- **AddTransaction:** expense and income save the right row (payee field, category/name sources, tags, note, `fullDate` with the picked time); switching type keeps amount/date/tags; a future time disables Save with the message; picking a known payee preselects its rule's category and tags; prefill and `scanBill` params still work; the `Expense` and `Income` routes open it.
- **EditTransaction:** time picker changes only the time; the shared TagEditor behaves as before (existing tests pass).
- **AddAsset:** every type label renders in full (query by text); Loan navigates to `LoanEdit`; saved `type` values unchanged.
- **Review:** three tabs and counts; View details opens the right group; unknown-bank Add opens details.
- **ReviewAccountDetail:** name required; untick one → "Add with N−1" and only those move; Not a transaction + Undo; Not my account confirm; SMS box expands; Find SMS fills an old row.
- **Home:** Sync now spinner/disabled; each result state (up to date, found card, no permission, failed); the found card opens Missed.
- **Missed:** select all tri-state; totals follow ticks; duplicate unticked; Add N → snackbar Undo restores; Ignore N; Add by hand prefill.
- **Accessibility:** checkboxes have `accessibilityRole="checkbox"` and checked state (mixed for select all); the Sync now button announces "Checking SMS" while busy; every icon button has a label.

### E3. Phone checklist (add to `docs/device-test-results.md`, all pending)

1. Add an expense with payee, time 9:30 am yesterday, tags #office and #team-lunch, a note and a bill photo: the list shows "9:30 am" under yesterday; searching `#office` finds it; detail shows the note.
2. Add asset → Wallet on the OnePlus with the largest font size: every chip label is complete.
3. Open the other 10 old screens with the largest font size: no cut or overlapping text.
4. Review → an account → View details: the SMS text shows; untick one, Add with the rest; the unticked one stays.
5. An unknown-bank account: name it, Add; the next SMS from that sender goes to it.
6. Turn SMS capture off for an hour (or force-stop the app), receive a bank SMS, open the app and tap Sync now: it's in Missed with its SMS; Add it; the account balance is right (not set back to the SMS's older balance).
7. Sync now again: nothing new; ignored items don't come back.

---

# PART F — Order and done

| # | Tasks |
|---|---|
| 1 | B2 `withAppFont` in Theme (test first), then B4 check of the 10 screens |
| 2 | B3 Add asset layout |
| 3 | A3 `DateTime` (test first) + time in EditTransaction and list rows |
| 4 | A4 `TagEditor`, used by EditTransaction |
| 5 | A2 `AddTransactionScreen`, routes, remove the old Expense/Income screens |
| 6 | C3 keep SMS text with captures (+ Find SMS) |
| 7 | D5 older-SMS balances (test first; needed before anything adds old SMS) |
| 8 | C4 `resolveCaptureGroup`, `sender_accounts`, `rejectCaptures`; C1 tabs + View details; C2 details screen |
| 9 | D3 `MissedSms` (test first); D2 Home sync row; D4 Missed tab; remove `ScanSmsScreen` |
| 10 | E gaps, README ("Adding transactions", "Sync now and Review"), privacy line, phone checklist |

**Done when:**
- [ ] lint, format:check, test:tz and test:coverage are green; `DateTime`, `MissedSms`, `withAppFont`, `resolveCaptureGroup` and the D5 balance branch are each ≥ 90% lines and branches.
- [ ] Add expense and Add income store a time, tags, payee and note; the time shows in detail, lists and Review.
- [ ] No themed `Text` renders without an app font (a test renders AddAsset and checks every Text has a `fontFamily`).
- [ ] Review → View details shows each transaction with its SMS text, and only the ticked ones are added.
- [ ] Sync now never adds a transaction without the owner ticking it; ignored SMS never come back.
- [ ] An SMS older than the account's latest SMS balance changes neither the balance nor the totals twice (test).
- [ ] SMS text is never logged, exported or sent anywhere new.
