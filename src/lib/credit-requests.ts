/**
 * Asking for more credits, and what a sensible amount to ask for is.
 *
 * The arithmetic is here rather than in the route because it decides what
 * somebody is offered: a top-up is priced in money, like the allowance it
 * extends, and a figure pulled out of the air on a form would be the one
 * number in the product nobody could explain.
 */

import { CREDIT_COST_PAISE, creditsForSpend } from '@/lib/plans';

/** The sizes offered, in paise. The plan's own cap, and multiples of it. */
export const TOP_UP_PAISE = [10_000, 25_000, 50_000] as const;

/** Nobody may ask for more than this in one go. */
export const MAX_TOP_UP_PAISE = 100_000;

export interface TopUpOption {
  paise: number;
  credits: number;
}

export function topUpOptions(): TopUpOption[] {
  return TOP_UP_PAISE.map((paise) => ({ paise, credits: creditsForSpend(paise) }));
}

/**
 * Whether an asked-for amount is one we will record.
 *
 * Bounded at both ends: a request for nothing is a mis-click, and one for a
 * lakh of credits is somebody testing the form rather than asking for a
 * top-up. Both get the same answer — the reason, so it can be shown.
 */
export function rejectReason(paise: number): string | null {
  if (!Number.isInteger(paise) || paise <= 0) return 'Choose how much to add.';
  if (paise % CREDIT_COST_PAISE !== 0) return 'That is not a whole number of credits.';
  if (paise > MAX_TOP_UP_PAISE) {
    return `The most that can be added at once is ₹${MAX_TOP_UP_PAISE / 100}. Ask again once these are used, or move up a plan.`;
  }
  return null;
}

/** How long before an account may ask again, once a request is pending. */
export const COOLDOWN_HOURS = 24;

/**
 * Whether a new request should be recorded, given the last one.
 *
 * One pending request at a time. Pressing the button twice is the normal
 * response to a form that says nothing happened, and a queue of eleven
 * identical requests is how the founder stops reading them.
 */
export function canAskAgain(
  last: { status: string; created_at: string } | null,
  now = new Date(),
): { ok: true } | { ok: false; reason: string } {
  if (!last) return { ok: true };
  if (last.status === 'pending') {
    return { ok: false, reason: 'Your last request is still being looked at. We will add them shortly.' };
  }
  const hours = (now.getTime() - new Date(last.created_at).getTime()) / 3_600_000;
  if (last.status === 'declined' && hours < COOLDOWN_HOURS) {
    return { ok: false, reason: 'Your last request was not granted. Try again tomorrow, or move up a plan.' };
  }
  return { ok: true };
}
