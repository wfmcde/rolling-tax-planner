import sampleBaseline from '../../data/sample-baseline.json';
import type {
  DbpStatus,
  PlannerState,
  ResidencyStatus,
  SetupConfig,
  StateFilingInputs,
  TaxYearRecord,
} from '../types/tax';
import {
  DEFAULT_SS_COLA_2027_RATE,
  DEFAULT_SS_COLA_FORWARD_RATE,
  createDefaultPersonProfile,
  parseBirthDate,
  syncPersonSsProfileFromYears,
} from '../utils/personTax';
import {
  ALL_SCHEDULE_ITEM_IDS,
  sanitizeHiddenItemIds,
} from './scheduleCatalog';
import {
  createInitialPnlBalanceSheetState,
  normalizePnlBalanceSheetState,
} from './pnlBalanceSheet';
import {
  DEFAULT_IRMAA_GROWTH_RATE,
  computeFormulaIrmaaStartingThreshold,
  sanitizeIrmaaThresholdOverrides,
} from './irmaa';
import { resolvePlanningGoals } from './planningGoals';
import {
  DEFAULT_PROFILE_SEED,
  createDefaultSeedWorkDayLog,
  getDefaultSeedLeverDispositionsForYear,
  isDefaultSeedSetup,
} from '../data/profiles';
import { sanitizeLeverDispositions } from './taxReductionLevers';
import { sanitizeStateWorkDayLogConfig } from './stateWorkDays';
import { calculateSixYearPlan } from './taxEngine';
import { computeDbpActuarialWaterfall } from './dbpActuarial';
import {
  applySetupApportionmentToYear,
  getActiveBusinessStates,
  normalizeStateApportionmentConfig,
  resolveStateApportionmentForYear,
} from '../utils/setupHelpers';

function round0(n: number): number {
  return Math.round(n);
}

export const DEFAULT_FORECAST_LENGTH = 7;

/**
 * Generates a single forecast year derived from the prior year record
 * using Module 3 §2 projection rules (growth assumptions + scheduled DBP/residency events).
 */
export function projectNextYear(
  prior: TaxYearRecord,
  nextTaxYear: number,
  setup: SetupConfig
): TaxYearRecord {
  const {
    revenue_growth_rate,
    wage_growth_rate,
    investment_growth_rate,
    inflation_rate,
    medicare_inflation_rate,
  } = setup.assumptions;
  const medRate = medicare_inflation_rate ?? 0.055;

  const priorTotalRevenue = Math.max(
    0,
    prior.scorp_1120s.ca_revenue + prior.scorp_1120s.az_revenue
  );
  const nextRevenue = round0(priorTotalRevenue * (1 + revenue_growth_rate));
  const resolvedSplit = resolveStateApportionmentForYear(setup, nextTaxYear);
  const hasDynamicSplit = resolvedSplit.activeStates.length > 0;
  const nextCaRevenue = hasDynamicSplit
    ? resolvedSplit.hasSecondary
      ? round0(nextRevenue * resolvedSplit.primaryRatio)
      : nextRevenue
    : round0(prior.scorp_1120s.ca_revenue * (1 + revenue_growth_rate));
  const nextAzRevenue = hasDynamicSplit
    ? resolvedSplit.hasSecondary
      ? Math.max(0, nextRevenue - nextCaRevenue)
      : 0
    : round0(prior.scorp_1120s.az_revenue * (1 + revenue_growth_rate));
  const nextCaApp = hasDynamicSplit
    ? resolvedSplit.primaryRatio
    : nextRevenue > 0
    ? nextCaRevenue / nextRevenue
    : 0;
  const nextAzApp = hasDynamicSplit
    ? resolvedSplit.secondaryRatio
    : nextRevenue > 0
    ? nextAzRevenue / nextRevenue
    : 0;
  const opexScalingMode = setup.assumptions.opex_scaling_mode ?? 'fixed_inflation';
  const clampedExpenseRatio = Math.min(
    1,
    Math.max(
      0,
      typeof setup.assumptions.expense_ratio === 'number' &&
        Number.isFinite(setup.assumptions.expense_ratio)
        ? setup.assumptions.expense_ratio
        : 0.2
    )
  );
  const nextOpEx =
    nextTaxYear > setup.current_tax_year && opexScalingMode === 'revenue_proportional'
      ? round0(nextRevenue * clampedExpenseRatio)
      : round0(prior.scorp_1120s.operating_expenses);
  const nextDebraW2 = round0(prior.scorp_1120s.debra_w2_wages * (1 + wage_growth_rate));
  const nextBillW2 = round0(prior.scorp_1120s.bill_w2_wages * (1 + wage_growth_rate));
  const nextOfficerW2 = nextDebraW2 + nextBillW2;

  // When transitioning from a locked actuals year with excess draws, reset forecast draws to ~85% of K-1 profit
  const baseDrawsForProjection =
    prior.is_locked_actuals &&
    prior.form_1040.schedule_k1_ordinary_income > 0 &&
    prior.scorp_1120s.scorp_distributions_total > prior.form_1040.schedule_k1_ordinary_income
      ? round0(Math.max(0, prior.form_1040.schedule_k1_ordinary_income) * 0.85)
      : prior.scorp_1120s.scorp_distributions_total;
  const nextDistributions = round0(baseDrawsForProjection * (1 + revenue_growth_rate * 0.8));

  // DBP lifecycle transition based on Setup dbp_planned_termination_year (null means "None")
  const targetTerm = setup.dbp_planned_termination_year;
  const isDefaultSeed = isDefaultSeedSetup(setup);
  let nextDbpStatus: DbpStatus = prior.dbp_and_retirement.dbp_status;
  let nextDbpContrib = prior.dbp_and_retirement.dbp_actual_contribution;
  let nextRollover = 0;

  if (setup.has_dbp) {
    if (targetTerm === null || nextTaxYear < targetTerm) {
      nextDbpStatus = 'active';
      const baseContrib = Math.max(0, prior.dbp_and_retirement.dbp_actual_contribution);
      const baseMax = Math.max(
        baseContrib,
        prior.dbp_and_retirement.dbp_max_deductible_contribution
      );
      nextDbpContrib =
        baseContrib > 0
          ? round0(Math.min(baseMax * (1 + inflation_rate), baseContrib * (1 + inflation_rate)))
          : 0;
    } else if (nextTaxYear === targetTerm) {
      nextDbpStatus = 'terminating';
      const baseContrib = Math.max(0, prior.dbp_and_retirement.dbp_actual_contribution);
      nextDbpContrib = round0(baseContrib * 0.5);
      nextRollover =
        prior.dbp_and_retirement.rollover_amount > 0
          ? prior.dbp_and_retirement.rollover_amount
          : isDefaultSeed
          ? DEFAULT_PROFILE_SEED.default_dbp_rollover_estimate
          : 0;
    } else {
      nextDbpStatus = 'terminated';
      nextDbpContrib = 0;
      nextRollover = 0;
    }
  } else {
    nextDbpStatus = 'terminated';
    nextDbpContrib = 0;
  }

  // State filings & residency schedule:
  const primaryStateCode = (setup.home_state || '').trim().toUpperCase();
  const secondaryStateCode = (setup.secondary_state || '').trim().toUpperCase();
  const nextStates: StateFilingInputs[] = [];
  const seedMove = DEFAULT_PROFILE_SEED.default_residency_transition;
  const priorFromSeed = isDefaultSeed
    ? prior.state_filings.find((s) => s.state_code === seedMove.from_state)
    : undefined;
  const priorSecondarySeed = isDefaultSeed
    ? prior.state_filings.find((s) => s.state_code === seedMove.secondary_state)
    : undefined;

  if (
    isDefaultSeed &&
    setup.residency_change_active &&
    priorFromSeed &&
    nextTaxYear === seedMove.move_year
  ) {
    nextStates.push(
      {
        state_code: seedMove.from_state,
        residency_status: 'part_year_resident',
        residency_start_date: `${seedMove.move_year}-01-01`,
        residency_end_date: seedMove.depart_date,
        residency_day_or_income_ratio: Number(seedMove.from_day_ratio.toFixed(6)),
        state_return_type: seedMove.part_year_from_label,
        state_apportionment_factor: nextCaApp,
        state_pte_elected: setup.has_pte && Boolean(priorFromSeed.state_pte_elected),
        other_state_credits_claimed: 0,
        state_tax_withholding_and_estimates: 0,
      },
      {
        state_code: seedMove.to_state,
        residency_status: 'part_year_resident',
        residency_start_date: seedMove.arrive_date,
        residency_end_date: `${seedMove.move_year}-12-31`,
        residency_day_or_income_ratio: Number(seedMove.to_day_ratio.toFixed(6)),
        state_return_type: seedMove.part_year_to_label,
        state_apportionment_factor: 0,
        state_pte_elected: false,
        other_state_credits_claimed: 0,
        state_tax_withholding_and_estimates: 0,
      },
      ...(priorSecondarySeed
        ? [
            {
              state_code: seedMove.secondary_state,
              residency_status: 'non_resident' as const,
              residency_start_date: `${seedMove.move_year}-01-01`,
              residency_end_date: `${seedMove.move_year}-12-31`,
              residency_day_or_income_ratio: 0,
              state_return_type: seedMove.secondary_non_resident_label,
              state_apportionment_factor: nextAzApp,
              state_pte_elected: setup.has_pte && Boolean(priorSecondarySeed.state_pte_elected),
              other_state_credits_claimed: 0,
              state_tax_withholding_and_estimates: 0,
            },
          ]
        : [])
    );
  } else if (
    isDefaultSeed &&
    setup.residency_change_active &&
    priorFromSeed &&
    nextTaxYear > seedMove.move_year
  ) {
    nextStates.push(
      {
        state_code: seedMove.to_state,
        residency_status: 'resident',
        residency_start_date: `${nextTaxYear}-01-01`,
        residency_end_date: `${nextTaxYear}-12-31`,
        residency_day_or_income_ratio: 1.0,
        state_return_type: seedMove.post_move_to_label,
        state_apportionment_factor: 0,
        state_pte_elected: false,
        other_state_credits_claimed: 0,
        state_tax_withholding_and_estimates: 0,
      },
      {
        state_code: seedMove.from_state,
        residency_status: 'non_resident',
        residency_start_date: `${nextTaxYear}-01-01`,
        residency_end_date: `${nextTaxYear}-12-31`,
        residency_day_or_income_ratio: 0,
        state_return_type: seedMove.post_move_from_label,
        state_apportionment_factor: nextCaApp,
        state_pte_elected: setup.has_pte && Boolean(priorFromSeed.state_pte_elected),
        other_state_credits_claimed: 0,
        state_tax_withholding_and_estimates: 0,
      },
      ...(priorSecondarySeed
        ? [
            {
              state_code: seedMove.secondary_state,
              residency_status: 'non_resident' as const,
              residency_start_date: `${nextTaxYear}-01-01`,
              residency_end_date: `${nextTaxYear}-12-31`,
              residency_day_or_income_ratio: 0,
              state_return_type: seedMove.secondary_non_resident_label,
              state_apportionment_factor: nextAzApp,
              state_pte_elected: setup.has_pte && Boolean(priorSecondarySeed.state_pte_elected),
              other_state_credits_claimed: 0,
              state_tax_withholding_and_estimates: 0,
            },
          ]
        : [])
    );
  } else {
    for (const sf of prior.state_filings) {
      const appFactor = Object.prototype.hasOwnProperty.call(resolvedSplit.split, sf.state_code)
        ? (resolvedSplit.split[sf.state_code] ?? 0) / 100
        : primaryStateCode && sf.state_code === primaryStateCode
        ? nextCaApp
        : secondaryStateCode && sf.state_code === secondaryStateCode
        ? nextAzApp
        : sf.state_apportionment_factor;
      nextStates.push({
        ...sf,
        residency_start_date: `${nextTaxYear}-01-01`,
        residency_end_date: `${nextTaxYear}-12-31`,
        state_apportionment_factor: appFactor,
        state_pte_elected: setup.has_pte && sf.state_pte_elected,
        state_tax_withholding_and_estimates: round0(
          sf.state_tax_withholding_and_estimates * (1 + revenue_growth_rate * 0.5)
        ),
      });
    }
  }

  // Ensure any additional selected apportionment states exist in nextStates
  for (const code of resolvedSplit.activeStates) {
    if (!nextStates.some((sf) => sf.state_code === code)) {
      nextStates.push({
        state_code: code,
        residency_status: 'non_resident',
        residency_start_date: `${nextTaxYear}-01-01`,
        residency_end_date: `${nextTaxYear}-12-31`,
        residency_day_or_income_ratio: 0,
        state_return_type: `${code} Non-Resident Return`,
        state_apportionment_factor: (resolvedSplit.split[code] ?? 0) / 100,
        state_pte_elected: false,
        other_state_credits_claimed: 0,
        state_tax_withholding_and_estimates: 0,
      });
    }
  }

  return {
    tax_year: nextTaxYear,
    record_mode: 'forecast',
    is_locked_actuals: false,
    form_1040: {
      w2_wages_total: nextOfficerW2,
      use_explicit_w2_box1: false,
      taxable_interest: round0(prior.form_1040.taxable_interest * (1 + investment_growth_rate)),
      tax_exempt_interest: round0(
        prior.form_1040.tax_exempt_interest * (1 + investment_growth_rate)
      ),
      ordinary_dividends: round0(
        prior.form_1040.ordinary_dividends * (1 + investment_growth_rate)
      ),
      qualified_dividends: round0(
        prior.form_1040.qualified_dividends * (1 + investment_growth_rate)
      ),
      short_term_capital_gain_loss: prior.form_1040.short_term_capital_gain_loss,
      // Do not carry forward 2025 one-time excess basis gain as recurring LTCG in forecast years
      long_term_capital_gain_loss: prior.is_locked_actuals
        ? 0
        : round0(prior.form_1040.long_term_capital_gain_loss * (1 + investment_growth_rate)),
      schedule_d_includes_excess_gain: false,
      schedule_1_other_income: prior.form_1040.schedule_1_other_income,
      schedule_1_adjustments_input: 0,
      schedule_k1_ordinary_income: prior.form_1040.schedule_k1_ordinary_income,
      schedule_k1_other_items: prior.form_1040.schedule_k1_other_items,
      // Do not carry forward locked actuals one-time 1099-R IRA/pension distributions into future forecast years
      ira_distributions_gross: prior.is_locked_actuals
        ? 0
        : prior.form_1040.ira_distributions_gross,
      ira_distributions_taxable: prior.is_locked_actuals
        ? 0
        : prior.form_1040.ira_distributions_taxable,
      pensions_and_annuities_gross: prior.is_locked_actuals
        ? 0
        : prior.form_1040.pensions_and_annuities_gross,
      pensions_and_annuities_taxable: prior.is_locked_actuals
        ? 0
        : prior.form_1040.pensions_and_annuities_taxable,
      social_security_gross: 0,
      health_insurance_premiums:
        nextTaxYear <= setup.current_tax_year
          ? prior.form_1040.health_insurance_premiums
          : round0(prior.form_1040.health_insurance_premiums * (1 + medRate)),
      itemized_deductions_input: round0(
        prior.form_1040.itemized_deductions_input * (1 + inflation_rate)
      ),
      deduction_method: setup.deduction_method,
      federal_tax_withholding: 0,
      federal_estimated_tax_payments: 0,
    },
    scorp_1120s: {
      entity_id: prior.scorp_1120s.entity_id,
      entity_name: prior.scorp_1120s.entity_name,
      entity_ein: prior.scorp_1120s.entity_ein,
      bill_ownership_pct: prior.scorp_1120s.bill_ownership_pct,
      debra_ownership_pct: prior.scorp_1120s.debra_ownership_pct,
      ca_revenue: nextCaRevenue,
      az_revenue: nextAzRevenue,
      gross_receipts_revenue: nextRevenue,
      operating_expenses: nextOpEx,
      operating_expenses_override: null,
      use_detailed_1120s_deductions: false,
      debra_w2_wages: nextDebraW2,
      bill_w2_wages: nextBillW2,
      officer_w2_wages: nextOfficerW2,
      scorp_distributions_total: nextDistributions,
      capital_contributions: 0,
      stock_basis_beginning: prior.scorp_1120s.stock_basis_beginning,
      aaa_balance_beginning: prior.scorp_1120s.aaa_balance_beginning,
      state_sourcing_breakdown:
        resolvedSplit.activeStates.length > 0
          ? resolvedSplit.activeStates.map((code) => ({
              state_code: code,
              apportionment_percent: resolvedSplit.split[code] ?? 0,
            }))
          : prior.scorp_1120s.state_sourcing_breakdown,
      pte_election_active: nextStates.some((sf) => Boolean(sf.state_pte_elected)),
      auto_sync_k1: true,
    },
    dbp_and_retirement: {
      ...prior.dbp_and_retirement,
      dbp_status: nextDbpStatus,
      dbp_target_termination_year: targetTerm ?? 2099,
      dbp_max_deductible_contribution:
        nextDbpStatus === 'terminated'
          ? 0
          : round0(
              Math.max(nextDbpContrib, prior.dbp_and_retirement.dbp_max_deductible_contribution) *
                (1 + inflation_rate)
            ),
      dbp_actual_contribution: nextDbpContrib,
      dbp_loan_balance:
        nextDbpStatus === 'terminated'
          ? 0
          : Math.max(0, prior.dbp_and_retirement.dbp_loan_balance - 5000),
      qualified_plan_contribution: setup.has_401k_or_ira
        ? round0(prior.dbp_and_retirement.qualified_plan_contribution * (1 + inflation_rate))
        : 0,
      rollover_amount: nextRollover,
      rollover_source_type: nextRollover > 0 ? 'Defined Benefit Plan Termination' : 'None',
    },
    state_filings: nextStates,
  };
}

