import { FREE_CREDITS } from '@/lib/env';
import { PLAN_PRICE_LABEL } from '@/lib/env';
import { CREDIT_COST_PAISE, PLANS, formatMoney, type PlanTier } from '@/lib/plans';

/**
 * What an account has left, and what that means.
 *
 * Free used to be a daily bucket that refilled forever, which made the paid
 * plan a convenience rather than a decision: nobody upgrades from "wait until
 * midnight". The free tier is now a one-time grant — {@link FREE_CREDITS}
 * credits, for the life of the account — and when it is gone the only ways on
 * are to subscribe or to bring your own OpenAI key.
 *
 * The arithmetic lives here, away from the database and the React, because it
 * is the part that decides whether somebody is asked for money. Every screen
 * that shows a balance and every route that refuses one reads it from these
 * functions, so the meter in the sidebar cannot say something different from
 * the wall the build hits.
 */

/** A plan tier, plus the founder's own account, which is not a plan. */
export type Tier = 'admin' | PlanTier;

export interface CreditBalance {
  tier: Tier;
  /** Admins, and anyone on their own OpenAI key. Nothing below applies. */
  unlimited: boolean;
  /**
   * The one-time grant and anything added by hand, and what is left of it.
   * It never refills on its own.
   */
  freeRemaining: number;
  freeTotal: number;
  /** Of freeTotal, how much an admin gave. Zero for an ordinary account. */
  granted: number;
  /**
   * This month's allowance and its ceiling. Both zero on the free tier.
   *
   * A month rather than a day: a daily bucket makes a subscription feel like a
   * meter, and "come back tomorrow" is not something somebody who has paid
   * should ever be told.
   */
  periodRemaining: number;
  periodLimit: number;
}

export function totalCredits(balance: CreditBalance): number {
  if (balance.unlimited) return Infinity;
  return Math.max(0, balance.freeRemaining) + Math.max(0, balance.periodRemaining);
}

/** Whether a call costing this much may go ahead. */
export function canAfford(balance: CreditBalance, cost: number): boolean {
  return totalCredits(balance) >= cost;
}

/** What a balance is worth, as the money it stands for. */
export function spendRemaining(balance: CreditBalance): number {
  return Math.max(0, balance.periodRemaining) * CREDIT_COST_PAISE;
}

/** What the plan allows in a month, as money. */
export function spendLimit(balance: CreditBalance): number {
  return balance.periodLimit * CREDIT_COST_PAISE;
}

/**
 * The two ways on from a wall, and which one to put first.
 *
 * A plan's allowance used to be set where nobody would meet it, so reaching
 * one meant something had gone wrong and the only honest answer was "wait for
 * the month". The allowance is a real number now — what the subscription pays
 * for — so meeting it is an ordinary thing that happens to a busy account,
 * and it has two ordinary answers: a bigger plan, or more credits on this one.
 *
 * 'upgrade' when there is a larger plan to move to, 'credits' when there is
 * not. Both screens offer both, because somebody on the top plan who is simply
 * busy this month should not be told to buy something they already have.
 */
export type ExhaustedRoute = 'none' | 'upgrade' | 'credits';

/** The largest paid tier. Nobody on it is shown an upgrade. */
const TOP_TIER: PlanTier = 'premium';

export function exhaustedRoute(balance: CreditBalance, cost: number): ExhaustedRoute {
  if (balance.unlimited || canAfford(balance, cost)) return 'none';
  return balance.tier === TOP_TIER ? 'credits' : 'upgrade';
}

/**
 * Whether the dialog that sells a plan should open.
 *
 * It used to be free accounts only: a paid account that had reached its
 * ceiling was left alone, because the ceiling was unreachable and the dialog
 * would have been selling somebody what they already had. With a real cap the
 * opposite is true — an account that has spent its allowance and is told
 * nothing simply finds that Lumen has stopped working.
 */
export function needsUpgrade(balance: CreditBalance, cost: number): boolean {
  return exhaustedRoute(balance, cost) === 'upgrade';
}

