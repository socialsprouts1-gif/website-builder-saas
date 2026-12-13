/**
 * What Lumen sells, in one place.
 *
 * There was one plan, hardcoded as a price label and a single Razorpay plan id,
 * and every screen that mentioned money repeated the number by hand. Adding a
 * second tier that way means finding every one of those sentences and hoping.
 * So the catalogue is data: the price, the period, the credits, the features and
 * which environment variable carries the Razorpay plan id, all read from here by
 * the billing page, the pricing page, the upgrade dialog, the subscribe route,
 * the webhook and the allowance.
 *
 * Nothing here is server-only — the billing screen renders it — so it holds no
 * secrets. The Razorpay plan ids are named, not included.
 */

export type PlanTier = 'free' | 'pro' | 'premium';
export type BillingPeriod = 'monthly' | 'yearly';

/** What goes in subscriptions.plan. A free account is a plan, not an absence. */
export type PlanKey = 'free' | 'pro_monthly' | 'pro_yearly' | 'premium_monthly' | 'premium_yearly';

/**
 * The things a plan can unlock.
 *
 * Only what is actually gated. A feature nobody is kept out of does not belong
 * here — it belongs on the free tier's list, where it reads as generosity
 * rather than as a thing somebody is about to lose.
 */
export type Feature = 'custom_domain' | 'gst_invoices' | 'google_import' | 'three_d';

export interface PlanFeature {
  label: string;
  /** Not built yet. It may be listed, but never as if it were there today. */
  soon?: boolean;
}

export interface Plan {
  key: PlanKey;
  tier: PlanTier;
  name: string;
  period: BillingPeriod | null;
  /** What Razorpay charges each period, in paise. Zero on free. */
  pricePaise: number;
  /** The same money as a per-month figure, for comparing a year against a month. */
  perMonthPaise: number;
  /**
   * The ceiling for a month, not a day.
   *
   * Derived from `spendCapPaise`, never written by hand: the plan's promise is
   * in rupees, and a credit count that drifts from it is a plan quietly
   * costing more or less than it says.
   */
  monthlyCredits: number;
  /**
   * What this plan will spend on the shared key in a month, in paise.
   *
   * Zero on free, which has a one-time grant instead. This is the number the
   * owner is shown when they reach it, because "you have used the ₹100 of
   * credits in your plan" is a sentence somebody can act on and "you are out
   * of credits" is not.
   */
  spendCapPaise: number;
  /** The environment variable holding this plan's Razorpay plan id. */
  envVar: string | null;
  /**
   * What the first month costs, when an introductory offer is running.
   *
   * Only ever shown when the matching Razorpay offer is actually configured —
   * a card advertising ₹99 over a checkout that charges ₹500 is the worst bug
   * this file could have. See `introPlans()` in razorpay.ts.
   */
  introPricePaise?: number;
  /** The environment variable holding that offer's Razorpay offer id. */
  introEnvVar?: string;
  features: Feature[];
  /** One line on the card. */
  note: string;
  /** What the card says this plan is, in the owner's terms rather than ours. */
  highlights: string[];
}

/**
 * A year costs ten months. Two months free is the standard trade and it is
 * worth being plain about rather than pricing at some number ending in 99 and
 * letting people work out the discount themselves.
 */
const YEAR_IN_MONTHS = 10;

const PRO_MONTHLY_PAISE = 50_000;
const PREMIUM_MONTHLY_PAISE = 200_000;

/**
 * The first month, discounted.
 *
 * On the monthly plans only: a year already carries two months free, and
 * stacking an intro offer on top of that prices the first year below the first
 * month of the alternative, which is how a pricing page starts arguing with
 * itself.
 */
const PRO_INTRO_PAISE = 9_900;
const PREMIUM_INTRO_PAISE = 99_900;

const PRO_FEATURES: Feature[] = ['custom_domain', 'gst_invoices'];
const PREMIUM_FEATURES: Feature[] = [...PRO_FEATURES, 'google_import', 'three_d'];

