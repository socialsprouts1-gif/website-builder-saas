import { describe, expect, it } from 'vitest';
import {
  COOLDOWN_HOURS,
  MAX_TOP_UP_PAISE,
  canAskAgain,
  rejectReason,
  topUpOptions,
} from './credit-requests';
import { CREDIT_COST_PAISE, creditsForSpend, planFor } from './plans';

/**
 * A paid plan stops at the spend its subscription pays for. The two ways past
 * it are a bigger plan or more credits on this one, and the second had no door
 * at all — credits could only be added from the admin panel, by somebody who
 * already knew to ask.
 */

describe('what can be asked for', () => {
  it('offers the plan’s own allowance as the first step up', () => {
    const pro = planFor('pro', 'monthly')!;
    expect(topUpOptions()[0].paise).toBe(pro.spendCapPaise);
  });

  it('says how many credits each amount buys', () => {
    for (const option of topUpOptions()) {
      expect(option.credits).toBe(creditsForSpend(option.paise));
      expect(option.credits).toBeGreaterThan(0);
    }
  });

  it('offers them cheapest first', () => {
    const paise = topUpOptions().map((option) => option.paise);
    expect([...paise].sort((a, b) => a - b)).toEqual(paise);
  });

  it('offers nothing above the cap on a single request', () => {
    for (const option of topUpOptions()) {
      expect(rejectReason(option.paise)).toBeNull();
    }
  });
});

describe('what is refused', () => {
  it('refuses nothing, and less than nothing', () => {
    expect(rejectReason(0)).toBeTruthy();
    expect(rejectReason(-5_000)).toBeTruthy();
  });

  it('refuses an amount that is not whole credits', () => {
    expect(rejectReason(CREDIT_COST_PAISE + 1)).toMatch(/whole number/i);
  });

  /** A form being tested, not a top-up being asked for. */
  it('refuses more than can be added at once, and says what the limit is', () => {
    const reason = rejectReason(MAX_TOP_UP_PAISE + CREDIT_COST_PAISE);
    expect(reason).toContain(String(MAX_TOP_UP_PAISE / 100));
  });

  it('refuses a number that is not one', () => {
    expect(rejectReason(Number.NaN)).toBeTruthy();
    expect(rejectReason(1.5)).toBeTruthy();
  });
});

describe('asking twice', () => {
  const at = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 3_600_000).toISOString();

  it('lets a first-time asker through', () => {
    expect(canAskAgain(null)).toEqual({ ok: true });
  });

  /**
   * Pressing the button again is the normal response to a form that looks
   * like it did nothing, and eleven identical requests is how the founder
   * stops reading them.
   */
  it('holds a second request while the first is pending', () => {
    const result = canAskAgain({ status: 'pending', created_at: at(1) });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/still being looked at/i);
  });

  it('lets somebody ask again once the last one was granted', () => {
    expect(canAskAgain({ status: 'granted', created_at: at(0.1) })).toEqual({ ok: true });
  });

  it('makes a declined asker wait a day, and no longer', () => {
    expect(canAskAgain({ status: 'declined', created_at: at(1) }).ok).toBe(false);
    expect(canAskAgain({ status: 'declined', created_at: at(COOLDOWN_HOURS + 1) }).ok).toBe(true);
  });
});
