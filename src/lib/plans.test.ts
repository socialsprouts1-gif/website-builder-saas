import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CREDIT_COST, FREE_CREDITS } from '@/lib/env';
import {
  FEATURES,
  FREE_PLAN,
  PLANS,
  availableFeatures,
  creditsForSpend,
  INR_PER_USD,
  formatInr,
  formatUsd,
  introLabel,
  paidPlans,
  planAllows,
  planByKey,
  planFor,
  priceLabel,
  savingLabel,
  tierFor,
  type Feature,
} from './plans';

describe('the catalogue', () => {
  it('has a monthly and a yearly version of every paid tier', () => {
    for (const tier of ['pro', 'premium'] as const) {
      expect(planFor(tier, 'monthly'), `${tier} monthly`).toBeDefined();
      expect(planFor(tier, 'yearly'), `${tier} yearly`).toBeDefined();
    }
    expect(paidPlans('monthly')).toHaveLength(2);
    expect(paidPlans('yearly')).toHaveLength(2);
  });

  it('charges what the founder said: ₹500 Pro, ₹2,000 Premium', () => {
    expect(planFor('pro', 'monthly')!.pricePaise).toBe(50_000);
    expect(planFor('premium', 'monthly')!.pricePaise).toBe(200_000);
    expect(priceLabel(planFor('pro', 'monthly')!)).toBe('₹500 / month');
    expect(priceLabel(planFor('premium', 'monthly')!)).toBe('₹2,000 / month');
  });

  it('prices a year below twelve months, and says by how much', () => {
    for (const tier of ['pro', 'premium'] as const) {
      const monthly = planFor(tier, 'monthly')!;
      const yearly = planFor(tier, 'yearly')!;
      expect(yearly.pricePaise).toBeLessThan(monthly.pricePaise * 12);
      expect(yearly.perMonthPaise).toBeLessThan(monthly.perMonthPaise);
      const saving = savingLabel(yearly);
      expect(saving).toContain(formatInr(monthly.pricePaise * 12 - yearly.pricePaise));
    }
    expect(savingLabel(planFor('pro', 'monthly')!)).toBeNull();
  });

  it('gives a dearer plan more, never less', () => {
    const pro = planFor('pro', 'monthly')!;
    const premium = planFor('premium', 'monthly')!;
    expect(premium.monthlyCredits).toBeGreaterThan(pro.monthlyCredits);
    for (const feature of pro.features) expect(premium.features).toContain(feature);
  });

  it('is cheaper per month on the yearly plan but buys the same thing', () => {
    for (const tier of ['pro', 'premium'] as const) {
      const monthly = planFor(tier, 'monthly')!;
      const yearly = planFor(tier, 'yearly')!;
      expect(yearly.monthlyCredits).toBe(monthly.monthlyCredits);
      expect(yearly.features).toEqual(monthly.features);
    }
  });

  it('buys whole websites with a month of credits', () => {
    for (const plan of paidPlans('monthly')) {
      expect(plan.monthlyCredits % CREDIT_COST.generation).toBe(0);
    }
    expect(FREE_CREDITS % CREDIT_COST.generation).toBe(0);
  });

  /**
   * The allowance is money now, not a safety rail.
   *
   * It used to be set where nobody would meet it, which made it unbounded in
   * practice: a fixed price carrying an open-ended model bill. Each plan now
   * says what it will spend, and the credit count is worked out from that —
   * never written by hand, because a count that drifts from the rupee figure
   * is a plan quietly costing more than it says.
   */
  it('derives every allowance from the money the plan will spend', () => {
    for (const plan of paidPlans('monthly').concat(paidPlans('yearly'))) {
      expect(plan.monthlyCredits, plan.name).toBe(creditsForSpend(plan.spendCapPaise));
    }
  });

  /** The figure that was asked for, in the plan it was asked for. */
  it('caps Professional at ₹100 of credits a month', () => {
    expect(planFor('pro', 'monthly')!.spendCapPaise).toBe(10_000);
    expect(planFor('pro', 'yearly')!.spendCapPaise).toBe(10_000);
  });

  it('gives Premium a larger cap, in the same proportion to its price', () => {
    const pro = planFor('pro', 'monthly')!;
    const premium = planFor('premium', 'monthly')!;
    expect(premium.spendCapPaise).toBeGreaterThan(pro.spendCapPaise);
    expect(premium.spendCapPaise / premium.pricePaise).toBeCloseTo(
      pro.spendCapPaise / pro.pricePaise,
      5,
    );
  });

  /** A cap that does not buy several whole websites is an insult, not a plan. */
  it('buys enough whole websites to be worth paying for', () => {
    for (const plan of paidPlans('monthly')) {
      const sites = plan.monthlyCredits / CREDIT_COST.generation;
      expect(sites, `${plan.name} sites a month`).toBeGreaterThanOrEqual(5);
    }
  });

  it('gives the free tier no monthly spend at all', () => {
    const free = PLANS.find((plan) => plan.tier === 'free')!;
    expect(free.spendCapPaise).toBe(0);
    expect(free.monthlyCredits).toBe(0);
  });

  /**
   * The cards used to promise "no ceiling on projects or pages", which stopped
   * being true the moment there was one. What is uncapped — projects, pages,
   * publishing, everything already built — is still said plainly; what is
   * counted is said as a number of websites, because nobody buys a credit.
   */
  it('says what the allowance is instead of promising there is none', () => {
    for (const plan of paidPlans('monthly').concat(paidPlans('yearly'))) {
      const lines = [...plan.highlights, plan.note].join(' ').toLowerCase();
      expect(lines, plan.name).not.toContain('no ceiling');
      expect(lines, plan.name).not.toContain('as much as');
    }
    expect(planFor('pro', 'monthly')!.highlights.join(' ')).toMatch(/\d+ new websites a month/);
  });
});

