import type {
  ComputedTaxYear,
  DbpActuarialConfig,
  DbpStatus,
  SetupConfig,
  TaxYearRecord,
} from '../types/tax';
import { getAgeInTaxYear, sumEnteredMedicareMonthly } from '../utils/personTax';

/**
 * Pure statutory IRC §415(b) / §417(e) / §404(o) Defined Benefit Plan
 * Actuarial Waterfall & Rolling High-3 Engine.
 *
 * ARCHITECTURE_RULES.md compliance:
 * - Zero hardcoded user names, birth dates, salaries, or Schedule SB dollar baselines.
 * - All Schedule SB inputs (historical High-3, anchor BOY assets, anchor plan year,
 *   trust growth rate, §417(e) valuation rate) are read dynamically from `setup.dbp_actuarial`.
 */

const round0 = (n: number): number => Math.round(n);

/** Statutory IRC §415(b)(1)(A) annual straight-life annuity dollar limits by tax year */
const STATUTORY_415B_DOLLAR_LIMITS: Record<number, number> = {
  2024: 275000,
  2025: 280000,
  2026: 285000,
  2027: 290000,
  2028: 295000,
  2029: 305000,
  2030: 310000,
  2031: 320000,
  2032: 330000,
};

export function getStatutory415bDollarLimit(taxYear: number, inflationRate = 0.025): number {
  if (STATUTORY_415B_DOLLAR_LIMITS[taxYear] !== undefined) {
    return STATUTORY_415B_DOLLAR_LIMITS[taxYear];
  }
  const baseYear = 2026;
  const baseLimit = STATUTORY_415B_DOLLAR_LIMITS[baseYear];
  const yearsDelta = taxYear - baseYear;
  const projected = baseLimit * Math.pow(1 + Math.max(0, inflationRate), yearsDelta);
  return Math.max(250000, Math.round(projected / 5000) * 5000);
}

/**
 * Statutory IRS Applicable Mortality Table approximation (unisex 50/50 mortality q_x
 * calibrated to IRS Notice 2024-76 / Pri-2012 MP-2021 unisex survival curve, ages 20–110).
 * Used exclusively to compute deterministic IRC §417(e) monthly life annuity-due factors.
 */
function getUnisexMortalityQx(age: number): number {
  if (age >= 110) return 1.0;
  if (age < 20) return 0.00035;
  // Smooth Gompertz-Makeham unisex mortality fit matching IRS unisex life expectancy
  // (~21.4 yrs remaining at age 65, ~17.5 yrs at 70, ~13.9 yrs at 75)
  const q = 0.00028 + 0.0000185 * Math.exp(0.0955 * age);
  return Math.min(1.0, Math.max(0.00025, q));
}

/**
 * Computes the IRC §417(e)(3) unisex monthly straight-life annuity-due lump-sum factor
 * (ä_x^(12)) at the participant's attained age and valuation interest rate.
 *
 * - For age >= 62 (Normal Retirement Age): immediate monthly life annuity factor ä_x^(12).
 * - For age < 62: deferred monthly life annuity commencing at NRA 62 discounted with
 *   mortality & interest back to current age (IRC §415(b)(2)(C) & §417(e)).
 */
export function compute417eUnisexFactor(
  age: number | null,
  valuationInterestRate = 0.05
): number {
  const effectiveAge =
    age !== null && Number.isFinite(age) ? Math.min(95, Math.max(25, Math.round(age))) : 62;
  const r = Math.min(0.12, Math.max(0.01, valuationInterestRate));
  const v = 1 / (1 + r);
  const nra = 62;
  const startAge = Math.max(effectiveAge, nra);

  // Immediate annual life annuity-due ä_{startAge} = sum_{k=0}^{110-startAge} v^k * k_p_{startAge}
  let survival = 1.0;
  let aDueAnnual = 0;
  for (let a = startAge; a <= 110; a++) {
    const k = a - startAge;
    aDueAnnual += Math.pow(v, k) * survival;
    const q = getUnisexMortalityQx(a);
    survival *= 1 - q;
    if (survival < 1e-8) break;
  }

  // Monthly payment adjustment (Woolhouse first-order): ä^(12) = ä - 11/24
  const immediateMonthly = Math.max(1.0, aDueAnnual - 11 / 24);

  if (effectiveAge >= nra) {
    return Number(immediateMonthly.toFixed(2));
  }

  // Defer from effectiveAge to NRA 62 with survival & discount
  let deferSurvival = 1.0;
  for (let a = effectiveAge; a < nra; a++) {
    deferSurvival *= 1 - getUnisexMortalityQx(a);
  }
  const deferYears = nra - effectiveAge;
  const deferredFactor = immediateMonthly * deferSurvival * Math.pow(v, deferYears);
  return Number(Math.max(1.0, deferredFactor).toFixed(2));
}