/**
 * Hydrates the full 6-year PlannerState from /data/sample-baseline.json using
 * strictly constant inputs for 2025 so the deterministic engine computes every
 * derived total, deduction, and tax liability without hardcoded output overrides.
 */
export function createInitialBaselineState(): PlannerState {
  const rawSetup = sampleBaseline.setup;
  const rawYear1 = sampleBaseline.years[0];

  const primaryProfile = createDefaultPersonProfile(DEFAULT_PROFILE_SEED.primary_birth_date);
  const spouseProfile = createDefaultPersonProfile(DEFAULT_PROFILE_SEED.spouse_birth_date);

  // Social Security benefits start in 2026 and carry forward with COLA
  primaryProfile.social_security = {
    ...primaryProfile.social_security,
    receiving: true,
    monthly_benefit: DEFAULT_PROFILE_SEED.primary_ss_monthly,
  };
  spouseProfile.social_security = {
    ...spouseProfile.social_security,
    receiving: true,
    monthly_benefit: DEFAULT_PROFILE_SEED.spouse_ss_monthly,
  };

  const setup: SetupConfig = {
    filing_status: rawSetup.filing_status as SetupConfig['filing_status'],
    primary_name: DEFAULT_PROFILE_SEED.primary_name,
    spouse_name: DEFAULT_PROFILE_SEED.spouse_name,
    primary_birth_year: DEFAULT_PROFILE_SEED.primary_birth_year,
    spouse_birth_year: DEFAULT_PROFILE_SEED.spouse_birth_year,
    primary_profile: primaryProfile,
    spouse_profile: spouseProfile,
    business_name: DEFAULT_PROFILE_SEED.business_name,
    business_website: DEFAULT_PROFILE_SEED.business_website,
    business_ein: DEFAULT_PROFILE_SEED.business_ein,
    home_state: DEFAULT_PROFILE_SEED.home_state,
    secondary_state: DEFAULT_PROFILE_SEED.secondary_state,
    state_revenue_apportionment: {
      default_split: { ...DEFAULT_PROFILE_SEED.default_state_revenue_split },
      year_overrides: {},
    },
    state_workday_log: createDefaultSeedWorkDayLog(),
    workspace_profile_kind: 'default',
    deduction_method: (rawYear1.form_1040.deduction_method as 'standard' | 'itemized') || 'standard',
    custom_itemized_deduction: 34700,
    entity_type: rawSetup.has_scorp ? 'scorp_llc' : 'none',
    has_scorp: rawSetup.has_scorp,
    has_ss_medicare: true,
    has_stock_basis: rawSetup.has_scorp,
    has_dbp: rawSetup.has_dbp,
    dbp_planned_termination_year:
      rawYear1.dbp_and_retirement.dbp_target_termination_year ?? 2027,
    post_dbp_profit_sharing_rate: 0.06,
    dbp_actuarial: { ...DEFAULT_PROFILE_SEED.dbp_actuarial_baseline },
    has_401k_or_ira: rawSetup.has_401k_or_ira,
    has_annuity: rawSetup.has_annuity,
    has_pte: rawSetup.has_pte,
    multi_state_active: rawSetup.multi_state_active,
    residency_change_active: rawSetup.residency_change_active,
    anchor_actuals_year: rawSetup.anchor_actuals_year,
    current_tax_year: rawSetup.forecast_years[1] ?? 2026,
    forecast_length: rawSetup.forecast_length,
    forecast_years: [...rawSetup.forecast_years],
    assumptions: {
      inflation_rate: 0.025,
      ss_cola_2027_rate: DEFAULT_SS_COLA_2027_RATE,
      ss_cola_rate: DEFAULT_SS_COLA_FORWARD_RATE,
      medicare_inflation_rate: 0.055,
      irmaa_threshold_growth_rate: DEFAULT_IRMAA_GROWTH_RATE,
      revenue_growth_rate: 0.04,
      wage_growth_rate: 0.025,
      investment_growth_rate: 0.035,
      expense_ratio: DEFAULT_PROFILE_SEED.default_expense_ratio,
      opex_scaling_mode: 'fixed_inflation',
    },
    irmaa_threshold_overrides: {},
  };

  // Anchor Year 1 S-Corp Payroll from baseline JSON seed
  const year1PrimaryW2 = rawYear1.scorp_1120s.compensation_of_officers;
  const year1SpouseW2 = rawYear1.scorp_1120s.salaries_and_wages;
  const year1TotalW2 = year1PrimaryW2 + year1SpouseW2;

  // Non-payroll, non-pension 1120-S expenses used as Year 1 baseline
  const year1OperatingExForForecast =
    rawYear1.scorp_1120s.rents +
    rawYear1.scorp_1120s.ftb_state_taxes_input +
    rawYear1.scorp_1120s.advertising +
    rawYear1.scorp_1120s.other_deductions;

  const year1BegBasis =
    rawYear1.scorp_1120s.bill_stock_basis_beginning +
    rawYear1.scorp_1120s.debra_stock_basis_beginning;

  // Populate Year 1 strictly with constant inputs from seed JSON (NO output overrides)
  const year1: TaxYearRecord = {
    tax_year: rawYear1.tax_year,
    record_mode: 'actuals',
    is_locked_actuals: rawYear1.is_locked_actuals,
    form_1040: {
      w2_wages_total: rawYear1.form_1040.w2_wages_total,
      bill_w2_box1: rawYear1.form_1040.bill_w2_box1,
      debra_w2_box1: rawYear1.form_1040.debra_w2_box1,
      use_explicit_w2_box1: true,
      taxable_interest: rawYear1.form_1040.taxable_interest,
      tax_exempt_interest: 0,
      ordinary_dividends: rawYear1.form_1040.ordinary_dividends,
      qualified_dividends: rawYear1.form_1040.qualified_dividends,
      short_term_capital_gain_loss: 0,
      long_term_capital_gain_loss: rawYear1.form_1040.long_term_capital_gain_loss,
      schedule_d_includes_excess_gain: false,
      schedule_1_other_income: 0,
      schedule_1_adjustments_input: rawYear1.form_1040.schedule_1_adjustments_input,
      // Derived dynamically by engine from Form 1120-S via auto_sync_k1: true
      schedule_k1_ordinary_income: 0,
      schedule_k1_other_items: 0,
      ira_distributions_gross: rawYear1.form_1040.ira_distributions_taxable,
      ira_distributions_taxable: rawYear1.form_1040.ira_distributions_taxable,
      pensions_and_annuities_gross: rawYear1.form_1040.pensions_and_annuities_taxable,
      pensions_and_annuities_taxable: rawYear1.form_1040.pensions_and_annuities_taxable,
      social_security_gross: rawYear1.form_1040.social_security_gross ?? 0,
      ss_bill_mode: (rawYear1.form_1040.ss_bill_mode as 'on' | 'suspended' | 'off') ?? 'off',
      ss_bill_override: rawYear1.form_1040.ss_bill_override ?? null,
      ss_debra_mode: (rawYear1.form_1040.ss_debra_mode as 'on' | 'suspended' | 'off') ?? 'off',
      ss_debra_override: rawYear1.form_1040.ss_debra_override ?? null,
      health_insurance_premiums: 0,
      itemized_deductions_input: 34700,
      deduction_method: rawYear1.form_1040.deduction_method as 'standard' | 'itemized',
    },
    scorp_1120s: {
      entity_id: 'entity-default-1120s',
      entity_name: rawYear1.scorp_1120s.entity_name,
      entity_ein: rawYear1.scorp_1120s.entity_ein,
      bill_ownership_pct: rawYear1.scorp_1120s.bill_ownership_pct,
      debra_ownership_pct: rawYear1.scorp_1120s.debra_ownership_pct,
      ca_revenue: rawYear1.scorp_1120s.ca_revenue,
      az_revenue: rawYear1.scorp_1120s.az_revenue,
      gross_receipts_revenue:
        rawYear1.scorp_1120s.ca_revenue + rawYear1.scorp_1120s.az_revenue,
      operating_expenses: year1OperatingExForForecast,
      use_detailed_1120s_deductions: true,
      compensation_of_officers: rawYear1.scorp_1120s.compensation_of_officers,
      salaries_and_wages: rawYear1.scorp_1120s.salaries_and_wages,
      rents: rawYear1.scorp_1120s.rents,
      payroll_taxes_input: rawYear1.scorp_1120s.payroll_taxes_input,
      ftb_state_taxes_input: rawYear1.scorp_1120s.ftb_state_taxes_input,
      advertising: rawYear1.scorp_1120s.advertising,
      pension_profit_sharing_input: rawYear1.scorp_1120s.pension_profit_sharing_input,
      other_deductions: rawYear1.scorp_1120s.other_deductions,
      schedule_k_interest_income: rawYear1.scorp_1120s.schedule_k_interest_income,
      schedule_k_interest_bill: rawYear1.scorp_1120s.schedule_k_interest_bill,
      schedule_k_interest_debra: rawYear1.scorp_1120s.schedule_k_interest_debra,
      schedule_k_nondeductible_expenses: rawYear1.scorp_1120s.schedule_k_nondeductible_expenses,
      schedule_k_nondeductible_bill: rawYear1.scorp_1120s.schedule_k_nondeductible_bill,
      schedule_k_nondeductible_debra: rawYear1.scorp_1120s.schedule_k_nondeductible_debra,
      debra_w2_wages: year1SpouseW2,
      bill_w2_wages: year1PrimaryW2,
      officer_w2_wages: year1TotalW2,
      scorp_distributions_total: rawYear1.scorp_1120s.scorp_distributions_total,
      bill_distributions: rawYear1.scorp_1120s.bill_distributions,
      debra_distributions: rawYear1.scorp_1120s.debra_distributions,
      capital_contributions: rawYear1.scorp_1120s.capital_contributions,
      stock_basis_beginning: year1BegBasis,
      bill_stock_basis_beginning: rawYear1.scorp_1120s.bill_stock_basis_beginning,
      debra_stock_basis_beginning: rawYear1.scorp_1120s.debra_stock_basis_beginning,
      shareholder_loans_beginning: 0,
      aaa_balance_beginning: DEFAULT_PROFILE_SEED.default_2025_beg_aaa,
      ca_franchise_tax_input: rawYear1.scorp_1120s.ca_franchise_tax_input,
      state_sourcing_breakdown: [
        {
          state_code: DEFAULT_PROFILE_SEED.home_state,
          apportionment_percent: Number(
            (
              (rawYear1.scorp_1120s.ca_revenue /
                (rawYear1.scorp_1120s.ca_revenue + rawYear1.scorp_1120s.az_revenue)) *
              100
            ).toFixed(2)
          ),
        },
        {
          state_code: DEFAULT_PROFILE_SEED.secondary_state,
          apportionment_percent: Number(
            (
              (rawYear1.scorp_1120s.az_revenue /
                (rawYear1.scorp_1120s.ca_revenue + rawYear1.scorp_1120s.az_revenue)) *
              100
            ).toFixed(2)
          ),
        },
      ],
      pte_election_active: rawSetup.has_pte,
      auto_sync_k1: true,
    },
    dbp_and_retirement: {
      dbp_plan_id: 'dbp-default-001',
      dbp_status: rawYear1.dbp_and_retirement.dbp_status as DbpStatus,
      dbp_max_deductible_contribution: DEFAULT_PROFILE_SEED.default_dbp_max_2025,
      dbp_actual_contribution: rawYear1.dbp_and_retirement.dbp_actual_contribution,
      dbp_target_termination_year: rawYear1.dbp_and_retirement.dbp_target_termination_year,
      dbp_rollover_target_account: 'Traditional IRA Rollover',
      dbp_loan_balance: 0,
      dbp_collateral_requirement: 0,
      qualified_plan_contribution: 66040,
      rollover_amount: 0,
      rollover_source_type: 'None',
      annuity_contract_value: 0,
      annuity_payout_amount: 0,
    },
    state_filings: rawYear1.state_filings.map((sf) => ({
      state_code: sf.state_code,
      residency_status: sf.residency_status as ResidencyStatus,
      residency_start_date: `${rawYear1.tax_year}-01-01`,
      residency_end_date: `${rawYear1.tax_year}-12-31`,
      residency_day_or_income_ratio: sf.residency_status === 'resident' ? 1.0 : 0,
      state_return_type:
        sf.state_code === DEFAULT_PROFILE_SEED.home_state
          ? DEFAULT_PROFILE_SEED.default_2025_return_types.primary
          : DEFAULT_PROFILE_SEED.default_2025_return_types.secondary,
      state_apportionment_factor: sf.state_apportionment_factor,
      state_conformity_adjustment:
        'state_conformity_adjustment' in sf && typeof sf.state_conformity_adjustment === 'number'
          ? sf.state_conformity_adjustment
          : 0,
      state_pte_elected: rawSetup.has_pte,
      other_state_credits_claimed: 0,
      state_tax_withholding_and_estimates: 0,
    })),
  };

  const years: TaxYearRecord[] = [year1];
  for (let i = 1; i < setup.forecast_years.length; i++) {
    const nextYearNum = setup.forecast_years[i];
    const projected = projectNextYear(years[i - 1], nextYearNum, setup);
    const preset = DEFAULT_PROFILE_SEED.forecast_2026_2030_inputs[nextYearNum];
    if (preset) {
      const totalRev = preset.ca_revenue + preset.az_revenue;
      const presetSplit = resolveStateApportionmentForYear(setup, nextYearNum);
      const caRev = presetSplit.hasSecondary
        ? round0(totalRev * presetSplit.primaryRatio)
        : totalRev;
      const azRev = presetSplit.hasSecondary ? Math.max(0, totalRev - caRev) : 0;
      const caApp = presetSplit.primaryRatio;
      const azApp = presetSplit.secondaryRatio;
      const totalW2 = preset.debra_w2 + preset.bill_w2;

      const seededDispositions = getDefaultSeedLeverDispositionsForYear(nextYearNum);
      years.push({
        ...projected,
        ...(seededDispositions ? { lever_dispositions: seededDispositions } : {}),
        form_1040: {
          ...projected.form_1040,
          w2_wages_total: totalW2,
          health_insurance_premiums: preset.sehi_medicare_premiums,
          sehi_medicare_override: null,
        },
        scorp_1120s: {
          ...projected.scorp_1120s,
          ca_revenue: caRev,
          az_revenue: azRev,
          gross_receipts_revenue: totalRev,
          operating_expenses:
            typeof preset.operating_expenses === 'number'
              ? preset.operating_expenses
              : nextYearNum > setup.current_tax_year &&
                setup.assumptions.opex_scaling_mode === 'revenue_proportional'
              ? round0(totalRev * setup.assumptions.expense_ratio)
              : projected.scorp_1120s.operating_expenses,
          operating_expenses_override: null,
          debra_w2_wages: preset.debra_w2,
          bill_w2_wages: preset.bill_w2,
          officer_w2_wages: totalW2,
          scorp_distributions_total: preset.member_draws,
          capital_contributions: preset.capital_contributions,
          state_sourcing_breakdown: presetSplit.activeStates.map((code) => ({
            state_code: code,
            apportionment_percent: presetSplit.split[code] ?? 0,
          })),
        },
        dbp_and_retirement: {
          ...projected.dbp_and_retirement,
          dbp_actual_contribution: preset.dbp_contribution,
          dbp_max_deductible_contribution:
            preset.dbp_contribution > 0
              ? Math.max(
                  projected.dbp_and_retirement.dbp_max_deductible_contribution,
                  preset.dbp_contribution
                )
              : 0,
        },
        state_filings: projected.state_filings.map((sf) =>
          Object.prototype.hasOwnProperty.call(presetSplit.split, sf.state_code)
            ? { ...sf, state_apportionment_factor: (presetSplit.split[sf.state_code] ?? 0) / 100 }
            : sf
        ),
      });
    } else {
      const seededDispositions = getDefaultSeedLeverDispositionsForYear(nextYearNum);
      years.push({
        ...projected,
        ...(seededDispositions ? { lever_dispositions: seededDispositions } : {}),
      });
    }
  }

  const year2026 = years.find((y) => y.tax_year === 2026) ?? years[1];

  return reconcileDerivedPlannerState({
    setup,
    years,
    archived_years: [],
    schedule_view: {
      preset: 'full',
      custom_line_item_ids: [...ALL_SCHEDULE_ITEM_IDS],
      hidden_line_item_ids: [],
    },
    pnl_balance_sheet: createInitialPnlBalanceSheetState(year2026, 0, setup),
  });
}

