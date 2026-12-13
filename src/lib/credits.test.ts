import { describe, expect, it } from 'vitest';
import { FREE_CREDITS, CREDIT_COST } from '@/lib/env';
import { planFor } from '@/lib/plans';

const PRO_MONTHLY = planFor('pro', 'monthly')!.monthlyCredits;
import {
  NoKeyAvailableError,
  canAfford,
  exhaustedMessage,
  exhaustedRoute,
  meterReading,
  needsUpgrade,
  refills,
  totalCredits,
  type CreditBalance,
} from './credits';

const free = (freeRemaining: number, granted = 0): CreditBalance => ({
  tier: 'free',
  unlimited: false,
  freeRemaining,
  freeTotal: FREE_CREDITS + granted,
  granted,
  periodRemaining: 0,
  periodLimit: 0,
});

const pro = (periodRemaining: number): CreditBalance => ({
  tier: 'pro',
  unlimited: false,
  freeRemaining: 0,
  freeTotal: FREE_CREDITS,
  granted: 0,
  periodRemaining,
  periodLimit: PRO_MONTHLY,
});

const PREMIUM_MONTHLY = planFor('premium', 'monthly')!.monthlyCredits;

const premium = (periodRemaining: number): CreditBalance => ({
  tier: 'premium',
  unlimited: false,
  freeRemaining: 0,
  freeTotal: FREE_CREDITS,
  granted: 0,
  periodRemaining,
  periodLimit: PREMIUM_MONTHLY,
});

const admin: CreditBalance = {
  tier: 'admin',
  unlimited: true,
  freeRemaining: FREE_CREDITS,
  freeTotal: FREE_CREDITS,
  granted: 0,
  periodRemaining: 0,
  periodLimit: 0,
};

describe('the free tier', () => {
  it('is a grant, not a daily allowance', () => {
    expect(refills(free(FREE_CREDITS))).toBe(false);
    expect(refills(free(0))).toBe(false);
    expect(refills(pro(0))).toBe(true);
  });

  it('is exactly enough for whole sites, and says so honestly', () => {
    // The number on the welcome screen is derived from these two, so if one of
    // them moves the copy moves with it rather than going quietly wrong.
    expect(FREE_CREDITS % CREDIT_COST.generation).toBe(0);
    expect(FREE_CREDITS / CREDIT_COST.generation).toBeGreaterThanOrEqual(1);
  });

  it('refuses the call that would overdraw, not the one after it', () => {
    const almost = free(CREDIT_COST.generation - 1);
    expect(canAfford(almost, CREDIT_COST.generation)).toBe(false);
    expect(canAfford(almost, CREDIT_COST.chat_edit)).toBe(true);
    expect(canAfford(free(CREDIT_COST.generation), CREDIT_COST.generation)).toBe(true);
  });

  it('asks a spent free account to upgrade', () => {
    expect(needsUpgrade(free(0), CREDIT_COST.generation)).toBe(true);
    expect(needsUpgrade(free(FREE_CREDITS), CREDIT_COST.generation)).toBe(false);
  });

  /**
   * A plan's allowance is a real number now — what the subscription actually
   * pays for — so meeting it is an ordinary thing that happens to a busy
   * account, and it has an answer. Being stopped and told nothing is a tool
   * that broke one afternoon.
   */
  it('offers the bigger plan to a Professional account that has spent its month', () => {
    expect(exhaustedRoute(pro(0), CREDIT_COST.generation)).toBe('upgrade');
    expect(needsUpgrade(pro(0), CREDIT_COST.generation)).toBe(true);
  });

  /** Nobody on the top plan is sold the plan they are already on. */
  it('offers credits, not an upgrade, on the top plan', () => {
    expect(exhaustedRoute(premium(0), CREDIT_COST.generation)).toBe('credits');
    expect(needsUpgrade(premium(0), CREDIT_COST.generation)).toBe(false);
    expect(exhaustedMessage(premium(0))).toMatch(/add credits/i);
    expect(exhaustedMessage(premium(0))).not.toMatch(/move up a plan/i);
  });

  it('names the money, says it comes back, and says nothing is lost', () => {
    const message = exhaustedMessage(pro(0));
    expect(message).toContain('₹100');
    expect(message).toMatch(/month turns over/i);
    expect(message).toMatch(/stay live/i);
    expect(message).toMatch(/add credits/i);
  });

  it('is not shown to an account that can still afford the call', () => {
    expect(exhaustedRoute(pro(PRO_MONTHLY), CREDIT_COST.generation)).toBe('none');
    expect(exhaustedRoute(admin, CREDIT_COST.generation)).toBe('none');
  });

  it('never tells a free account its credits come back', () => {
    const message = exhaustedMessage(free(0));
    expect(message).not.toMatch(/midnight|reset|tomorrow|every day|this month/i);
    expect(message).toMatch(/upgrade/i);
    // What it must promise, because it is what stops the wall being a threat.
    expect(message).toMatch(/stay live/i);
  });
});