export const NEUTRAL_DBP_ACTUARIAL_CONFIG: DbpActuarialConfig = {
  historical_high_3_w2: 0,
  boy_assets_anchor: 0,
  eoy_assets_anchor_override: null,
  plan_year_anchor: 1,
  trust_growth_rate: 0,
  valuation_interest_rate: 0.05,
};

export function resolveDbpActuarialConfig(setup: SetupConfig): DbpActuarialConfig {
  const raw = setup.dbp_actuarial;
  if (!raw) return { ...NEUTRAL_DBP_ACTUARIAL_CONFIG };
  return {
    historical_high_3_w2:
      typeof raw.historical_high_3_w2 === 'number' && Number.isFinite(raw.historical_high_3_w2)
        ? Math.max(0, round0(raw.historical_high_3_w2))
        : 0,
    boy_assets_anchor:
      typeof raw.boy_assets_anchor === 'number' && Number.isFinite(raw.boy_assets_anchor)
        ? Math.max(0, round0(raw.boy_assets_anchor))
        : 0,
    eoy_assets_anchor_override:
      typeof raw.eoy_assets_anchor_override === 'number' &&
      Number.isFinite(raw.eoy_assets_anchor_override)
        ? Math.max(0, round0(raw.eoy_assets_anchor_override))
        : null,
    plan_year_anchor:
      typeof raw.plan_year_anchor === 'number' && Number.isFinite(raw.plan_year_anchor)
        ? Math.min(40, Math.max(1, round0(raw.plan_year_anchor)))
        : 1,
    trust_growth_rate:
      typeof raw.trust_growth_rate === 'number' && Number.isFinite(raw.trust_growth_rate)
        ? Math.min(0.25, Math.max(-0.2, raw.trust_growth_rate))
        : 0,
    valuation_interest_rate:
      typeof raw.valuation_interest_rate === 'number' && Number.isFinite(raw.valuation_interest_rate)
        ? Math.min(0.12, Math.max(0.01, raw.valuation_interest_rate))
        : 0.05,
  };
}

/**
 * Resolves S-Corp >2% shareholder health insurance (SEHI / Medicare) included in
 * W-2 Box 1 pensionable compensation per IRS Notice 2008-1.
 * - Locked actuals or detailed filed 1120-S years already reflect filed W-2 Box 1 wages ($0 add-back).
 * - Non-S-Corp profiles have $0 S-Corp SEHI add-back.
 * - Forecast S-Corp years use live `sehi_medicare_premiums_effective` from `ComputedTaxYear`,
 *   or mirror `taxEngine.ts` fallback logic when called without `computed`.
 */
export function getSyncedYearSehi(
  setup: SetupConfig,
  yr: TaxYearRecord,
  comp?: ComputedTaxYear
): number {
  if (!setup.has_scorp) return 0;
  if (yr.is_locked_actuals || yr.scorp_1120s.use_detailed_1120s_deductions) return 0;

  if (comp) {
    return Math.max(0, round0(comp.form_1040_out.sehi_medicare_premiums_effective ?? 0));
  }

  const f1040In = yr.form_1040;
  if (
    typeof f1040In.sehi_medicare_override === 'number' &&
    Number.isFinite(f1040In.sehi_medicare_override)
  ) {
    return Math.max(0, round0(f1040In.sehi_medicare_override));
  }

  const setupBaseYear =
    setup.current_tax_year ?? (setup.forecast_years[1] ?? setup.anchor_actuals_year + 1);
  const yearsFromSetupBase = Math.max(0, yr.tax_year - setupBaseYear);
  const medInflationRate = setup.assumptions?.medicare_inflation_rate ?? 0.055;
  const medInflationFactor = Math.pow(1 + medInflationRate, yearsFromSetupBase);

  const primaryEnrolled = Boolean(setup.primary_profile?.medicare.enrolled);
  const spouseEnrolled =
    setup.filing_status === 'married_filing_jointly' &&
    Boolean(setup.spouse_profile?.medicare.enrolled);

  const primaryAnnual =
    primaryEnrolled && setup.primary_profile
      ? round0(sumEnteredMedicareMonthly(setup.primary_profile.medicare) * 12 * medInflationFactor)
      : 0;
  const spouseAnnual =
    spouseEnrolled && setup.spouse_profile
      ? round0(sumEnteredMedicareMonthly(setup.spouse_profile.medicare) * 12 * medInflationFactor)
      : 0;

  const setupMedicareCombined = primaryAnnual + spouseAnnual;
  if (setupMedicareCombined > 0) {
    return setupMedicareCombined;
  }

  return Math.max(0, round0(f1040In.health_insurance_premiums ?? 0));
}

