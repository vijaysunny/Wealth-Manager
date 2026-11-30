/**
 * Phase 15 C3: the bank SMS kept with each capture, { sender, body } (body trimmed to 600
 * characters). It stays on the phone: shown in Review and backed up (encrypted), but never logged,
 * exported, put in notifications or sent to AI (except the owner's opt-in AI parsing).
 */
export const SMS_MAX = 600;

/** { sender, body } for a capture, or null when there is no text. */
export const smsOf = (sender, body) => {
  const text = String(body ?? '').trim();
  if (!text) return null;
  return { sender: String(sender ?? '').trim(), body: text.slice(0, SMS_MAX) };
};