/** Whether what is left comes back on its own. */
export function refills(balance: CreditBalance): boolean {
  return !balance.unlimited && balance.periodLimit > 0;
}

/**
 * What to say when a call is refused. Written for the person reading it: what
 * ran out, whether it comes back, and the two ways on.
 */
export function exhaustedMessage(balance: CreditBalance): string {
  if (refills(balance)) {
    const allowance = formatMoney(spendLimit(balance), 'INR');
    const more =
      balance.tier === TOP_TIER
        ? 'Add credits to this account to carry on now'
        : 'Move up a plan, or add credits to this account, to carry on now';
    // What ran out, what it was, when it comes back, and the two ways past it.
    // Everything already built stays where it is, which is the first thing
    // somebody wants to know and the last thing this used to say.
    return `You have used the ${allowance} of credits in your plan this month. Your sites stay live, published and exportable. ${more} — it refreshes on its own when the month turns over, and your own OpenAI key is never counted.`;
  }
  return `Your ${balance.freeTotal} free credits are used up. Your sites stay live and exportable. Upgrade for ${PLAN_PRICE_LABEL} a month to keep building, or add your own OpenAI key in Settings for no limit at all.`;
}

/**
 * What the meter says.
 *
 * A free account sees its grant counted down, because the number is the whole
 * point of it — ten credits, and how many are left decides what happens next.
 *
 * A paid account used to see nothing, on the argument that printing "4,000
 * remaining" turns a subscription into a meter running down. That was right
 * while the ceiling was unreachable and wrong the moment it became a real
 * allowance: a limit somebody can actually hit, and is not shown, is a tool
 * that stops working one afternoon for no reason they can see. So the figure
 * is there, in rupees rather than credits, because nobody has an instinct for
 * what a credit is worth and everybody has one for ₹100.
 */
export interface MeterReading {
  label: string;
  /** Null when there is no number worth showing. */
  left: number | null;
  outOf: number | null;
  detail: string;
}

/** Below this much of a paid ceiling, the number stops being noise. */
const NEARLY_SPENT = 0.15;

export function meterReading(balance: CreditBalance): MeterReading {
  if (balance.unlimited) {
    return { label: 'Credits', left: null, outOf: null, detail: 'Nothing is metered.' };
  }

  if (balance.periodLimit === 0) {
    return {
      label: 'Free credits',
      left: Math.max(0, balance.freeRemaining),
      outOf: balance.freeTotal,
      detail: 'These do not reset.',
    };
  }

  const left = Math.max(0, balance.periodRemaining);
  const low = left < balance.periodLimit * NEARLY_SPENT;
  return {
    // The plan's own name, so renaming a tier renames the meter with it.
    label: `${PLANS.find((plan) => plan.tier === balance.tier)?.name ?? 'Plan'}`,
    left,
    outOf: balance.periodLimit,
    detail: low
      ? `${formatMoney(spendRemaining(balance), 'INR')} of credits left this month. It refreshes when the month turns over; top up or move up a plan to carry on sooner.`
      : `${formatMoney(spendRemaining(balance), 'INR')} of ${formatMoney(spendLimit(balance), 'INR')} credits left this month.`,
  };
}

/** The code a refused call carries, so the client knows to offer the plan. */
export const CREDITS_EXHAUSTED = 'credits_exhausted';

/**
 * The other reason to show the plan: not out of credits, but on a tier that
 * does not include what was asked for. Same dialog, different sentence.
 */
export const PLAN_REQUIRED = 'plan_required';

export class NoKeyAvailableError extends Error {
  readonly code: string | null;

  constructor(
    public readonly reason: 'not_configured' | 'quota_exhausted',
    balance?: CreditBalance,
  ) {
    super(
      reason === 'quota_exhausted'
        ? (balance
            ? exhaustedMessage(balance)
            : 'You have no credits left. Upgrade, or add your own OpenAI key in Settings.')
        : 'No OpenAI key is configured. Add your own key in Settings → API keys to start generating.',
    );
    this.name = 'NoKeyAvailableError';
    this.code = reason === 'quota_exhausted' ? CREDITS_EXHAUSTED : null;
  }
}