/**
 * What one credit of model time costs Lumen, in paise.
 *
 * Credits were an abstract unit with a ceiling nobody was meant to reach. They
 * are money: a build is a plan call and a dozen section calls on a quality
 * model, and that is a real invoice at the end of the month. Pricing the unit
 * is what lets a plan say "this much of our money and then we ask", instead of
 * carrying an unbounded liability behind a fixed price.
 *
 * ₹2 is an estimate of the token cost of one credit, not a measurement. It is
 * the one number to change when the real figure is known — every allowance
 * below is derived from it, and nothing else in the codebase hardcodes a
 * credit count.
 */
export const CREDIT_COST_PAISE = 200;

/**
 * What a plan spends on the shared key before it stops and asks.
 *
 * Professional is capped at ₹100 of a ₹500 subscription. Premium keeps the
 * same share of its own price, so the rule is one rule rather than two
 * numbers that drift apart. An account that reaches the cap is not cut off
 * from anything it has made — its sites stay live, published and exportable —
 * it just cannot start new model work until it upgrades, tops up, or brings
 * its own OpenAI key, which has never been metered at all.
 */
const PRO_SPEND_CAP_PAISE = 10_000;
const PREMIUM_SPEND_CAP_PAISE = 40_000;

/** A spend in paise, as the credits it buys. */
export function creditsForSpend(paise: number): number {
  return Math.floor(paise / CREDIT_COST_PAISE);
}

const PRO_MONTHLY_CREDITS = creditsForSpend(PRO_SPEND_CAP_PAISE);
const PREMIUM_MONTHLY_CREDITS = creditsForSpend(PREMIUM_SPEND_CAP_PAISE);

/**
 * What the cards say instead of a number.
 *
 * Written as what the owner gets, not as what we meter. Nothing here is a
 * quantity, because the honest answer to "how many websites" is "more than you
 * are going to build".
 */
/**
 * What the cards say.
 *
 * In websites, not credits: nobody buys a credit. The figure is derived from
 * the plan's own cap so that changing the cap changes the card, rather than
 * leaving a promise behind that the gate no longer honours — which is what
 * "no ceiling on projects or pages" became the moment there was a ceiling.
 */
const sitesPerMonth = (paise: number) => Math.floor(creditsForSpend(paise) / 5);

const PRO_HIGHLIGHTS = [
  `Around ${sitesPerMonth(PRO_SPEND_CAP_PAISE)} new websites a month, and every change in between`,
  'Unlimited projects, pages and publishing — only new model work is counted',
  'Top up, or use your own OpenAI key, and nothing is counted at all',
];

const PREMIUM_HIGHLIGHTS = [
  'Everything in Professional',
  `Around ${sitesPerMonth(PREMIUM_SPEND_CAP_PAISE)} new websites a month`,
  'Whatever is built next lands here first',
];