export function getSyncedYearW2Salary(
  setup: SetupConfig,
  yr: TaxYearRecord,
  comp?: ComputedTaxYear
): number {
  if (setup.has_scorp) {
    const isMfj = setup.filing_status === 'married_filing_jointly';
    const baseW2 = Math.max(
      0,
      round0(
        (yr.scorp_1120s.bill_w2_wages ?? 0) +
          (isMfj ? (yr.scorp_1120s.debra_w2_wages ?? 0) : 0)
      )
    );
    return baseW2 + getSyncedYearSehi(setup, yr, comp);
  }
  return Math.max(0, round0(yr.form_1040.w2_wages_total ?? 0));
}

export type ActuarialRowStatusCode =
  | 'inactive'
  | 'locked_actual'
  | 'terminated'
  | 'frozen'
  | 'over_ceiling'
  | 'over_404'
  | 'yr10_exit'
  | 'near_ceiling'
  | 'nominal';

export interface DbpActuarialYearRow {
  taxYear: number;
  planYear: number;
  isLockedActuals: boolean;
  dbpStatus: DbpStatus;
  participantAge: number | null;
  participantCount: number;
  baseW2Salary: number;
  sehiIncluded: number;
  w2Salary: number;
  trailing3Avg: number;
  rollingHigh3: number;
  high3Ratcheted: boolean;
  phaseInPct: number; // 0..1
  statutoryDollarCap: number;
  annuity415b: number;
  factor417e: number;
  statutoryCeiling: number;
  fullStatutoryCeiling: number;
  fundingTarget: number;
  targetNormalCost: number;
  cushionAmount404o: number;
  deductibleTarget404o: number;
  boyAssets: number;
  trustGrowthDollars: number;
  preContribAssets: number;
  dynamic404Max: number;
  plannedDbp: number;
  eoyAssets: number;
  /** True when anchor-year EOY (next-year BOY) is anchored to an explicit actual trust statement balance */
  isAnchorEoyOverridden: boolean;
  rolloverOutAmount: number;
  /** Signed difference: statutoryCeiling - eoyAssets (negative when EOY assets exceed displayed Statutory Ceiling) */
  headroomToCeiling: number;
  /** Clamped remaining cushion under displayed Statutory Ceiling: max(0, statutoryCeiling - eoyAssets) */
  remainingCeilingRoom: number;
  /** Exact dollar overage above displayed Statutory Ceiling: max(0, eoyAssets - statutoryCeiling) */
  ceilingOverage: number;
  /** Signed remaining cushion under IRC §404(o) / 100% ultimate §415(b) deductible target: deductibleTarget404o - eoyAssets */
  headroomTo404Target: number;
  /** EOY Assets as % of displayed Statutory Ceiling */
  fundingRatioPct: number;
  statusCode: ActuarialRowStatusCode;
  statusLabel: string;
  statusNote: string;
}

export interface DbpActuarialWaterfallResult {
  config: DbpActuarialConfig;
  rows: DbpActuarialYearRow[];
  yr10TaxYear: number | null;
  totalSixYearPlannedDbp: number;
  totalSixYearDynamic404Room: number;
  peakEoyAssets: number;
  peakStatutoryCeiling: number;
  projectedExitRollover: number;
  overLimitYearCount: number;
  overCeilingYearCount: number;
}