describe('what a plan unlocks', () => {
  it('keeps the Google listing importer for Premium, as asked', () => {
    expect(planAllows('free', 'google_import')).toBe(false);
    expect(planAllows('pro', 'google_import')).toBe(false);
    expect(planAllows('premium', 'google_import')).toBe(true);
    expect(tierFor('google_import')).toBe('premium');
  });

  it('gives Pro a custom domain', () => {
    expect(planAllows('free', 'custom_domain')).toBe(false);
    expect(planAllows('pro', 'custom_domain')).toBe(true);
    expect(tierFor('custom_domain')).toBe('pro');
  });

  it('never locks the founder out of their own product', () => {
    for (const feature of Object.keys(FEATURES) as Feature[]) {
      expect(planAllows('admin', feature), feature).toBe(true);
    }
  });

  /**
   * The one that matters commercially. 3D sites are on the premium card
   * because that is where they will land — but they do not exist, so nothing
   * may behave as though they do, and the label has to say so.
   */
  it('refuses a feature that is only a promise', () => {
    // Nothing is a promise today. The rule still has to hold for the next one.
    for (const [key, feature] of Object.entries(FEATURES)) {
      if (!feature.soon) continue;
      expect(planAllows('premium', key as Feature)).toBe(false);
      expect(availableFeatures(planFor('premium', 'monthly')!)).not.toContain(key);
    }
  });

  /**
   * 3D is the one feature the Premium price is actually defended by, so the
   * entitlement is checked from both ends: Premium and the founder's own
   * account build 3D sites, and nobody else does.
   */
  it('puts 3D websites behind Premium, and lets admin through', () => {
    expect(FEATURES.three_d.soon).toBeFalsy();
    expect(planAllows('premium', 'three_d')).toBe(true);
    expect(planAllows('admin', 'three_d')).toBe(true);
    expect(planAllows('pro', 'three_d')).toBe(false);
    expect(planAllows('free', 'three_d')).toBe(false);
    expect(availableFeatures(planFor('premium', 'monthly')!)).toContain('three_d');
    expect(tierFor('three_d')).toBe('premium');
  });

  it('counts only real features as what a plan is worth today', () => {
    for (const plan of PLANS) {
      for (const feature of availableFeatures(plan)) {
        expect(FEATURES[feature].soon).toBeFalsy();
      }
    }
  });
});