export const PLANS: Plan[] = [
  {
    key: 'free',
    tier: 'free',
    name: 'Free',
    period: null,
    pricePaise: 0,
    perMonthPaise: 0,
    monthlyCredits: 0,
    spendCapPaise: 0,
    envVar: null,
    features: [],
    note: 'Ten credits, once. No card, nothing expires.',
    highlights: [],
  },
  {
    key: 'pro_monthly',
    tier: 'pro',
    name: 'Professional',
    period: 'monthly',
    pricePaise: PRO_MONTHLY_PAISE,
    perMonthPaise: PRO_MONTHLY_PAISE,
    monthlyCredits: PRO_MONTHLY_CREDITS,
    spendCapPaise: PRO_SPEND_CAP_PAISE,
    envVar: 'RAZORPAY_PLAN_PRO_MONTHLY',
    introPricePaise: PRO_INTRO_PAISE,
    introEnvVar: 'RAZORPAY_OFFER_PRO_MONTHLY',
    features: PRO_FEATURES,
    note: 'For somebody whose websites are the business.',
    highlights: PRO_HIGHLIGHTS,
  },
  {
    key: 'pro_yearly',
    tier: 'pro',
    name: 'Professional',
    period: 'yearly',
    pricePaise: PRO_MONTHLY_PAISE * YEAR_IN_MONTHS,
    perMonthPaise: Math.round((PRO_MONTHLY_PAISE * YEAR_IN_MONTHS) / 12),
    monthlyCredits: PRO_MONTHLY_CREDITS,
    spendCapPaise: PRO_SPEND_CAP_PAISE,
    envVar: 'RAZORPAY_PLAN_PRO_YEARLY',
    features: PRO_FEATURES,
    note: 'For somebody whose websites are the business. Two months free.',
    highlights: PRO_HIGHLIGHTS,
  },
  {
    key: 'premium_monthly',
    tier: 'premium',
    name: 'Premium',
    period: 'monthly',
    pricePaise: PREMIUM_MONTHLY_PAISE,
    perMonthPaise: PREMIUM_MONTHLY_PAISE,
    monthlyCredits: PREMIUM_MONTHLY_CREDITS,
    spendCapPaise: PREMIUM_SPEND_CAP_PAISE,
    envVar: 'RAZORPAY_PLAN_PREMIUM_MONTHLY',
    introPricePaise: PREMIUM_INTRO_PAISE,
    introEnvVar: 'RAZORPAY_OFFER_PREMIUM_MONTHLY',
    features: PREMIUM_FEATURES,
    note: 'Everything, including what is built next.',
    highlights: PREMIUM_HIGHLIGHTS,
  },
  {
    key: 'premium_yearly',
    tier: 'premium',
    name: 'Premium',
    period: 'yearly',
    pricePaise: PREMIUM_MONTHLY_PAISE * YEAR_IN_MONTHS,
    perMonthPaise: Math.round((PREMIUM_MONTHLY_PAISE * YEAR_IN_MONTHS) / 12),
    monthlyCredits: PREMIUM_MONTHLY_CREDITS,
    spendCapPaise: PREMIUM_SPEND_CAP_PAISE,
    envVar: 'RAZORPAY_PLAN_PREMIUM_YEARLY',
    features: PREMIUM_FEATURES,
    note: 'Everything, including what is built next. Two months free.',
    highlights: PREMIUM_HIGHLIGHTS,
  },
];

export const FREE_PLAN = PLANS[0];

export function planByKey(key: string | null | undefined): Plan | undefined {
  return PLANS.find((plan) => plan.key === key);
}

export function planFor(tier: PlanTier, period: BillingPeriod): Plan | undefined {
  return PLANS.find((plan) => plan.tier === tier && plan.period === period);
}

/** The paid plans for one billing period, cheapest first. The cards. */
export function paidPlans(period: BillingPeriod): Plan[] {
  return PLANS.filter((plan) => plan.period === period).sort(
    (a, b) => a.pricePaise - b.pricePaise,
  );
}

/**
 * What each feature is called, and whether it exists yet.
 *
 * `soon` is the honest half: anything marked here is a promise about the
 * roadmap rather than a reason the plan is worth the money today, it is never
 * counted as an available feature, and the UI prints the label beside it.
 *
 * Nothing is marked today. 3D websites were, until the 3D blueprints and the
 * scene renderer landed; the mark came off in the same commit that made them
 * build, because a feature that works and still says "soon" is the same lie in
 * the other direction.
 */
export const FEATURES: Record<Feature, PlanFeature> = {
  custom_domain: { label: 'Your own domain, with HTTPS' },
  gst_invoices: { label: 'GST-compliant invoices' },
  google_import: { label: 'Build from your Google Business listing' },
  three_d: { label: '3D websites, built in Lumen 3D Studio' },
};

/** Features that exist today — what a plan is actually worth now. */
export const availableFeatures = (plan: Plan): Feature[] =>
  plan.features.filter((feature) => !FEATURES[feature].soon);

/**
 * Whether this account may use a feature.
 *
 * Admins are not a tier anybody buys; they are the founder's own account and
 * are never kept out of anything.
 */