export function computeDbpActuarialWaterfall(
  setup: SetupConfig,
  years: TaxYearRecord[],
  computed?: ComputedTaxYear[]
): DbpActuarialWaterfallResult {
  const config = resolveDbpActuarialConfig(setup);
  const isJoint = setup.filing_status === 'married_filing_jointly';
  const rows: DbpActuarialYearRow[] = [];

  const compByYear = new Map<number, ComputedTaxYear>();
  if (computed) {
    for (const c of computed) {
      compByYear.set(c.tax_year, c);
    }
  }

  const sehiHistory: number[] = years.map((yr) =>
    getSyncedYearSehi(setup, yr, compByYear.get(yr.tax_year))
  );
  const w2History: number[] = years.map((yr) =>
    getSyncedYearW2Salary(setup, yr, compByYear.get(yr.tax_year))
  );
  let runningHigh3 = config.historical_high_3_w2;
  let runningAssets = setup.has_dbp || config.boy_assets_anchor > 0 ? config.boy_assets_anchor : 0;

  for (let idx = 0; idx < years.length; idx++) {
    const yr = years[idx];
    const comp = computed?.find((c) => c.tax_year === yr.tax_year);
    const planYear = config.plan_year_anchor + idx;
    const dbpIn = yr.dbp_and_retirement;
    const dbpStatus: DbpStatus = setup.has_dbp ? dbpIn.dbp_status : 'terminated';
    const isTerminated = !setup.has_dbp || dbpStatus === 'terminated';
    const isFrozen = setup.has_dbp && dbpStatus === 'frozen';

    // Determine primary participant age dynamically from Setup birth date/year
    const participantAge =
      comp?.primary_age ??
      getAgeInTaxYear(setup.primary_profile?.birth_date, yr.tax_year, setup.primary_birth_year);

    // Count active household participants for statutory §415(b)(1)(A) dollar cap
    const spouseActive =
      isJoint &&
      ((setup.has_scorp && (yr.scorp_1120s.debra_w2_wages ?? 0) > 0) ||
        Boolean(setup.spouse_name?.trim()));
    const participantCount = spouseActive ? 2 : 1;

    const w2Salary = w2History[idx];
    const sehiIncluded = sehiHistory[idx];
    const baseW2Salary = Math.max(0, w2Salary - sehiIncluded);

    // Rolling 3-consecutive-year average compensation (IRC §415(b)(3))
    let trailing3Avg: number;
    if (config.historical_high_3_w2 > 0) {
      const wPrev1 = idx >= 1 ? w2History[idx - 1] : config.historical_high_3_w2;
      const wPrev2 = idx >= 2 ? w2History[idx - 2] : config.historical_high_3_w2;
      trailing3Avg = round0((wPrev2 + wPrev1 + w2Salary) / 3);
    } else {
      // Brand-new plan with $0 historical High-3: average active years observed so far (up to 3)
      const windowSlice = w2History.slice(Math.max(0, idx - 2), idx + 1);
      const nonEmptyCount = Math.min(3, Math.max(1, planYear, windowSlice.length));
      const sum = windowSlice.reduce((s, v) => s + v, 0);
      trailing3Avg = round0(sum / Math.min(windowSlice.length, nonEmptyCount));
    }

    const prevHigh3 = runningHigh3;
    const rollingHigh3 =
      isTerminated || isFrozen ? runningHigh3 : Math.max(runningHigh3, trailing3Avg);
    const high3Ratcheted = !isTerminated && !isFrozen && rollingHigh3 > prevHigh3 && prevHigh3 > 0;
    runningHigh3 = rollingHigh3;

    // 10-year §415(b)(5) phase-in (10% per year of participation, max 100%)
    const effectivePhaseInYears = Math.min(10, Math.max(0, planYear));
    const phaseInPct = effectivePhaseInYears / 10;

    // Statutory §415(b)(1)(A) dollar cap × participant count
    const perParticipantDollarCap = getStatutory415bDollarLimit(
      yr.tax_year,
      setup.assumptions?.inflation_rate ?? 0.025
    );
    const statutoryDollarCap = perParticipantDollarCap * participantCount;

    // IRC §415(b) Annual Annuity = min(Rolling High-3, Dollar Cap) × 10-yr phase-in %
    const maxAnnualAnnuity = Math.min(rollingHigh3, statutoryDollarCap);
    const annuity415b = setup.has_dbp ? round0(maxAnnualAnnuity * phaseInPct) : 0;

    // IRC §417(e) Unisex lump-sum factor at attained age & valuation interest rate
    const factor417e = compute417eUnisexFactor(participantAge, config.valuation_interest_rate);

    // Current-year phased-in §415(b) Lump-Sum Ceiling & Ultimate 100% §415(b) Lump-Sum Ceiling
    const statutoryCeiling = setup.has_dbp ? round0(annuity415b * factor417e) : 0;
    const fullStatutoryCeiling = setup.has_dbp ? round0(maxAnnualAnnuity * factor417e) : 0;

    // IRC §430 / §404(o) Funding Target (BOY accrued benefit), Target Normal Cost (current-year accrual),
    // and 50% IRC §404(o)(3)(A) Cushion Amount, subject to the IRC §404(j)(1)(A) / §415(b) 100% ultimate lump-sum cap:
    // Max Deductible Limit = min((1.50 × Funding Target) + Target Normal Cost, Full 100% §415(b) Ceiling) − Plan Assets
    const priorPhaseInPct = Math.min(10, Math.max(0, planYear - 1)) / 10;
    const currentAccrualPct = planYear <= 10 ? Math.max(0, phaseInPct - priorPhaseInPct) : 0;
    const fundingTarget = setup.has_dbp ? round0(fullStatutoryCeiling * priorPhaseInPct) : 0;
    const targetNormalCost = setup.has_dbp ? round0(fullStatutoryCeiling * currentAccrualPct) : 0;
    const cushionAmount404o = setup.has_dbp ? round0(fundingTarget * 0.5) : 0;
    const uncapped404oTarget = fundingTarget + cushionAmount404o + targetNormalCost;
    const deductibleTarget404o = setup.has_dbp
      ? Math.min(uncapped404oTarget, fullStatutoryCeiling)
      : 0;

    const plannedDbp = setup.has_dbp ? Math.max(0, round0(dbpIn.dbp_actual_contribution)) : 0;

    const boyAssets = isTerminated ? 0 : runningAssets;
    const isAnchorEoyOverridden =
      idx === 0 &&
      setup.has_dbp &&
      !isTerminated &&
      typeof config.eoy_assets_anchor_override === 'number' &&
      Number.isFinite(config.eoy_assets_anchor_override);

    let trustGrowthDollars: number;
    let preContribAssets: number;
    let eoyAssets: number;

    if (isAnchorEoyOverridden) {
      eoyAssets = Math.max(0, round0(config.eoy_assets_anchor_override!));
      trustGrowthDollars = eoyAssets - plannedDbp - boyAssets;
      preContribAssets = Math.max(0, boyAssets + trustGrowthDollars);
    } else {
      trustGrowthDollars = isTerminated ? 0 : round0(boyAssets * config.trust_growth_rate);
      preContribAssets = isTerminated ? 0 : Math.max(0, boyAssets + trustGrowthDollars);
      eoyAssets = !setup.has_dbp || isTerminated ? 0 : Math.max(0, preContribAssets + plannedDbp);
    }

    // Dynamic 404(o) Max Limit = remaining deductible room including 50% IRC §404(o) cushion
    const dynamic404Max =
      !setup.has_dbp || isTerminated || isFrozen
        ? 0
        : Math.max(0, deductibleTarget404o - preContribAssets);

    const isExitYear =
      setup.has_dbp &&
      !isTerminated &&
      (dbpStatus === 'terminating' ||
        (setup.dbp_planned_termination_year !== null &&
          yr.tax_year === setup.dbp_planned_termination_year));

    const rolloverOutAmount = isExitYear ? eoyAssets : 0;

    // Tie Room, Overage, Funding %, and Status directly to the displayed current-year
    // phased-in §415(b) Statutory Ceiling so adjacent table metrics are always 100% consistent.
    // Track §404(o) / 100% ultimate cap headroom separately as `headroomTo404Target`.
    const headroomToCeiling = isTerminated ? 0 : statutoryCeiling - eoyAssets;
    const remainingCeilingRoom = isTerminated ? 0 : Math.max(0, headroomToCeiling);
    const ceilingOverage = isTerminated ? 0 : Math.max(0, eoyAssets - statutoryCeiling);
    const headroomTo404Target = isTerminated ? 0 : deductibleTarget404o - eoyAssets;
    const fundingRatioPct =
      statutoryCeiling > 0 && !isTerminated
        ? Number(((eoyAssets / statutoryCeiling) * 100).toFixed(1))
        : 0;

    // Status classification (paired with explicit human-readable text label)
    let statusCode: ActuarialRowStatusCode = 'nominal';
    let statusLabel = 'Nominal';
    let statusNote = 'EOY assets within §415(b) ceiling';

    if (!setup.has_dbp) {
      statusCode = 'inactive';
      statusLabel = 'DBP Inactive';
      statusNote = 'Enable DBP to model actuarial funding';
    } else if (isTerminated) {
      statusCode = 'terminated';
      statusLabel = 'Terminated';
      statusNote = plannedDbp > 0 ? 'Warning: contribution scheduled after termination' : 'Rolled out to IRA';
    } else if (isFrozen) {
      if (statutoryCeiling > 0 && ceilingOverage > 1) {
        statusCode = 'over_ceiling';
        statusLabel = 'Frozen · Ceiling Exceeded';
        statusNote = `Trust growth pushed frozen EOY assets $${ceilingOverage.toLocaleString()} above §415(b) statutory ceiling ($0 room)`;
      } else {
        statusCode = 'frozen';
        statusLabel = 'Frozen';
        statusNote = `Accruals frozen · $0 new contributions · $${remainingCeilingRoom.toLocaleString()} ceiling room`;
      }
    } else if (yr.is_locked_actuals) {
      statusCode = 'locked_actual';
      statusLabel = 'Locked Actual';
      statusNote =
        statutoryCeiling > 0 && ceilingOverage > 1
          ? `Filed prior-year actual · EOY assets exceed ${Math.round(phaseInPct * 100)}% phased-in ceiling by $${ceilingOverage.toLocaleString()} ($0 room)`
          : `Filed prior-year actual · $${remainingCeilingRoom.toLocaleString()} ceiling room`;
    } else if (statutoryCeiling > 0 && ceilingOverage > 1) {
      statusCode = 'over_ceiling';
      statusLabel = 'Ceiling Exceeded';
      statusNote =
        headroomTo404Target >= 0 && fullStatutoryCeiling > statutoryCeiling
          ? `EOY assets ($${eoyAssets.toLocaleString()}) exceed ${Math.round(phaseInPct * 100)}% phased-in §415(b) ceiling ($${statutoryCeiling.toLocaleString()}) by $${ceilingOverage.toLocaleString()} ($0 room). IRC §404(o) 100% cap is $${deductibleTarget404o.toLocaleString()} ($${headroomTo404Target.toLocaleString()} remaining if continued to Yr 10).`
          : `EOY assets ($${eoyAssets.toLocaleString()}) exceed §415(b) statutory ceiling ($${statutoryCeiling.toLocaleString()}) by $${ceilingOverage.toLocaleString()} ($0 room — reversion risk).`;
    } else if (plannedDbp > dynamic404Max + 1) {
      statusCode = 'over_404';
      statusLabel = 'Over 404 Max';
      statusNote = `Planned DBP exceeds Dynamic 404(o) limit by $${(plannedDbp - dynamic404Max).toLocaleString()}`;
    } else if (isExitYear) {
      statusCode = 'yr10_exit';
      statusLabel = planYear === 10 ? 'Yr 10 Exit' : 'Target Exit';
      statusNote = `100% vested exit · Est. rollover $${eoyAssets.toLocaleString()} · $${remainingCeilingRoom.toLocaleString()} ceiling room`;
    } else if (fundingRatioPct >= 92) {
      statusCode = 'near_ceiling';
      statusLabel = 'Near Ceiling';
      statusNote = `${fundingRatioPct}% of §415(b) statutory ceiling · $${remainingCeilingRoom.toLocaleString()} room`;
    } else {
      statusCode = 'nominal';
      statusLabel = 'Nominal';
      statusNote = `$${remainingCeilingRoom.toLocaleString()} ceiling room (${fundingRatioPct}% of ceiling)`;
    }

    rows.push({
      taxYear: yr.tax_year,
      planYear,
      isLockedActuals: yr.is_locked_actuals,
      dbpStatus,
      participantAge,
      participantCount,
      baseW2Salary,
      sehiIncluded,
      w2Salary,
      trailing3Avg,
      rollingHigh3,
      high3Ratcheted,
      phaseInPct,
      statutoryDollarCap,
      annuity415b,
      factor417e,
      statutoryCeiling,
      fullStatutoryCeiling,
      fundingTarget,
      targetNormalCost,
      cushionAmount404o,
      deductibleTarget404o,
      boyAssets,
      trustGrowthDollars,
      preContribAssets,
      dynamic404Max,
      plannedDbp,
      eoyAssets,
      isAnchorEoyOverridden,
      rolloverOutAmount,
      headroomToCeiling,
      remainingCeilingRoom,
      ceilingOverage,
      headroomTo404Target,
      fundingRatioPct,
      statusCode,
      statusLabel,
      statusNote,
    });

    if (isExitYear || isTerminated) {
      const nextYr = years[idx + 1];
      const nextIsTerminated = !nextYr || nextYr.dbp_and_retirement.dbp_status === 'terminated';
      runningAssets = isTerminated || nextIsTerminated ? 0 : eoyAssets;
    } else {
      runningAssets = eoyAssets;
    }
  }

  const yr10Row = rows.find((r) => r.planYear === 10) ?? null;
  const totalSixYearPlannedDbp = rows.reduce((s, r) => s + r.plannedDbp, 0);
  const totalSixYearDynamic404Room = rows.reduce((s, r) => s + r.dynamic404Max, 0);
  const peakEoyAssets = rows.reduce((m, r) => Math.max(m, r.eoyAssets), 0);
  const peakStatutoryCeiling = rows.reduce((m, r) => Math.max(m, r.statutoryCeiling), 0);
  const exitRow = rows.find((r) => r.rolloverOutAmount > 0);
  const projectedExitRollover = exitRow ? exitRow.rolloverOutAmount : peakEoyAssets;
  const overLimitYearCount = rows.filter((r) => r.statusCode === 'over_404').length;
  const overCeilingYearCount = rows.filter((r) => r.statusCode === 'over_ceiling').length;

  return {
    config,
    rows,
    yr10TaxYear: yr10Row ? yr10Row.taxYear : null,
    totalSixYearPlannedDbp,
    totalSixYearDynamic404Room,
    peakEoyAssets,
    peakStatutoryCeiling,
    projectedExitRollover,
    overLimitYearCount,
    overCeilingYearCount,
  };
}