describe('the free plan', () => {
  it('has no daily credits and no gated features', () => {
    expect(FREE_PLAN.monthlyCredits).toBe(0);
    expect(FREE_PLAN.features).toEqual([]);
    expect(FREE_PLAN.pricePaise).toBe(0);
    expect(FREE_PLAN.envVar).toBeNull();
  });

  it('is what an unknown plan key falls back to, never a paid tier', () => {
    expect(planByKey('lumen_monthly_inr')).toBeUndefined();
    expect(planByKey(null)).toBeUndefined();
    expect(planByKey('free')).toBe(FREE_PLAN);
  });
});

describe('the database agrees', () => {
  const sql = readFileSync(join(process.cwd(), 'supabase/setup.sql'), 'utf8');

  /**
   * The old default was 'lumen_monthly_inr', written onto every free row by
   * ensureSubscriptionRow. Reading that as a paid plan would hand a tier to
   * everybody who ever signed up, so the migration remaps it.
   */
  it('defaults a new subscription to the free plan', () => {
    expect(sql).toContain("plan text not null default 'free'");
    expect(sql).toContain('alter column plan set default');
  });

  it('migrates the rows that carry the old default', () => {
    expect(sql).toContain("plan = 'lumen_monthly_inr'");
  });
});

describe('the introductory offer', () => {
  it('is cheaper than the plan, and only on the monthly ones', () => {
    for (const plan of PLANS) {
      if (!plan.introPricePaise) continue;
      expect(plan.period, `${plan.name} ${plan.period}`).toBe('monthly');
      expect(plan.introPricePaise).toBeLessThan(plan.pricePaise);
      expect(plan.introEnvVar, plan.name).toBeTruthy();
    }
  });

  it('charges what the founder said: ₹99 and ₹999 for the first month', () => {
    expect(planFor('pro', 'monthly')!.introPricePaise).toBe(9_900);
    expect(planFor('premium', 'monthly')!.introPricePaise).toBe(99_900);
  });

  /**
   * The line every subscription somebody regrets was sold with is an intro
   * price on its own. Both numbers, in that order, always.
   */
  it('never shows the first month without the price after it', () => {
    for (const plan of paidPlans('monthly')) {
      const label = introLabel(plan);
      if (!label) continue;
      expect(label).toContain(formatInr(plan.introPricePaise!));
      expect(label).toContain(formatInr(plan.pricePaise));
      expect(label).toMatch(/first month/i);
      expect(label).toMatch(/then/i);
    }
  });

  it('is never advertised on a yearly plan, which already has months free', () => {
    for (const plan of paidPlans('yearly')) {
      expect(introLabel(plan), plan.name).toBeNull();
    }
  });
});

describe('prices in dollars', () => {
  it('converts from the rupee price rather than carrying a second number', () => {
    const pro = planFor('pro', 'monthly')!;
    expect(formatUsd(pro.pricePaise)).toBe(
      new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 })
        .format(pro.pricePaise / 100 / INR_PER_USD),
    );
  });

  it('keeps the cents on the small numbers, where they are the decision', () => {
    // ₹99 is about a dollar. Rounded to whole dollars it reads as $1 whether
    // the real figure is $1.03 or $1.49.
    expect(formatUsd(9_900)).toMatch(/\$\d+\.\d{2}/);
  });

  it('uses a rate somebody wrote down rather than one that drifts silently', () => {
    expect(INR_PER_USD).toBeGreaterThan(50);
    expect(INR_PER_USD).toBeLessThan(200);
  });
});