/**
 * Synchronizes derived per-year fields and working P&L retirement lines against the active
 * deterministic tax engine calculation so live state, Six-Year Horizon, CPA Package, and
 * exported v3.0 JSON snapshots always reconcile with $0 drift:
 *  - scorp_1120s.pte_election_active === state_filings.some(sf => sf.state_pte_elected)
 *  - scorp_1120s.gross_receipts_revenue === ca_revenue + az_revenue (when S-Corp split is active)
 *  - form_1040.schedule_k1_ordinary_income === computed K-1 OBI on auto-synced non-locked years
 *  - scorp_1120s.stock_basis_beginning & aaa_balance_beginning === prior year's calculated ending balances
 *  - pnl_balance_sheet.pnl.dbp_contribution & employer_401k stay synced to the projection year's active plan
 */
export function reconcileDerivedPlannerState(state: PlannerState): PlannerState {
  if (!state?.setup || !Array.isArray(state.years) || state.years.length === 0) {
    return state;
  }

  const r2 = (n: number) => Math.round(n * 100) / 100;

  // Step 1: Enforce PTE flag & gross receipts parity before running the engine
  const preSyncedYears: TaxYearRecord[] = state.years.map((yr) => {
    const anyStatePteElected = yr.state_filings.some((sf) => Boolean(sf.state_pte_elected));
    const hasSplitRev =
      state.setup.has_scorp &&
      typeof yr.scorp_1120s.ca_revenue === 'number' &&
      Number.isFinite(yr.scorp_1120s.ca_revenue) &&
      typeof yr.scorp_1120s.az_revenue === 'number' &&
      Number.isFinite(yr.scorp_1120s.az_revenue);
    const reconciledGross = hasSplitRev
      ? Math.max(0, round0(yr.scorp_1120s.ca_revenue)) +
        Math.max(0, round0(yr.scorp_1120s.az_revenue))
      : yr.scorp_1120s.gross_receipts_revenue;

    if (
      yr.scorp_1120s.pte_election_active === anyStatePteElected &&
      yr.scorp_1120s.gross_receipts_revenue === reconciledGross
    ) {
      return yr;
    }

    return {
      ...yr,
      scorp_1120s: {
        ...yr.scorp_1120s,
        gross_receipts_revenue: reconciledGross,
        pte_election_active: anyStatePteElected,
      },
    };
  });

  // Step 2: Run the authoritative 7-year tax engine (and DBP actuarial waterfall when active)
  const computedYears = calculateSixYearPlan(state.setup, preSyncedYears);
  const dbpWaterfall = state.setup.has_dbp
    ? computeDbpActuarialWaterfall(state.setup, preSyncedYears, computedYears)
    : null;

  // Step 2b: Align profile-level SS suspension metadata (suspend_fra_to_70 / suspend_start_year / resume_age)
  // with effective per-year Horizon modes while pinning any undefined non-suspended sibling years so tax math is invariant.
  const primarySsSync = syncPersonSsProfileFromYears(
    state.setup.primary_profile,
    state.setup.primary_birth_year,
    preSyncedYears.map((yr, idx) => ({
      tax_year: yr.tax_year,
      is_locked_actuals: yr.is_locked_actuals,
      explicitMode: yr.form_1040.ss_bill_mode,
      computedMode: computedYears[idx]?.form_1040_out.primary_ss_mode ?? 'off',
    })),
    state.setup.current_tax_year
  );
  const spouseSsSync = syncPersonSsProfileFromYears(
    state.setup.spouse_profile,
    state.setup.spouse_birth_year,
    preSyncedYears.map((yr, idx) => ({
      tax_year: yr.tax_year,
      is_locked_actuals: yr.is_locked_actuals,
      explicitMode: yr.form_1040.ss_debra_mode,
      computedMode: computedYears[idx]?.form_1040_out.spouse_ss_mode ?? 'off',
    })),
    state.setup.current_tax_year
  );
  const nextSetup: SetupConfig =
    primarySsSync?.changed || spouseSsSync?.changed
      ? {
          ...state.setup,
          ...(primarySsSync?.changed ? { primary_profile: primarySsSync.profile } : {}),
          ...(spouseSsSync?.changed ? { spouse_profile: spouseSsSync.profile } : {}),
        }
      : state.setup;

  // Step 3: Write authoritative derived fields back onto non-locked forecast years (never mutating locked actuals)
  const syncedYears: TaxYearRecord[] = preSyncedYears.map((yr, idx) => {
    if (yr.is_locked_actuals) return yr;
    const compYr = computedYears[idx];
    if (!compYr) return yr;

    const nextK1 =
      state.setup.has_scorp && yr.scorp_1120s.auto_sync_k1
        ? compYr.scorp_out.ordinary_business_income_1120s
        : yr.form_1040.schedule_k1_ordinary_income;
    const nextOpEx =
      state.setup.has_scorp && yr.scorp_1120s.operating_expenses_override == null
        ? compYr.scorp_out.effective_operating_expenses
        : yr.scorp_1120s.operating_expenses;
    const nextBegBasis =
      idx > 0
        ? computedYears[idx - 1].scorp_out.stock_basis_ending
        : yr.scorp_1120s.stock_basis_beginning;
    const nextBegAaa =
      idx > 0
        ? computedYears[idx - 1].scorp_out.aaa_balance_ending
        : yr.scorp_1120s.aaa_balance_beginning;

    const nextDbpActual =
      !state.setup.has_dbp || yr.dbp_and_retirement.dbp_status === 'terminated'
        ? 0
        : yr.dbp_and_retirement.dbp_actual_contribution;

    const isTerminationYear =
      state.setup.has_dbp &&
      (yr.dbp_and_retirement.dbp_status === 'terminating' ||
        (state.setup.dbp_planned_termination_year !== null &&
          yr.tax_year === state.setup.dbp_planned_termination_year));
    const dbpTermRow =
      isTerminationYear && dbpWaterfall
        ? dbpWaterfall.rows.find((r) => r.taxYear === yr.tax_year)
        : undefined;
    const isRolloverOverridden = yr.dbp_and_retirement.rollover_amount_override === true;
    const nextRollover = isRolloverOverridden
      ? yr.dbp_and_retirement.rollover_amount
      : isTerminationYear && dbpTermRow
      ? round0(dbpTermRow.eoyAssets)
      : !state.setup.has_dbp || yr.dbp_and_retirement.dbp_status === 'terminated'
      ? 0
      : yr.dbp_and_retirement.rollover_amount;
    const nextRolloverSource =
      isTerminationYear && nextRollover > 0 && yr.dbp_and_retirement.rollover_source_type === 'None'
        ? 'Defined Benefit Plan Termination'
        : yr.dbp_and_retirement.rollover_source_type;

    const pinnedBillMode = primarySsSync?.pinUndefinedYears[yr.tax_year];
    const pinnedDebraMode = spouseSsSync?.pinUndefinedYears[yr.tax_year];
    const nextBillMode =
      pinnedBillMode !== undefined ? pinnedBillMode : yr.form_1040.ss_bill_mode;
    const nextDebraMode =
      pinnedDebraMode !== undefined ? pinnedDebraMode : yr.form_1040.ss_debra_mode;

    if (
      yr.form_1040.schedule_k1_ordinary_income === nextK1 &&
      yr.form_1040.ss_bill_mode === nextBillMode &&
      yr.form_1040.ss_debra_mode === nextDebraMode &&
      yr.scorp_1120s.operating_expenses === nextOpEx &&
      yr.scorp_1120s.stock_basis_beginning === nextBegBasis &&
      yr.scorp_1120s.aaa_balance_beginning === nextBegAaa &&
      yr.dbp_and_retirement.dbp_actual_contribution === nextDbpActual &&
      yr.dbp_and_retirement.rollover_amount === nextRollover &&
      yr.dbp_and_retirement.rollover_source_type === nextRolloverSource
    ) {
      return yr;
    }

    return {
      ...yr,
      form_1040: {
        ...yr.form_1040,
        schedule_k1_ordinary_income: nextK1,
        ...(nextBillMode !== undefined ? { ss_bill_mode: nextBillMode } : {}),
        ...(nextDebraMode !== undefined ? { ss_debra_mode: nextDebraMode } : {}),
      },
      scorp_1120s: {
        ...yr.scorp_1120s,
        operating_expenses: nextOpEx,
        stock_basis_beginning: nextBegBasis,
        aaa_balance_beginning: nextBegAaa,
      },
      dbp_and_retirement: {
        ...yr.dbp_and_retirement,
        dbp_actual_contribution: nextDbpActual,
        rollover_amount: nextRollover,
        rollover_source_type: nextRolloverSource,
      },
    };
  });

  // Step 4: Reconcile working P&L retirement targets & beginning stock basis with the active projection year
  let nextPnl = state.pnl_balance_sheet;
  if (nextPnl) {
    const projIdx = syncedYears.findIndex((y) => y.tax_year === nextPnl!.projection_year);
    const projYr = projIdx >= 0 ? syncedYears[projIdx] : undefined;
    const projComp = projIdx >= 0 ? computedYears[projIdx] : undefined;
    if (projYr && projComp && !projYr.is_locked_actuals) {
      const targetDbp =
        state.setup.has_dbp && projComp.dbp_in.dbp_status !== 'terminated'
          ? Math.max(0, Math.round(projComp.dbp_in.dbp_actual_contribution))
          : 0;
      const target401k = Math.max(0, Math.round(projComp.form_1040_out.employer_401k_total));
      const manualRet = nextPnl.retirement_line17_manual_overrides;

      const dbpLine = nextPnl.pnl.dbp_contribution ?? { ytd: 0, remaining: 0 };
      const k401Line = nextPnl.pnl.employer_401k ?? { ytd: 0, remaining: 0 };

      const nextDbpRem = manualRet?.dbp_contribution
        ? dbpLine.remaining
        : r2(targetDbp - dbpLine.ytd);
      const next401kRem = manualRet?.employer_401k
        ? k401Line.remaining
        : r2(target401k - k401Line.ytd);

      const payrollLine = nextPnl.pnl.payroll_taxes ?? { ytd: 0, remaining: 0 };
      const targetPayrollTax = Math.max(0, Math.round(projComp.scorp_out.employer_payroll_taxes));
      const isSeededUnpushedPayroll =
        !nextPnl.last_pushed_at &&
        isDefaultSeedSetup(state.setup) &&
        payrollLine.ytd === DEFAULT_PROFILE_SEED.default_pnl_2026.pnl_fixed_lines.payroll_taxes?.ytd;
      const nextPayrollRem = isSeededUnpushedPayroll
        ? r2(targetPayrollTax - payrollLine.ytd)
        : payrollLine.remaining;

      const priorEndingBasis =
        projIdx > 0 ? computedYears[projIdx - 1].scorp_out.stock_basis_ending : null;
      const prevBegOverride = nextPnl.balance_sheet.beginning_stock_basis_override;
      const year0BegBasis = syncedYears[0]?.scorp_1120s.stock_basis_beginning ?? 0;
      const nextBegOverride =
        priorEndingBasis !== null &&
        (prevBegOverride === null ||
          (prevBegOverride === year0BegBasis && priorEndingBasis !== year0BegBasis))
          ? priorEndingBasis
          : prevBegOverride;

      if (
        nextDbpRem !== dbpLine.remaining ||
        next401kRem !== k401Line.remaining ||
        nextPayrollRem !== payrollLine.remaining ||
        nextBegOverride !== prevBegOverride
      ) {
        nextPnl = {
          ...nextPnl,
          pnl: {
            ...nextPnl.pnl,
            dbp_contribution: { ytd: dbpLine.ytd, remaining: nextDbpRem },
            employer_401k: { ytd: k401Line.ytd, remaining: next401kRem },
            ...(nextPayrollRem !== payrollLine.remaining
              ? { payroll_taxes: { ytd: payrollLine.ytd, remaining: nextPayrollRem } }
              : {}),
          },
          balance_sheet: {
            ...nextPnl.balance_sheet,
            beginning_stock_basis_override: nextBegOverride,
          },
        };
      }
    }
  }

  // Step 5: Keep cadence_forecaster beginning stock basis aligned with prior year's calculated ending basis
  let nextCadence = state.cadence_forecaster;
  if (nextCadence) {
    const cadProjIdx = syncedYears.findIndex((y) => y.tax_year === nextCadence!.projection_year);
    const cadPriorEndingBasis =
      cadProjIdx > 0 ? computedYears[cadProjIdx - 1].scorp_out.stock_basis_ending : null;
    const prevCadBeg = nextCadence.balance_sheet?.beginning_stock_basis_override ?? null;
    const year0Beg = syncedYears[0]?.scorp_1120s.stock_basis_beginning ?? 0;
    const nextCadBeg =
      cadPriorEndingBasis !== null &&
      (prevCadBeg === null || (prevCadBeg === year0Beg && cadPriorEndingBasis !== year0Beg))
        ? cadPriorEndingBasis
        : prevCadBeg;

    if (nextCadence.balance_sheet && nextCadBeg !== prevCadBeg) {
      nextCadence = {
        ...nextCadence,
        balance_sheet: {
          ...nextCadence.balance_sheet,
          beginning_stock_basis_override: nextCadBeg,
        },
      };
    }
  }

  return {
    ...state,
    setup: nextSetup,
    years: syncedYears,
    ...(nextPnl ? { pnl_balance_sheet: nextPnl } : {}),
    ...(nextCadence ? { cadence_forecaster: nextCadence } : {}),
  };
}