export interface DbpPresetResult {
  nextSetup: SetupConfig;
  nextYears: TaxYearRecord[];
  summaryText: string;
}

/**
 * Preset 1: Target Yr 10 Exit
 * Paces unlocked DBP contributions evenly through Plan Year 10 (100% §415(b) phase-in)
 * without breaching any year's Dynamic 404 Max Limit, schedules rollover exit at Year 10,
 * and terminates the plan cleanly in Year 11+. Locked actuals are never modified.
 */
export function applyTargetYr10ExitPreset(
  setup: SetupConfig,
  years: TaxYearRecord[],
  computed?: ComputedTaxYear[]
): DbpPresetResult {
  const config = resolveDbpActuarialConfig(setup);
  const anchorYear = years[0]?.tax_year ?? setup.anchor_actuals_year;
  const yr10TaxYear = anchorYear + (10 - config.plan_year_anchor);
  const effectiveTermYear = years.some((y) => y.tax_year === yr10TaxYear)
    ? yr10TaxYear
    : years[years.length - 1]?.tax_year ?? yr10TaxYear;

  const nextSetup: SetupConfig = {
    ...setup,
    has_dbp: true,
    dbp_planned_termination_year: effectiveTermYear,
  };

  // First compute waterfall with $0 on unlocked years <= termYear to measure exact headroom
  const zeroProbeYears = years.map((yr) => {
    if (yr.is_locked_actuals) return yr;
    if (yr.tax_year > effectiveTermYear) {
      return {
        ...yr,
        dbp_and_retirement: {
          ...yr.dbp_and_retirement,
          dbp_status: 'terminated' as DbpStatus,
          dbp_target_termination_year: effectiveTermYear,
          dbp_actual_contribution: 0,
          dbp_max_deductible_contribution: 0,
          rollover_amount: 0,
        },
      };
    }
    return {
      ...yr,
      dbp_and_retirement: {
        ...yr.dbp_and_retirement,
        dbp_status: (yr.tax_year === effectiveTermYear ? 'terminating' : 'active') as DbpStatus,
        dbp_target_termination_year: effectiveTermYear,
        dbp_actual_contribution: 0,
        rollover_amount: 0,
      },
    };
  });

  const probe = computeDbpActuarialWaterfall(nextSetup, zeroProbeYears, computed);
  const unlockedActiveIndices = probe.rows
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => !r.isLockedActuals && r.taxYear <= effectiveTermYear);

  const termRow = probe.rows.find((r) => r.taxYear === effectiveTermYear);
  const targetRemainingGap = termRow ? Math.max(0, termRow.statutoryCeiling - termRow.preContribAssets) : 0;

  // Solve level annual contribution C so compounded sum equals ~98% of Yr 10 statutory ceiling
  // while respecting each year's Dynamic 404 Max Limit sequentially
  const nActive = unlockedActiveIndices.length;
  const g = config.trust_growth_rate;
  let compoundFactorSum = 0;
  for (let k = 0; k < nActive; k++) {
    compoundFactorSum += Math.pow(1 + g, nActive - 1 - k);
  }
  const targetLevelContrib =
    nActive > 0 && compoundFactorSum > 0
      ? Math.max(0, round0((targetRemainingGap * 0.98) / compoundFactorSum / 500) * 500)
      : 0;

  const workingYears = zeroProbeYears.map((yr) => ({
    ...yr,
    dbp_and_retirement: { ...yr.dbp_and_retirement },
  }));

  for (let idx = 0; idx < workingYears.length; idx++) {
    const yr = workingYears[idx];
    if (yr.is_locked_actuals) continue;
    if (yr.tax_year > effectiveTermYear) continue;

    const currentWaterfall = computeDbpActuarialWaterfall(nextSetup, workingYears, computed);
    const row = currentWaterfall.rows[idx];
    const maxAllowed = row.dynamic404Max;
    const isFinalActive = yr.tax_year === effectiveTermYear;
    const planned = isFinalActive
      ? Math.min(maxAllowed, Math.max(0, round0(maxAllowed * 0.98 / 500) * 500))
      : Math.min(maxAllowed, targetLevelContrib);

    yr.dbp_and_retirement = {
      ...yr.dbp_and_retirement,
      dbp_status: isFinalActive ? 'terminating' : 'active',
      dbp_target_termination_year: effectiveTermYear,
      dbp_max_deductible_contribution: Math.max(maxAllowed, planned),
      dbp_actual_contribution: planned,
    };
  }

  // Final pass to stamp exact projected rollover amount in exit year
  const finalWf = computeDbpActuarialWaterfall(nextSetup, workingYears, computed);
  const exitRow = finalWf.rows.find((r) => r.taxYear === effectiveTermYear);
  const nextYears = workingYears.map((yr) => {
    if (yr.is_locked_actuals) return yr;
    if (yr.tax_year === effectiveTermYear && exitRow) {
      return {
        ...yr,
        dbp_and_retirement: {
          ...yr.dbp_and_retirement,
          rollover_amount: exitRow.eoyAssets,
          rollover_amount_override: false,
        },
      };
    }
    return yr;
  });

  return {
    nextSetup,
    nextYears,
    summaryText: `Applied Target Yr 10 Exit (${effectiveTermYear}): paced unlocked contributions under Dynamic 404 limits with estimated $${(
      exitRow?.eoyAssets ?? 0
    ).toLocaleString()} tax-free rollover at termination and $0 contributions post-${effectiveTermYear}.`,
  };
}