describe('credits given by hand', () => {
  /**
   * The founder adding fifty credits to somebody's account has to show up as
   * fifty credits, not as fifty credits that the meter still calls ten.
   */
  it('counts toward the same pot, and the meter says so', () => {
    const topped = free(55, 50);
    expect(totalCredits(topped)).toBe(55);
    expect(canAfford(topped, CREDIT_COST.generation)).toBe(true);
    expect(needsUpgrade(topped, CREDIT_COST.generation)).toBe(false);

    const reading = meterReading(topped);
    expect(reading.left).toBe(55);
    expect(reading.outOf).toBe(FREE_CREDITS + 50);
  });

  it('still runs out, and still asks for a plan when it does', () => {
    const spent = free(0, 50);
    expect(canAfford(spent, 1)).toBe(false);
    expect(needsUpgrade(spent, CREDIT_COST.generation)).toBe(true);
    expect(exhaustedMessage(spent)).toMatch(/upgrade/i);
  });

  it('never tells somebody a granted credit comes back on its own', () => {
    expect(refills(free(0, 50))).toBe(false);
  });
});

describe('the meter', () => {
  it('counts the grant while any of it is left', () => {
    const reading = meterReading(free(4));
    expect(reading.label).toBe('Free credits');
    expect(reading.left).toBe(4);
    expect(reading.outOf).toBe(FREE_CREDITS);
  });

  /**
   * Hiding the number was right while the ceiling was unreachable. It is a
   * limit somebody can actually hit now, and a limit nobody is shown is a
   * tool that stops working one afternoon for no visible reason.
   */
  it('shows a paid plan what is left, in money', () => {
    const reading = meterReading(pro(PRO_MONTHLY));
    expect(reading.label).toBe('Professional');
    expect(reading.left).toBe(PRO_MONTHLY);
    expect(reading.outOf).toBe(PRO_MONTHLY);
    expect(reading.detail).toContain('₹100');
  });

  /** Nobody has an instinct for a credit. Everybody has one for ₹100. */
  it('counts down in rupees as it is spent', () => {
    const half = meterReading(pro(Math.floor(PRO_MONTHLY / 2)));
    expect(half.detail).toContain('₹50');
  });

  it('says what to do about it once it is nearly gone', () => {
    const nearly = meterReading(pro(Math.floor(PRO_MONTHLY * 0.1)));
    expect(nearly.left).toBe(Math.floor(PRO_MONTHLY * 0.1));
    expect(nearly.detail).toMatch(/top up|move up/i);
  });

  it('never shows a negative balance', () => {
    expect(meterReading(free(-3)).left).toBe(0);
    expect(totalCredits(free(-3))).toBe(0);
  });
});

describe('an unmetered account', () => {
  it('can afford anything and is never asked for money', () => {
    expect(totalCredits(admin)).toBe(Infinity);
    expect(canAfford(admin, 10_000)).toBe(true);
    expect(needsUpgrade(admin, 10_000)).toBe(false);
  });
});

describe('the refusal', () => {
  it('carries a code the browser can act on', () => {
    const error = new NoKeyAvailableError('quota_exhausted', free(0));
    expect(error.code).toBe('credits_exhausted');
    expect(error.message).toBe(exhaustedMessage(free(0)));
  });

  it('does not offer the plan when the problem is a missing key', () => {
    const error = new NoKeyAvailableError('not_configured');
    expect(error.code).toBeNull();
    expect(error.message).toMatch(/no openai key is configured/i);
  });
});