/**
 * Annual Rolling Forward Workflow (Module 3 §4):
 */
export function rollWindowForward(
  state: PlannerState,
  reconciledYear1Overrides: {
    w2_wages_total: number;
    schedule_k1_ordinary_income: number;
    taxable_income: number;
    officer_w2_wages: number;
    scorp_distributions_total: number;
    dbp_actual_contribution: number;
  },
  priorYear1Summary: {
    adjusted_gross_income: number;
    taxable_income: number;
    federal_income_tax: number;
    total_state_tax: number;
    effective_tax_rate: number;
  }
): PlannerState {
  const [retiringYear1, promotingYear2, ...remainingForecast] = state.years;

  // Capture pre-roll Year 2 computed SS & SEHI so locking Year 2 as actuals preserves its filed inputs
  const preRollComputed = calculateSixYearPlan(state.setup, state.years);
  const preRollYear2 = preRollComputed[1];
  const preRollBillSs = preRollYear2 ? Math.round(preRollYear2.form_1040_out.primary_ss_gross) : 0;
  const preRollDebraSs = preRollYear2 ? Math.round(preRollYear2.form_1040_out.spouse_ss_gross) : 0;
  const preRollSehi = preRollYear2
    ? Math.round(preRollYear2.form_1040_out.sehi_medicare_premiums_effective)
    : promotingYear2.form_1040.health_insurance_premiums;

  const archived = {
    tax_year: retiringYear1.tax_year,
    archived_at: new Date().toISOString().slice(0, 10),
    record: retiringYear1,
    summary: priorYear1Summary,
  };

  const priorOfficer = promotingYear2.scorp_1120s.officer_w2_wages;
  const debraShare =
    priorOfficer > 0 ? promotingYear2.scorp_1120s.debra_w2_wages / priorOfficer : 0.44;
  const reconciledDebraW2 = round0(reconciledYear1Overrides.officer_w2_wages * debraShare);
  const reconciledBillW2 = Math.max(
    0,
    reconciledYear1Overrides.officer_w2_wages - reconciledDebraW2
  );

  const newYear1: TaxYearRecord = {
    ...promotingYear2,
    record_mode: 'actuals',
    is_locked_actuals: true,
    amended_unlock_reason: undefined,
    locked_actuals: undefined,
    form_1040: {
      ...promotingYear2.form_1040,
      w2_wages_total: reconciledYear1Overrides.w2_wages_total,
      schedule_k1_ordinary_income: reconciledYear1Overrides.schedule_k1_ordinary_income,
      health_insurance_premiums:
        preRollSehi > 0 ? preRollSehi : promotingYear2.form_1040.health_insurance_premiums,
      ss_bill_mode: preRollBillSs > 0 ? 'on' : 'off',
      ss_bill_override: preRollBillSs > 0 ? preRollBillSs : null,
      ss_debra_mode: preRollDebraSs > 0 ? 'on' : 'off',
      ss_debra_override: preRollDebraSs > 0 ? preRollDebraSs : null,
    },
    scorp_1120s: {
      ...promotingYear2.scorp_1120s,
      debra_w2_wages: reconciledDebraW2,
      bill_w2_wages: reconciledBillW2,
      officer_w2_wages: reconciledYear1Overrides.officer_w2_wages,
      scorp_distributions_total: reconciledYear1Overrides.scorp_distributions_total,
    },
    dbp_and_retirement: {
      ...promotingYear2.dbp_and_retirement,
      dbp_actual_contribution: reconciledYear1Overrides.dbp_actual_contribution,
    },
  };

  const lastExisting = remainingForecast[remainingForecast.length - 1];
  const newTailYearNum = lastExisting.tax_year + 1;
  const newTailYear = projectNextYear(lastExisting, newTailYearNum, state.setup);

  const nextYears = [newYear1, ...remainingForecast, newTailYear];
  const nextSetup: SetupConfig = {
    ...state.setup,
    anchor_actuals_year: newYear1.tax_year,
    current_tax_year: newYear1.tax_year + 1,
    forecast_length: nextYears.length,
    forecast_years: nextYears.map((y) => y.tax_year),
  };

  const reconciled = reconcileDerivedPlannerState({
    setup: nextSetup,
    years: nextYears,
    archived_years: [archived, ...state.archived_years],
    schedule_view: state.schedule_view,
    planning_goals: state.planning_goals,
    guardrail_acknowledgments: state.guardrail_acknowledgments,
    forms_checklist_acknowledgments: state.forms_checklist_acknowledgments,
  });

  // Snapshot the newly locked anchor year's filed/locked checkpoint targets so
  // VerificationCheckpointsCard binds cleanly to the active anchor year.
  const rolledComputed = calculateSixYearPlan(reconciled.setup, reconciled.years);
  const rolledAnchorComp = rolledComputed[0];
  if (rolledAnchorComp && reconciled.years.length > 0) {
    const primaryCode =
      reconciled.setup.home_state || rolledAnchorComp.state_filings_out[0]?.state_code || '';
    const secondaryCode =
      reconciled.setup.secondary_state ||
      rolledAnchorComp.state_filings_out.find((s) => s.state_code !== primaryCode)?.state_code ||
      '';
    const primaryOut = rolledAnchorComp.state_filings_out.find(
      (s) => s.state_code === primaryCode
    );
    const secondaryOut = secondaryCode
      ? rolledAnchorComp.state_filings_out.find((s) => s.state_code === secondaryCode)
      : undefined;

    const lockedSnapshot = {
      k1_ordinary_income: reconciledYear1Overrides.schedule_k1_ordinary_income,
      qbi_deduction: rolledAnchorComp.form_1040_out.qualified_business_income_deduction,
      adjusted_gross_income: rolledAnchorComp.form_1040_out.adjusted_gross_income,
      taxable_income: reconciledYear1Overrides.taxable_income,
      federal_income_tax: rolledAnchorComp.form_1040_out.federal_income_tax,
      primary_state_code: primaryCode || undefined,
      secondary_state_code: secondaryCode || undefined,
      primary_state_personal_tax: primaryOut?.state_personal_tax_liability ?? 0,
      secondary_state_personal_tax: secondaryOut?.state_personal_tax_liability ?? 0,
      ca_state_tax:
        primaryCode === 'CA' ? primaryOut?.state_personal_tax_liability ?? 0 : undefined,
      az_state_tax:
        secondaryCode === 'AZ' ? secondaryOut?.state_personal_tax_liability ?? 0 : undefined,
      schedule_d_net_filed:
        rolledAnchorComp.scorp_out.excess_distribution_capital_gain +
        rolledAnchorComp.form_1040_in.long_term_capital_gain_loss,
      primary_ss_filed: rolledAnchorComp.form_1040_out.primary_ss_gross,
      spouse_ss_filed: rolledAnchorComp.form_1040_out.spouse_ss_gross,
    };

    return {
      ...reconciled,
      years: reconciled.years.map((yr, idx) =>
        idx === 0 ? { ...yr, locked_actuals: lockedSnapshot } : yr
      ),
    };
  }

  return reconciled;
}