export function planAllows(tier: PlanTier | 'admin', feature: Feature): boolean {
  if (tier === 'admin') return true;
  if (FEATURES[feature].soon) return false;
  const plan = PLANS.find((entry) => entry.tier === tier && entry.period !== null)
    ?? FREE_PLAN;
  return plan.features.includes(feature);
}

/** The cheapest tier that includes a feature, for "upgrade to get this". */
/** What a tier is called, wherever a sentence needs to name one. */
export function tierName(tier: PlanTier): string {
  return PLANS.find((plan) => plan.tier === tier)?.name ?? 'Free';
}

export function tierFor(feature: Feature): PlanTier {
  for (const tier of ['pro', 'premium'] as PlanTier[]) {
    const plan = PLANS.find((entry) => entry.tier === tier && entry.period === 'monthly');
    if (plan?.features.includes(feature)) return tier;
  }
  return 'premium';
}

/**
 * The free tier, in one sentence, wherever a paid screen needs to say what
 * happens if somebody does not pay. It is the promise that stops the paywall
 * reading as a threat, so it is written once and quoted rather than retold.
 */
export const FREE_CREDITS_NOTE =
  'Every site you have built stays live, published and exportable whatever you choose — a plan buys model time, not access to your own work.';

export function formatInr(paise: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(paise / 100);
}

/**
 * Prices in dollars, for the people who do not think in rupees.
 *
 * Display only. Every charge Lumen makes is in INR through Razorpay, and the
 * screens that show this say so — a converted figure that reads like the amount
 * being charged is a surprise on somebody's card statement.
 *
 * The rate is a constant rather than a live lookup on purpose: a pricing page
 * that depends on a foreign exchange API is a pricing page that can fail to
 * load, and to two significant figures this has not moved enough to matter for
 * a ₹500 decision. Set from the mid-market rate on the date below; nudge it
 * when it drifts far enough to look wrong.
 */
export const INR_PER_USD = 96; // ~96.4 mid-market, 6 October 2026

export type Currency = 'INR' | 'USD';

export function formatUsd(paise: number): string {
  // Free is free in both currencies. "$0.00" reads like a price.
  if (paise === 0) return '$0';
  const dollars = paise / 100 / INR_PER_USD;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    // Under ten dollars the cents are the difference between $1 and $1.03,
    // which is exactly where somebody is deciding whether this is cheap.
    maximumFractionDigits: dollars < 10 ? 2 : 0,
  }).format(dollars);
}

export const formatMoney = (paise: number, currency: Currency): string =>
  currency === 'USD' ? formatUsd(paise) : formatInr(paise);

/** "₹500 / month", "$5.21 / year". */
export function priceLabel(plan: Plan, currency: Currency = 'INR'): string {
  if (plan.pricePaise === 0) return formatMoney(0, currency);
  return `${formatMoney(plan.pricePaise, currency)} / ${plan.period === 'yearly' ? 'year' : 'month'}`;
}

/** What a year works out at per month, for the comparison that sells it. */
export function savingLabel(plan: Plan, currency: Currency = 'INR'): string | null {
  if (plan.period !== 'yearly') return null;
  const monthly = planFor(plan.tier, 'monthly');
  if (!monthly) return null;
  const saved = monthly.pricePaise * 12 - plan.pricePaise;
  if (saved <= 0) return null;
  return `${formatMoney(plan.perMonthPaise, currency)} a month — you save ${formatMoney(saved, currency)} a year`;
}

/**
 * "₹99 for the first month, then ₹500 / month".
 *
 * Both numbers, always, in that order. An intro price shown on its own is the
 * line every subscription somebody regrets was sold with.
 */
export function introLabel(plan: Plan, currency: Currency = 'INR'): string | null {
  if (!plan.introPricePaise) return null;
  return `${formatMoney(plan.introPricePaise, currency)} for the first month, then ${priceLabel(plan, currency)}`;
}