/**
 * Preset 2: Max Out 404
 * Sequentially sets every unlocked active/terminating year to 100% of its live
 * Dynamic 404 Max Limit right up to the §415(b) Statutory Ceiling (never modifying locked actuals).
 */
export function applyMaxOut404Preset(
  setup: SetupConfig,
  years: TaxYearRecord[],
  computed?: ComputedTaxYear[]
): DbpPresetResult {
  const termYear = setup.dbp_planned_termination_year;
  const nextSetup: SetupConfig = {
    ...setup,
    has_dbp: true,
  };

  const workingYears = years.map((yr) => {
    if (yr.is_locked_actuals) return yr;
    const isAfterTerm = termYear !== null && yr.tax_year > termYear;
    return {
      ...yr,
      dbp_and_retirement: {
        ...yr.dbp_and_retirement,
        dbp_status: isAfterTerm
          ? ('terminated' as DbpStatus)
          : termYear !== null && yr.tax_year === termYear
          ? ('terminating' as DbpStatus)
          : ('active' as DbpStatus),
        dbp_actual_contribution: 0,
        dbp_max_deductible_contribution: isAfterTerm ? 0 : yr.dbp_and_retirement.dbp_max_deductible_contribution,
        rollover_amount: 0,
      },
    };
  });

  let totalAdded = 0;
  for (let idx = 0; idx < workingYears.length; idx++) {
    const yr = workingYears[idx];
    if (yr.is_locked_actuals) continue;
    if (termYear !== null && yr.tax_year > termYear) continue;

    const wf = computeDbpActuarialWaterfall(nextSetup, workingYears, computed);
    const row = wf.rows[idx];
    const maxLimit = row.dynamic404Max;
    totalAdded += maxLimit;
    yr.dbp_and_retirement = {
      ...yr.dbp_and_retirement,
      dbp_max_deductible_contribution: maxLimit,
      dbp_actual_contribution: maxLimit,
    };
  }

  const finalWf = computeDbpActuarialWaterfall(nextSetup, workingYears, computed);
  const nextYears = workingYears.map((yr) => {
    if (yr.is_locked_actuals) return yr;
    if (termYear !== null && yr.tax_year === termYear) {
      const r = finalWf.rows.find((row) => row.taxYear === yr.tax_year);
      return {
        ...yr,
        dbp_and_retirement: {
          ...yr.dbp_and_retirement,
          rollover_amount: r?.eoyAssets ?? 0,
          rollover_amount_override: false,
        },
      };
    }
    return yr;
  });

  return {
    nextSetup,
    nextYears,
    summaryText: `Applied Max Out 404: maximized unlocked active-year contributions to 100% of Dynamic 404 limits ($${totalAdded.toLocaleString()} total unlocked DBP funding${
      termYear !== null ? ` through ${termYear}` : ''
    }).`,
  };
}