/**
 * Ensures any saved localStorage or imported PlannerState safely includes all fields.
 */
export function normalizePlannerState(raw: PlannerState): PlannerState {
  const defaultPrimary = createDefaultPersonProfile('');
  const defaultSpouse = createDefaultPersonProfile('');

  const primaryProfile = raw.setup.primary_profile
    ? {
        birth_date: raw.setup.primary_profile.birth_date ?? '',
        birth_month: raw.setup.primary_profile.birth_month,
        social_security: {
          ...defaultPrimary.social_security,
          ...(raw.setup.primary_profile.social_security ?? {}),
        },
        medicare: {
          ...defaultPrimary.medicare,
          ...(raw.setup.primary_profile.medicare ?? {}),
        },
      }
    : defaultPrimary;

  const spouseProfile = raw.setup.spouse_profile
    ? {
        birth_date: raw.setup.spouse_profile.birth_date ?? '',
        birth_month: raw.setup.spouse_profile.birth_month,
        social_security: {
          ...defaultSpouse.social_security,
          ...(raw.setup.spouse_profile.social_security ?? {}),
        },
        medicare: {
          ...defaultSpouse.medicare,
          ...(raw.setup.spouse_profile.medicare ?? {}),
        },
      }
    : defaultSpouse;

  const primaryName =
    typeof raw.setup.primary_name === 'string' ? raw.setup.primary_name : '';
  const spouseName =
    typeof raw.setup.spouse_name === 'string' ? raw.setup.spouse_name : '';

  const parsedPrimary = parseBirthDate(primaryProfile.birth_date);
  const parsedSpouse = parseBirthDate(spouseProfile.birth_date);

  const deductionMethod =
    raw.setup.deduction_method === 'itemized' ? 'itemized' : 'standard';
  const customItemized =
    typeof raw.setup.custom_itemized_deduction === 'number' &&
    Number.isFinite(raw.setup.custom_itemized_deduction)
      ? Math.max(0, raw.setup.custom_itemized_deduction)
      : 30000;

  const dbpTermYear =
    raw.setup.dbp_planned_termination_year === null
      ? null
      : typeof raw.setup.dbp_planned_termination_year === 'number' &&
        Number.isFinite(raw.setup.dbp_planned_termination_year)
      ? raw.setup.dbp_planned_termination_year
      : null;

  const postDbpRate =
    typeof raw.setup.post_dbp_profit_sharing_rate === 'number' &&
    Number.isFinite(raw.setup.post_dbp_profit_sharing_rate)
      ? Math.min(0.25, Math.max(0, raw.setup.post_dbp_profit_sharing_rate))
      : 0.06;

  const rawFirstYear = raw.years[0];
  const rawEntityName = rawFirstYear?.scorp_1120s.entity_name?.trim() || '';
  const rawEntityEin = rawFirstYear?.scorp_1120s.entity_ein?.trim() || '';
  const isExplicitNonDefaultKind =
    raw.setup.workspace_profile_kind === 'custom' ||
    raw.setup.workspace_profile_kind === 'test_persona' ||
    raw.setup.workspace_profile_kind === 'blank';
  const isDefaultSeedEntityEarly =
    !isExplicitNonDefaultKind &&
    (rawEntityEin === DEFAULT_PROFILE_SEED.business_ein ||
      rawEntityName.toLowerCase() === DEFAULT_PROFILE_SEED.business_name.toLowerCase());

  // Detect legacy saved profiles where 2025 one-time 1099-R IRA/pension values were carried verbatim into every unlocked forecast year
  const filed2025Seed = DEFAULT_PROFILE_SEED.shadow_return_seed.filed_2025;
  const unlockedForecastYears = raw.years.filter((y) => !y.is_locked_actuals && y.tax_year >= 2026);
  const hasStaleCarried1099R =
    unlockedForecastYears.length > 0 &&
    rawFirstYear?.is_locked_actuals &&
    rawFirstYear.tax_year === 2025 &&
    Math.round(rawFirstYear.form_1040.ira_distributions_taxable) === filed2025Seed.ira_taxable &&
    Math.round(rawFirstYear.form_1040.pensions_and_annuities_taxable) ===
      filed2025Seed.pensions_taxable &&
    unlockedForecastYears.every(
      (y) =>
        Math.round(y.form_1040.ira_distributions_taxable) === filed2025Seed.ira_taxable &&
        Math.round(y.form_1040.pensions_and_annuities_taxable) === filed2025Seed.pensions_taxable
    );

  let migratedLegacy2025Ss = false;
  let migratedLegacy2026OpEx = false;
  const normalizedYears: TaxYearRecord[] = raw.years.map((yr) => {
    const hasSpouseW2 =
      typeof yr.scorp_1120s.debra_w2_wages === 'number' &&
      Number.isFinite(yr.scorp_1120s.debra_w2_wages);
    const hasPrimaryW2 =
      typeof yr.scorp_1120s.bill_w2_wages === 'number' &&
      Number.isFinite(yr.scorp_1120s.bill_w2_wages);

    let debraW2 = yr.scorp_1120s.debra_w2_wages;
    let billW2 = yr.scorp_1120s.bill_w2_wages;
    if (!hasSpouseW2 || !hasPrimaryW2) {
      const total = yr.scorp_1120s.officer_w2_wages ?? 0;
      billW2 = round0(total * 0.5);
      debraW2 = Math.max(0, total - billW2);
    }

    // One-time migrations scoped strictly to saved default-profile 2026 records
    const legacy2026W2 = DEFAULT_PROFILE_SEED.legacy_2026_w2_with_sehi;
    const seed2026 = DEFAULT_PROFILE_SEED.forecast_2026_2030_inputs[2026];
    if (
      isDefaultSeedEntityEarly &&
      yr.tax_year === 2026 &&
      !yr.is_locked_actuals &&
      seed2026 &&
      billW2 === legacy2026W2.bill_w2 &&
      debraW2 === legacy2026W2.debra_w2
    ) {
      billW2 = seed2026.bill_w2;
      debraW2 = seed2026.debra_w2;
    }

    let opEx =
      typeof yr.scorp_1120s.operating_expenses === 'number' &&
      Number.isFinite(yr.scorp_1120s.operating_expenses)
        ? Math.max(0, yr.scorp_1120s.operating_expenses)
        : 0;
    if (
      isDefaultSeedEntityEarly &&
      yr.tax_year === 2026 &&
      !yr.is_locked_actuals &&
      seed2026 &&
      typeof seed2026.operating_expenses === 'number' &&
      opEx === DEFAULT_PROFILE_SEED.legacy_2026_operating_expenses &&
      yr.scorp_1120s.operating_expenses_override == null
    ) {
      opEx = seed2026.operating_expenses;
      migratedLegacy2026OpEx = true;
    }

    let capContrib =
      typeof yr.scorp_1120s.capital_contributions === 'number' &&
      Number.isFinite(yr.scorp_1120s.capital_contributions)
        ? Math.max(0, yr.scorp_1120s.capital_contributions)
        : 0;
    const capContribSource = yr.scorp_1120s.capital_contributions_source;
    const hasPersistedCapContribFromLedger =
      Boolean(
        raw.cadence_forecaster?.capital_contributions_added &&
          (raw.cadence_forecaster.capital_contributions_added[yr.tax_year] ?? 0) > 0
      ) ||
      Boolean(
        raw.cadence_forecaster &&
          raw.cadence_forecaster.projection_year === yr.tax_year &&
          (raw.cadence_forecaster.balance_sheet?.capital_contributions_ytd ?? 0) > 0
      );
    const isProtectedCapContrib =
      capContribSource === 'gl_import' ||
      capContribSource === 'manual' ||
      hasPersistedCapContribFromLedger;
    if (
      isDefaultSeedEntityEarly &&
      yr.tax_year === 2026 &&
      !yr.is_locked_actuals &&
      seed2026 &&
      !isProtectedCapContrib &&
      capContrib === DEFAULT_PROFILE_SEED.legacy_2026_capital_contributions
    ) {
      capContrib = seed2026.capital_contributions;
    }

    const hasCaRev =
      typeof yr.scorp_1120s.ca_revenue === 'number' &&
      Number.isFinite(yr.scorp_1120s.ca_revenue);
    const hasAzRev =
      typeof yr.scorp_1120s.az_revenue === 'number' &&
      Number.isFinite(yr.scorp_1120s.az_revenue);
    let caRev = yr.scorp_1120s.ca_revenue;
    let azRev = yr.scorp_1120s.az_revenue;
    if (!hasCaRev || !hasAzRev) {
      const totalRev = yr.scorp_1120s.gross_receipts_revenue ?? 0;
      const primaryFactor =
        yr.state_filings[0]?.state_apportionment_factor ?? 1;
      caRev = round0(totalRev * primaryFactor);
      azRev = Math.max(0, totalRev - caRev);
    }

    // Seamlessly migrate legacy saved default-profile 2025 records without affecting other households
    const legacyBench = DEFAULT_PROFILE_SEED.verification_benchmarks_2025;
    let migratedForm1040 = yr.form_1040;
    if (
      yr.tax_year === 2025 &&
      yr.is_locked_actuals &&
      migratedForm1040.schedule_d_includes_excess_gain &&
      migratedForm1040.long_term_capital_gain_loss === legacyBench.schedule_d_net_filed
    ) {
      migratedForm1040 = {
        ...migratedForm1040,
        long_term_capital_gain_loss: -60,
        schedule_d_includes_excess_gain: false,
      };
    }
    if (
      yr.tax_year === 2025 &&
      yr.is_locked_actuals &&
      migratedForm1040.social_security_gross === legacyBench.ss_annual_test_amount * 2 &&
      migratedForm1040.ss_bill_override === legacyBench.ss_annual_test_amount &&
      migratedForm1040.ss_debra_override === legacyBench.ss_annual_test_amount
    ) {
      migratedLegacy2025Ss = true;
      migratedForm1040 = {
        ...migratedForm1040,
        social_security_gross: 0,
        ss_bill_mode: 'off',
        ss_bill_override: null,
        ss_debra_mode: 'off',
        ss_debra_override: null,
      };
    }

    if (hasStaleCarried1099R && !yr.is_locked_actuals && yr.tax_year >= 2026) {
      migratedForm1040 = {
        ...migratedForm1040,
        ira_distributions_gross: 0,
        ira_distributions_taxable: 0,
        pensions_and_annuities_gross: 0,
        pensions_and_annuities_taxable: 0,
      };
    }

    const migratedAaaBeg =
      isDefaultSeedEntityEarly &&
      yr.tax_year === 2025 &&
      yr.is_locked_actuals &&
      yr.scorp_1120s.aaa_balance_beginning === DEFAULT_PROFILE_SEED.legacy_2025_beg_aaa
        ? DEFAULT_PROFILE_SEED.default_2025_beg_aaa
        : yr.scorp_1120s.aaa_balance_beginning;

    return {
      ...yr,
      form_1040: migratedForm1040,
      scorp_1120s: {
        ...yr.scorp_1120s,
        aaa_balance_beginning: migratedAaaBeg,
        ca_revenue: caRev,
        az_revenue: azRev,
        gross_receipts_revenue: caRev + azRev,
        operating_expenses: opEx,
        operating_expenses_override:
          typeof yr.scorp_1120s.operating_expenses_override === 'number' &&
          Number.isFinite(yr.scorp_1120s.operating_expenses_override)
            ? Math.max(0, round0(yr.scorp_1120s.operating_expenses_override))
            : null,
        debra_w2_wages: debraW2,
        bill_w2_wages: billW2,
        officer_w2_wages: debraW2 + billW2,
        capital_contributions: capContrib,
      },
    };
  });

  if (migratedLegacy2025Ss) {
    if (!primaryProfile.social_security.receiving && primaryProfile.social_security.monthly_benefit === null) {
      primaryProfile.social_security = {
        ...primaryProfile.social_security,
        receiving: true,
        monthly_benefit: DEFAULT_PROFILE_SEED.primary_ss_monthly,
      };
    }
    if (!spouseProfile.social_security.receiving && spouseProfile.social_security.monthly_benefit === null) {
      spouseProfile.social_security = {
        ...spouseProfile.social_security,
        receiving: true,
        monthly_benefit: DEFAULT_PROFILE_SEED.spouse_ss_monthly,
      };
    }
  }

  const firstYear = normalizedYears[0];
  const inferredEntityName = firstYear?.scorp_1120s.entity_name?.trim() || '';
  const inferredEntityEin = firstYear?.scorp_1120s.entity_ein?.trim() || '';
  const isDefaultSeedEntity =
    !isExplicitNonDefaultKind &&
    (inferredEntityEin === DEFAULT_PROFILE_SEED.business_ein ||
      inferredEntityName.toLowerCase() === DEFAULT_PROFILE_SEED.business_name.toLowerCase());

  const businessName =
    typeof raw.setup.business_name === 'string'
      ? raw.setup.business_name
      : inferredEntityName;
  const businessWebsite =
    typeof raw.setup.business_website === 'string'
      ? raw.setup.business_website
      : isDefaultSeedEntity
      ? DEFAULT_PROFILE_SEED.business_website
      : '';
  const businessEin =
    typeof raw.setup.business_ein === 'string'
      ? raw.setup.business_ein
      : inferredEntityEin;

  const firstResidentState =
    firstYear?.state_filings.find((sf) => sf.residency_status === 'resident')?.state_code ??
    firstYear?.state_filings[0]?.state_code ??
    '';
  const secondState =
    firstYear?.state_filings.find((sf) => sf.state_code !== firstResidentState)?.state_code ?? '';

  const homeState =
    typeof raw.setup.home_state === 'string' ? raw.setup.home_state : firstResidentState;
  const secondaryState =
    typeof raw.setup.secondary_state === 'string' ? raw.setup.secondary_state : secondState;

  const workspaceProfileKind =
    raw.setup.workspace_profile_kind ??
    (isDefaultSeedEntity ? 'default' : 'custom');

  const currentTaxYear =
    typeof raw.setup.current_tax_year === 'number' &&
    Number.isFinite(raw.setup.current_tax_year)
      ? raw.setup.current_tax_year
      : raw.setup.forecast_years?.[1] ?? 2026;

  const ssCola2027Rate =
    typeof raw.setup.assumptions?.ss_cola_2027_rate === 'number' &&
    Number.isFinite(raw.setup.assumptions.ss_cola_2027_rate)
      ? Math.max(0, raw.setup.assumptions.ss_cola_2027_rate)
      : DEFAULT_SS_COLA_2027_RATE;

  const ssColaRate =
    typeof raw.setup.assumptions?.ss_cola_rate === 'number' &&
    Number.isFinite(raw.setup.assumptions.ss_cola_rate)
      ? Math.max(0, raw.setup.assumptions.ss_cola_rate)
      : DEFAULT_SS_COLA_FORWARD_RATE;

  const medicareInflationRate =
    typeof raw.setup.assumptions?.medicare_inflation_rate === 'number' &&
    Number.isFinite(raw.setup.assumptions.medicare_inflation_rate)
      ? Math.max(0, raw.setup.assumptions.medicare_inflation_rate)
      : 0.055;

  const irmaaThresholdGrowthRate =
    typeof raw.setup.assumptions?.irmaa_threshold_growth_rate === 'number' &&
    Number.isFinite(raw.setup.assumptions.irmaa_threshold_growth_rate)
      ? Math.max(0, raw.setup.assumptions.irmaa_threshold_growth_rate)
      : DEFAULT_IRMAA_GROWTH_RATE;

  const irmaaThresholdOverrides = sanitizeIrmaaThresholdOverrides(
    raw.setup.irmaa_threshold_overrides
  );
  // Ensure 2028 coverage year (2026 MAGI lookback) MFJ active threshold uses $231,000 instead of stale $229,000
  const effectiveFilingStatus = raw.setup.filing_status ?? 'married_filing_jointly';
  if (effectiveFilingStatus === 'married_filing_jointly') {
    const formula2028 = computeFormulaIrmaaStartingThreshold(
      2028,
      'married_filing_jointly',
      irmaaThresholdGrowthRate
    );
    if (irmaaThresholdOverrides[2028] === 229000) {
      if (formula2028 === 231000) {
        delete irmaaThresholdOverrides[2028];
      } else {
        irmaaThresholdOverrides[2028] = 231000;
      }
    } else if (irmaaThresholdOverrides[2028] === undefined && formula2028 === 229000) {
      irmaaThresholdOverrides[2028] = 231000;
    }
  }

  const rawActuarial = raw.setup.dbp_actuarial;
  const fallbackActuarial = isDefaultSeedEntity
    ? DEFAULT_PROFILE_SEED.dbp_actuarial_baseline
    : {
        historical_high_3_w2: 0,
        boy_assets_anchor: 0,
        eoy_assets_anchor_override: null as number | null,
        plan_year_anchor: 1,
        trust_growth_rate: 0,
        valuation_interest_rate: 0.05,
      };
  const normalizedDbpActuarial = {
    historical_high_3_w2:
      typeof rawActuarial?.historical_high_3_w2 === 'number' &&
      Number.isFinite(rawActuarial.historical_high_3_w2)
        ? Math.max(0, Math.round(rawActuarial.historical_high_3_w2))
        : fallbackActuarial.historical_high_3_w2,
    boy_assets_anchor:
      typeof rawActuarial?.boy_assets_anchor === 'number' &&
      Number.isFinite(rawActuarial.boy_assets_anchor)
        ? Math.max(0, Math.round(rawActuarial.boy_assets_anchor))
        : fallbackActuarial.boy_assets_anchor,
    eoy_assets_anchor_override:
      rawActuarial?.eoy_assets_anchor_override === null
        ? null
        : typeof rawActuarial?.eoy_assets_anchor_override === 'number' &&
          Number.isFinite(rawActuarial.eoy_assets_anchor_override)
        ? Math.max(0, Math.round(rawActuarial.eoy_assets_anchor_override))
        : fallbackActuarial.eoy_assets_anchor_override ?? null,
    plan_year_anchor:
      typeof rawActuarial?.plan_year_anchor === 'number' &&
      Number.isFinite(rawActuarial.plan_year_anchor)
        ? Math.min(40, Math.max(1, Math.round(rawActuarial.plan_year_anchor)))
        : fallbackActuarial.plan_year_anchor,
    trust_growth_rate:
      typeof rawActuarial?.trust_growth_rate === 'number' &&
      Number.isFinite(rawActuarial.trust_growth_rate)
        ? Math.min(0.25, Math.max(-0.2, rawActuarial.trust_growth_rate))
        : fallbackActuarial.trust_growth_rate,
    valuation_interest_rate:
      typeof rawActuarial?.valuation_interest_rate === 'number' &&
      Number.isFinite(rawActuarial.valuation_interest_rate)
        ? Math.min(0.12, Math.max(0.01, rawActuarial.valuation_interest_rate))
        : fallbackActuarial.valuation_interest_rate,
  };

  const normalizedSetupBase: SetupConfig = {
    ...raw.setup,
    primary_name: primaryName,
    spouse_name: spouseName,
    primary_profile: primaryProfile,
    spouse_profile: spouseProfile,
    primary_birth_year: parsedPrimary ? parsedPrimary.year : raw.setup.primary_birth_year,
    spouse_birth_year: parsedSpouse ? parsedSpouse.year : raw.setup.spouse_birth_year,
    business_name: businessName,
    business_website: businessWebsite,
    business_ein: businessEin,
    home_state: homeState,
    secondary_state: secondaryState,
    workspace_profile_kind: workspaceProfileKind,
    deduction_method: deductionMethod,
    custom_itemized_deduction: customItemized,
    has_ss_medicare:
      typeof raw.setup.has_ss_medicare === 'boolean' ? raw.setup.has_ss_medicare : true,
    has_stock_basis:
      typeof raw.setup.has_stock_basis === 'boolean'
        ? raw.setup.has_stock_basis
        : Boolean(raw.setup.has_scorp),
    dbp_planned_termination_year: dbpTermYear,
    post_dbp_profit_sharing_rate: postDbpRate,
    dbp_actuarial: normalizedDbpActuarial,
    current_tax_year: currentTaxYear,
    assumptions: {
      ...raw.setup.assumptions,
      ss_cola_2027_rate: ssCola2027Rate,
      ss_cola_rate: ssColaRate,
      medicare_inflation_rate: medicareInflationRate,
      irmaa_threshold_growth_rate: irmaaThresholdGrowthRate,
      expense_ratio:
        isDefaultSeedEntity &&
        migratedLegacy2026OpEx &&
        raw.setup.assumptions?.expense_ratio === DEFAULT_PROFILE_SEED.legacy_expense_ratio
          ? DEFAULT_PROFILE_SEED.default_expense_ratio
          : typeof raw.setup.assumptions?.expense_ratio === 'number' &&
            Number.isFinite(raw.setup.assumptions.expense_ratio)
          ? Math.min(1, Math.max(0, raw.setup.assumptions.expense_ratio))
          : 0.2,
      opex_scaling_mode:
        raw.setup.assumptions?.opex_scaling_mode === 'revenue_proportional' &&
        raw.setup.assumptions?.opex_scaling_mode_user_set === true
          ? 'revenue_proportional'
          : 'fixed_inflation',
      ...(raw.setup.assumptions?.opex_scaling_mode_user_set === true
        ? { opex_scaling_mode_user_set: true }
        : {}),
    },
    irmaa_threshold_overrides: irmaaThresholdOverrides,
    state_workday_log: sanitizeStateWorkDayLogConfig(raw.setup.state_workday_log),
  };

  // One-time safe migration for legacy saved profiles that previously inherited the old
  // 'revenue_proportional' default: restore previously auto-scaled future years (where no manual
  // override or custom dollar value was entered) to the base-year existing dollar level so
  // non-tax operating expenses stay intact across revenue changes (such as the 2030 step-down).
  const migratedFromLegacyProportionalOpex =
    raw.setup.assumptions?.opex_scaling_mode === 'revenue_proportional' &&
    raw.setup.assumptions?.opex_scaling_mode_user_set !== true;

  let opexMigratedYears = normalizedYears;
  if (migratedFromLegacyProportionalOpex) {
    const baseYearRecord = normalizedYears.find((y) => y.tax_year === currentTaxYear);
    const baseYearOpEx =
      baseYearRecord && baseYearRecord.scorp_1120s.operating_expenses > 0
        ? round0(baseYearRecord.scorp_1120s.operating_expenses)
        : 0;
    if (baseYearOpEx > 0) {
      const candidateRatios = Array.from(
        new Set(
          [
            normalizedSetupBase.assumptions.expense_ratio,
            raw.setup.assumptions?.expense_ratio,
            DEFAULT_PROFILE_SEED.default_expense_ratio,
            DEFAULT_PROFILE_SEED.legacy_expense_ratio,
          ].filter((r): r is number => typeof r === 'number' && Number.isFinite(r) && r > 0)
        )
      );
      opexMigratedYears = normalizedYears.map((yr) => {
        if (yr.is_locked_actuals || yr.tax_year <= currentTaxYear) return yr;
        if (yr.scorp_1120s.operating_expenses_override != null) {
          // Preserve explicit user override verbatim
          const ov = round0(Math.max(0, yr.scorp_1120s.operating_expenses_override));
          return yr.scorp_1120s.operating_expenses === ov
            ? yr
            : {
                ...yr,
                scorp_1120s: {
                  ...yr.scorp_1120s,
                  operating_expenses: ov,
                },
              };
        }
        const totalRev = Math.max(
          0,
          yr.scorp_1120s.gross_receipts_revenue ||
            yr.scorp_1120s.ca_revenue + yr.scorp_1120s.az_revenue
        );
        const currentOpEx = round0(Math.max(0, yr.scorp_1120s.operating_expenses));
        const looksAutoScaled =
          totalRev > 0 &&
          candidateRatios.some((r) => Math.abs(currentOpEx - round0(totalRev * r)) <= 2);
        if (looksAutoScaled && currentOpEx !== baseYearOpEx) {
          return {
            ...yr,
            scorp_1120s: {
              ...yr.scorp_1120s,
              operating_expenses: baseYearOpEx,
            },
          };
        }
        return yr;
      });
    }
  }

  // Normalize Setup state_revenue_apportionment & migrate legacy 50/50 default-profile forecast years
  // to the 37% CA / 63% AZ default split while preserving any custom user edits.
  const activeBusinessStates = getActiveBusinessStates(normalizedSetupBase);
  let stateApportionmentConfig = normalizeStateApportionmentConfig(
    raw.setup.state_revenue_apportionment,
    normalizedSetupBase
  );
  let finalYears = opexMigratedYears;

  if (!raw.setup.state_revenue_apportionment && activeBusinessStates.length >= 2) {
    const [pCode, sCode] = activeBusinessStates;
    const forecastNonLocked = normalizedYears.filter(
      (yr) => !yr.is_locked_actuals && yr.tax_year !== raw.setup.anchor_actuals_year
    );

    const isLegacy5050Year = (yr: TaxYearRecord): boolean => {
      const caRev = yr.scorp_1120s.ca_revenue;
      const azRev = yr.scorp_1120s.az_revenue;
      const leg = DEFAULT_PROFILE_SEED.legacy_5050_forecast_revenues[yr.tax_year];
      if (leg && caRev === leg.ca_revenue && azRev === leg.az_revenue) return true;
      return isDefaultSeedEntity && caRev > 0 && Math.abs(caRev - azRev) <= 1;
    };

    const legacy5050Years = isDefaultSeedEntity
      ? forecastNonLocked.filter(isLegacy5050Year)
      : [];

    if (isDefaultSeedEntity && legacy5050Years.length > 0) {
      const seedDefault = { ...DEFAULT_PROFILE_SEED.default_state_revenue_split };
      const yearOverrides: Record<number, Record<string, number>> = {};
      const legacyYearSet = new Set(legacy5050Years.map((y) => y.tax_year));

      // Preserve any custom user-edited non-50/50 forecast years as explicit year overrides
      for (const yr of forecastNonLocked) {
        if (legacyYearSet.has(yr.tax_year)) continue;
        const tot = yr.scorp_1120s.ca_revenue + yr.scorp_1120s.az_revenue;
        if (tot <= 0) continue;
        const pPct = Math.round((yr.scorp_1120s.ca_revenue / tot) * 1000) / 10;
        const sPct = Math.round((100 - pPct) * 10) / 10;
        const defaultPrimary = seedDefault[pCode] ?? 50;
        if (Math.abs(pPct - defaultPrimary) > 0.05) {
          yearOverrides[yr.tax_year] = { [pCode]: pPct, [sCode]: sPct };
        }
      }

      stateApportionmentConfig = normalizeStateApportionmentConfig(
        { default_split: seedDefault, year_overrides: yearOverrides },
        normalizedSetupBase
      );

      const setupWithSplit: SetupConfig = {
        ...normalizedSetupBase,
        state_revenue_apportionment: stateApportionmentConfig,
      };
      finalYears = opexMigratedYears.map((yr) =>
        legacyYearSet.has(yr.tax_year) ? applySetupApportionmentToYear(yr, setupWithSplit) : yr
      );
    } else {
      // Non-default household or default household where user customized all years away from 50/50:
      // infer default split from first positive forecast year and preserve per-year differences.
      const firstPos = forecastNonLocked.find(
        (yr) => yr.scorp_1120s.ca_revenue + yr.scorp_1120s.az_revenue > 0
      );
      const inferredPrimaryPct = firstPos
        ? Math.round(
            (firstPos.scorp_1120s.ca_revenue /
              (firstPos.scorp_1120s.ca_revenue + firstPos.scorp_1120s.az_revenue)) *
              1000
          ) / 10
        : 50;
      const inferredDefault = {
        [pCode]: inferredPrimaryPct,
        [sCode]: Math.round((100 - inferredPrimaryPct) * 10) / 10,
      };
      const yearOverrides: Record<number, Record<string, number>> = {};
      for (const yr of forecastNonLocked) {
        const tot = yr.scorp_1120s.ca_revenue + yr.scorp_1120s.az_revenue;
        if (tot <= 0) continue;
        const pPct = Math.round((yr.scorp_1120s.ca_revenue / tot) * 1000) / 10;
        if (Math.abs(pPct - inferredPrimaryPct) > 0.05) {
          yearOverrides[yr.tax_year] = {
            [pCode]: pPct,
            [sCode]: Math.round((100 - pPct) * 10) / 10,
          };
        }
      }
      stateApportionmentConfig = normalizeStateApportionmentConfig(
        { default_split: inferredDefault, year_overrides: yearOverrides },
        normalizedSetupBase,
        inferredPrimaryPct
      );
    }
  }

  const setupPreExtend: SetupConfig = {
    ...normalizedSetupBase,
    state_revenue_apportionment: stateApportionmentConfig,
  };

  // Seamlessly extend legacy 6-year (2025-2030) saved/imported snapshots to the 7-year rolling window
  // (e.g. appending 2031 derived from 2030 via projectNextYear) without altering existing years.
  const targetForecastLength = Math.max(
    DEFAULT_FORECAST_LENGTH,
    finalYears.length,
    typeof raw.setup.forecast_length === 'number' && Number.isFinite(raw.setup.forecast_length)
      ? Math.round(raw.setup.forecast_length)
      : DEFAULT_FORECAST_LENGTH
  );
  if (finalYears.length > 0 && finalYears.length < targetForecastLength) {
    const extendedYears = [...finalYears];
    while (extendedYears.length < targetForecastLength) {
      const prevYr = extendedYears[extendedYears.length - 1];
      const nextYrNum = prevYr.tax_year + 1;
      const projectedTail = projectNextYear(prevYr, nextYrNum, setupPreExtend);
      if (
        setupPreExtend.workspace_profile_kind === 'blank' &&
        !setupPreExtend.primary_profile?.social_security.receiving
      ) {
        projectedTail.form_1040.ss_bill_mode = 'off';
        projectedTail.form_1040.ss_debra_mode = 'off';
      }
      extendedYears.push(projectedTail);
    }
    finalYears = extendedYears;
  }

  // Sanitize per-year lever dispositions on all profiles; seed OSS 2026–2031 closed 401(k)
  // rationale strictly for the default seed entity when lever_dispositions has not yet been set.
  finalYears = finalYears.map((yr) => {
    const cleanDispositions = sanitizeLeverDispositions(yr.lever_dispositions);
    if (cleanDispositions !== undefined) {
      const emp401k = cleanDispositions.employee_401k_room;
      if (emp401k && emp401k.note.includes('$229,000 IRMAA threshold')) {
        return {
          ...yr,
          lever_dispositions: {
            ...cleanDispositions,
            employee_401k_room: {
              ...emp401k,
              note: emp401k.note.replace(/\$229,000 IRMAA threshold/g, '$231,000 IRMAA threshold'),
            },
          },
        };
      }
      return { ...yr, lever_dispositions: cleanDispositions };
    }
    if (isDefaultSeedEntity && !yr.is_locked_actuals) {
      const seeded = getDefaultSeedLeverDispositionsForYear(yr.tax_year);
      if (seeded) {
        return { ...yr, lever_dispositions: seeded };
      }
    }
    if ('lever_dispositions' in yr) {
      const { lever_dispositions: _omit, ...rest } = yr;
      return rest;
    }
    return yr;
  });

  const finalSetup: SetupConfig = {
    ...setupPreExtend,
    forecast_length: finalYears.length > 0 ? finalYears.length : DEFAULT_FORECAST_LENGTH,
    forecast_years:
      finalYears.length > 0
        ? finalYears.map((y) => y.tax_year)
        : setupPreExtend.forecast_years,
  };

  const hiddenIds = sanitizeHiddenItemIds(raw.schedule_view?.hidden_line_item_ids);
  const projYearRecord =
    finalYears.find((y) => y.tax_year === finalSetup.current_tax_year) ??
    finalYears.find((y) => y.tax_year === 2026) ??
    finalYears[1] ??
    finalYears[0];
  const pnlBalanceSheet = normalizePnlBalanceSheetState(
    raw.pnl_balance_sheet,
    projYearRecord,
    finalSetup
  );
  let normalizedCadence = raw.cadence_forecaster;
  if (normalizedCadence) {
    const needsPensionYeMigration =
      normalizedCadence.balance_sheet?.pension_payable_ye ===
      DEFAULT_PROFILE_SEED.legacy_2026_pension_payable_ye;
    const rawLineOv = normalizedCadence.pnl_line_overrides ?? {};
    const legacySeedOv = DEFAULT_PROFILE_SEED.legacy_2026_cadence_retirement_overrides;
    const hasLegacyRetSeedOv =
      rawLineOv.dbp_contribution?.ytd === undefined &&
      rawLineOv.employer_401k?.ytd === undefined &&
      rawLineOv.dbp_contribution?.remaining === legacySeedOv.dbp_contribution &&
      rawLineOv.employer_401k?.remaining === legacySeedOv.employer_401k;

    if (needsPensionYeMigration || hasLegacyRetSeedOv) {
      const nextOverrides = { ...rawLineOv };
      if (hasLegacyRetSeedOv) {
        delete nextOverrides.dbp_contribution;
        delete nextOverrides.employer_401k;
      }
      normalizedCadence = {
        ...normalizedCadence,
        pnl_line_overrides: nextOverrides,
        balance_sheet: needsPensionYeMigration
          ? {
              ...normalizedCadence.balance_sheet,
              pension_payable_ye: DEFAULT_PROFILE_SEED.default_pension_payable_ye,
            }
          : normalizedCadence.balance_sheet,
      };
    }
  }

  const normalizedPlanningGoals = Array.isArray(raw.planning_goals)
    ? resolvePlanningGoals(raw.planning_goals, finalSetup, finalSetup.current_tax_year)
    : undefined;

  return reconcileDerivedPlannerState({
    ...raw,
    setup: finalSetup,
    years: finalYears,
    ...(normalizedPlanningGoals ? { planning_goals: normalizedPlanningGoals } : {}),
    schedule_view: {
      preset: 'full',
      custom_line_item_ids: [...ALL_SCHEDULE_ITEM_IDS],
      hidden_line_item_ids: hiddenIds,
    },
    pnl_balance_sheet: pnlBalanceSheet,
    ...(normalizedCadence ? { cadence_forecaster: normalizedCadence } : {}),
  });
}