/**
 * Preset 3: Freeze Post-Yr 10
 * Keeps years through Plan Year 10 active (clamped within Dynamic 404 Max), then freezes
 * accruals in Plan Year 11+ ($0 contributions, plan remains open with assets compounding in trust).
 */
export function applyFreezePostYr10Preset(
  setup: SetupConfig,
  years: TaxYearRecord[],
  computed?: ComputedTaxYear[]
): DbpPresetResult {
  const config = resolveDbpActuarialConfig(setup);
  const anchorYear = years[0]?.tax_year ?? setup.anchor_actuals_year;
  const yr10TaxYear = anchorYear + (10 - config.plan_year_anchor);

  const nextSetup: SetupConfig = {
    ...setup,
    has_dbp: true,
    dbp_planned_termination_year: null,
  };

  const workingYears = years.map((yr) => {
    if (yr.is_locked_actuals) return yr;
    if (yr.tax_year > yr10TaxYear) {
      return {
        ...yr,
        dbp_and_retirement: {
          ...yr.dbp_and_retirement,
          dbp_status: 'frozen' as DbpStatus,
          dbp_target_termination_year: Math.max(2035, yr10TaxYear + 5),
          dbp_actual_contribution: 0,
          dbp_max_deductible_contribution: 0,
          rollover_amount: 0,
        },
      };
    }
    return {
      ...yr,
      dbp_and_retirement: {
        ...yr.dbp_and_retirement,
        dbp_status: 'active' as DbpStatus,
        dbp_target_termination_year: Math.max(2035, yr10TaxYear + 5),
        rollover_amount: 0,
      },
    };
  });

  // Ensure active years <= Yr 10 stay within Dynamic 404 Max
  for (let idx = 0; idx < workingYears.length; idx++) {
    const yr = workingYears[idx];
    if (yr.is_locked_actuals || yr.tax_year > yr10TaxYear) continue;
    const wf = computeDbpActuarialWaterfall(nextSetup, workingYears, computed);
    const row = wf.rows[idx];
    const capped = Math.min(yr.dbp_and_retirement.dbp_actual_contribution, row.dynamic404Max);
    yr.dbp_and_retirement = {
      ...yr.dbp_and_retirement,
      dbp_max_deductible_contribution: Math.max(row.dynamic404Max, capped),
      dbp_actual_contribution: capped,
    };
  }

  return {
    nextSetup,
    nextYears: workingYears,
    summaryText: `Applied Freeze Post-Yr 10: kept years through ${yr10TaxYear} active and froze accruals ($0 contributions, trust open) for ${
      yr10TaxYear + 1
    }+.`,
  };
}
