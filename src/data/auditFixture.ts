import type {
  CadenceForecasterState,
  PlannerState,
  SetupConfig,
  TaxProfileRecord,
  TaxYearRecord,
} from '../types/tax';
import { createInitialPnlBalanceSheetState } from '../engine/pnlBalanceSheet';
import { ALL_SCHEDULE_ITEM_IDS } from '../engine/scheduleCatalog';
import { DEFAULT_EXP_SMOOTH_ALPHA } from '../engine/cadenceEngine';
import { normalizePlannerState } from '../engine/baseline';
import { serializeSingleProfileBackup } from '../engine/profileStore';

/**
 * Deterministic, self-contained QA / Audit JSON scenario fixture.
 * Uses clean round figures and completely synthetic identities ("Meridian Advisory LLC",
 * "Alex & Morgan") with zero overlap with My Profile, Website Sample, or Blank User.
 */
export const AUDIT_FIXTURE_FILENAME = 'qa-audit-fixture-meridian-advisory-2026.json';
export const AUDIT_FIXTURE_PROFILE_NAME =
  'QA Audit Fixture — Meridian Advisory LLC (Alex & Morgan)';

function buildAuditYear(params: {
  taxYear: number;
  isActuals: boolean;
  caRevenue: number;
  azRevenue: number;
  opEx: number;
  primaryW2: number;
  spouseW2: number;
  draws: number;
  dbpStatus: 'active' | 'terminating' | 'terminated';
  dbpContrib: number;
  k401Contrib: number;
  stockBasisBeg: number;
  aaaBeg: number;
  taxableInterest: number;
  ordDiv: number;
  qualDiv: number;
  caWithholding: number;
  azWithholding: number;
  fedWithholding: number;
  fedEst: number;
}): TaxYearRecord {
  const gross = params.caRevenue + params.azRevenue;
  const officerW2 = params.primaryW2 + params.spouseW2;
  const caPct = gross > 0 ? Number((params.caRevenue / gross).toFixed(4)) : 0.4;
  const azPct = gross > 0 ? Number((1 - caPct).toFixed(4)) : 0.6;

  return {
    tax_year: params.taxYear,
    record_mode: params.isActuals ? 'actuals' : 'forecast',
    is_locked_actuals: false,
    form_1040: {
      w2_wages_total: officerW2,
      use_explicit_w2_box1: false,
      taxable_interest: params.taxableInterest,
      tax_exempt_interest: 0,
      ordinary_dividends: params.ordDiv,
      qualified_dividends: params.qualDiv,
      short_term_capital_gain_loss: 0,
      long_term_capital_gain_loss: 0,
      schedule_d_includes_excess_gain: false,
      schedule_1_other_income: 0,
      schedule_1_adjustments_input: 0,
      schedule_k1_ordinary_income: 0, // Reconciled automatically by engine
      schedule_k1_other_items: 0,
      ira_distributions_gross: 0,
      ira_distributions_taxable: 0,
      pensions_and_annuities_gross: 0,
      pensions_and_annuities_taxable: 0,
      social_security_gross: 0,
      health_insurance_premiums: 12000,
      itemized_deductions_input: 24000,
      deduction_method: 'standard',
      federal_tax_withholding: params.fedWithholding,
      federal_estimated_tax_payments: params.fedEst,
    },
    scorp_1120s: {
      entity_id: 'qa-audit-meridian-llc',
      entity_name: 'Meridian Advisory LLC',
      entity_ein: '88-4102930',
      bill_ownership_pct: 50,
      debra_ownership_pct: 50,
      ca_revenue: params.caRevenue,
      az_revenue: params.azRevenue,
      gross_receipts_revenue: gross,
      operating_expenses: params.opEx,
      use_detailed_1120s_deductions: false,
      bill_w2_wages: params.primaryW2,
      debra_w2_wages: params.spouseW2,
      officer_w2_wages: officerW2,
      scorp_distributions_total: params.draws,
      capital_contributions: 0,
      schedule_k_interest_income: 0,
      schedule_k_nondeductible_expenses: 0,
      stock_basis_beginning: params.stockBasisBeg,
      aaa_balance_beginning: params.aaaBeg,
      state_sourcing_breakdown: [
        { state_code: 'CA', apportionment_percent: Math.round(caPct * 100) },
        { state_code: 'AZ', apportionment_percent: Math.round(azPct * 100) },
      ],
      pte_election_active: true,
      auto_sync_k1: true,
    },
    dbp_and_retirement: {
      dbp_plan_id: 'dbp-meridian-qa-01',
      dbp_status: params.dbpStatus,
      dbp_max_deductible_contribution: params.dbpContrib > 0 ? params.dbpContrib + 25000 : 0,
      dbp_actual_contribution: params.dbpContrib,
      dbp_target_termination_year: 2027,
      dbp_rollover_target_account: 'Meridian Traditional IRA Rollover',
      dbp_loan_balance: 0,
      dbp_collateral_requirement: 0,
      qualified_plan_contribution: params.k401Contrib,
      rollover_amount: 0,
      rollover_source_type: 'None',
      annuity_contract_value: 0,
      annuity_payout_amount: 0,
    },
    state_filings: [
      {
        state_code: 'CA',
        residency_status: 'resident',
        residency_start_date: `${params.taxYear}-01-01`,
        residency_end_date: `${params.taxYear}-12-31`,
        residency_day_or_income_ratio: 1,
        state_return_type: 'CA Form 540',
        state_apportionment_factor: caPct,
        state_pte_elected: true,
        other_state_credits_claimed: 0,
        state_tax_withholding_and_estimates: params.caWithholding,
      },
      {
        state_code: 'AZ',
        residency_status: 'non_resident',
        residency_start_date: `${params.taxYear}-01-01`,
        residency_end_date: `${params.taxYear}-12-31`,
        residency_day_or_income_ratio: 0,
        state_return_type: 'AZ Form 140NR',
        state_apportionment_factor: azPct,
        state_pte_elected: true,
        other_state_credits_claimed: 0,
        state_tax_withholding_and_estimates: params.azWithholding,
      },
    ],
  };
}

export function buildDeterministicAuditFixtureProfile(): TaxProfileRecord {
  const setup: SetupConfig = {
    filing_status: 'married_filing_jointly',
    primary_name: 'Alex',
    spouse_name: 'Morgan',
    primary_birth_year: 1962,
    spouse_birth_year: 1963,
    primary_profile: {
      birth_date: '1962-04-15',
      social_security: {
        receiving: false,
        monthly_benefit: 3200,
        suspend_fra_to_70: false,
        suspend_start_year: null,
        resume_age: 70,
      },
      medicare: {
        enrolled: false,
        part_a_monthly: 0,
        part_b_monthly: 185,
        part_d_monthly: 45,
        medigap_plan_g_monthly: 165,
      },
    },
    spouse_profile: {
      birth_date: '1963-09-20',
      social_security: {
        receiving: false,
        monthly_benefit: 2600,
        suspend_fra_to_70: false,
        suspend_start_year: null,
        resume_age: 70,
      },
      medicare: {
        enrolled: false,
        part_a_monthly: 0,
        part_b_monthly: 185,
        part_d_monthly: 45,
        medigap_plan_g_monthly: 165,
      },
    },
    business_name: 'Meridian Advisory LLC',
    business_website: 'meridianadvisory.example',
    business_ein: '88-4102930',
    home_state: 'CA',
    secondary_state: 'AZ',
    workspace_profile_kind: 'custom',
    deduction_method: 'standard',
    custom_itemized_deduction: 24000,
    entity_type: 'scorp_llc',
    has_scorp: true,
    has_ss_medicare: true,
    has_stock_basis: true,
    has_dbp: true,
    dbp_planned_termination_year: 2027,
    post_dbp_profit_sharing_rate: 0.06,
    dbp_actuarial: {
      historical_high_3_w2: 140000,
      boy_assets_anchor: 500000,
      eoy_assets_anchor_override: 575000,
      plan_year_anchor: 8,
      trust_growth_rate: 0.05,
      valuation_interest_rate: 0.05,
    },
    has_401k_or_ira: true,
    has_annuity: false,
    has_pte: true,
    multi_state_active: true,
    residency_change_active: false,
    anchor_actuals_year: 2025,
    current_tax_year: 2026,
    forecast_length: 7,
    forecast_years: [2025, 2026, 2027, 2028, 2029, 2030, 2031],
    assumptions: {
      inflation_rate: 0.025,
      ss_cola_rate: 0.025,
      medicare_inflation_rate: 0.05,
      irmaa_threshold_growth_rate: 0.03,
      revenue_growth_rate: 0.03,
      wage_growth_rate: 0.025,
      investment_growth_rate: 0.04,
      expense_ratio: 0.13,
      opex_scaling_mode: 'revenue_proportional',
    },
    irmaa_threshold_overrides: {},
  };

  const years: TaxYearRecord[] = [
    buildAuditYear({
      taxYear: 2025,
      isActuals: true,
      caRevenue: 120000,
      azRevenue: 180000,
      opEx: 40000,
      primaryW2: 60000,
      spouseW2: 60000,
      draws: 60000,
      dbpStatus: 'active',
      dbpContrib: 50000,
      k401Contrib: 7200,
      stockBasisBeg: 100000,
      aaaBeg: 100000,
      taxableInterest: 4000,
      ordDiv: 6000,
      qualDiv: 4500,
      caWithholding: 10000,
      azWithholding: 3500,
      fedWithholding: 24000,
      fedEst: 8000,
    }),
    buildAuditYear({
      taxYear: 2026,
      isActuals: false,
      caRevenue: 140000,
      azRevenue: 210000,
      opEx: 45000,
      primaryW2: 70000,
      spouseW2: 70000,
      draws: 75000,
      dbpStatus: 'active',
      dbpContrib: 60000,
      k401Contrib: 8400,
      stockBasisBeg: 100000,
      aaaBeg: 100000,
      taxableInterest: 4200,
      ordDiv: 6200,
      qualDiv: 4600,
      caWithholding: 11000,
      azWithholding: 4000,
      fedWithholding: 26000,
      fedEst: 10000,
    }),
    buildAuditYear({
      taxYear: 2027,
      isActuals: false,
      caRevenue: 144000,
      azRevenue: 216000,
      opEx: 46000,
      primaryW2: 70000,
      spouseW2: 70000,
      draws: 80000,
      dbpStatus: 'terminating',
      dbpContrib: 55000,
      k401Contrib: 8400,
      stockBasisBeg: 100000,
      aaaBeg: 100000,
      taxableInterest: 4400,
      ordDiv: 6400,
      qualDiv: 4800,
      caWithholding: 11500,
      azWithholding: 4200,
      fedWithholding: 26000,
      fedEst: 10000,
    }),
    buildAuditYear({
      taxYear: 2028,
      isActuals: false,
      caRevenue: 148000,
      azRevenue: 222000,
      opEx: 48000,
      primaryW2: 72000,
      spouseW2: 72000,
      draws: 90000,
      dbpStatus: 'terminated',
      dbpContrib: 0,
      k401Contrib: 8640,
      stockBasisBeg: 100000,
      aaaBeg: 100000,
      taxableInterest: 4600,
      ordDiv: 6600,
      qualDiv: 5000,
      caWithholding: 12000,
      azWithholding: 4400,
      fedWithholding: 28000,
      fedEst: 12000,
    }),
    buildAuditYear({
      taxYear: 2029,
      isActuals: false,
      caRevenue: 152000,
      azRevenue: 228000,
      opEx: 49500,
      primaryW2: 74000,
      spouseW2: 74000,
      draws: 95000,
      dbpStatus: 'terminated',
      dbpContrib: 0,
      k401Contrib: 8880,
      stockBasisBeg: 100000,
      aaaBeg: 100000,
      taxableInterest: 4800,
      ordDiv: 6800,
      qualDiv: 5200,
      caWithholding: 12500,
      azWithholding: 4600,
      fedWithholding: 29000,
      fedEst: 12000,
    }),
    buildAuditYear({
      taxYear: 2030,
      isActuals: false,
      caRevenue: 156000,
      azRevenue: 234000,
      opEx: 51000,
      primaryW2: 76000,
      spouseW2: 76000,
      draws: 100000,
      dbpStatus: 'terminated',
      dbpContrib: 0,
      k401Contrib: 9120,
      stockBasisBeg: 100000,
      aaaBeg: 100000,
      taxableInterest: 5000,
      ordDiv: 7000,
      qualDiv: 5400,
      caWithholding: 13000,
      azWithholding: 4800,
      fedWithholding: 30000,
      fedEst: 12000,
    }),
    buildAuditYear({
      taxYear: 2031,
      isActuals: false,
      caRevenue: 160000,
      azRevenue: 240000,
      opEx: 52500,
      primaryW2: 78000,
      spouseW2: 78000,
      draws: 105000,
      dbpStatus: 'terminated',
      dbpContrib: 0,
      k401Contrib: 9360,
      stockBasisBeg: 100000,
      aaaBeg: 100000,
      taxableInterest: 5200,
      ordDiv: 7200,
      qualDiv: 5600,
      caWithholding: 13500,
      azWithholding: 5000,
      fedWithholding: 31000,
      fedEst: 12000,
    }),
  ];

  const yr2026 = years[1];
  const pnlState = createInitialPnlBalanceSheetState(yr2026, 100000, setup);
  const cadenceState: CadenceForecasterState = {
    projection_year: 2026,
    source_label: 'QA Audit Fixture (Meridian Advisory LLC 2026)',
    ledger_format: 'transaction_list',
    as_of_date: '2026-09-30',
    exp_smooth_alpha: DEFAULT_EXP_SMOOTH_ALPHA,
    exp_smooth_day_fraction: false,
    grouping_mode: 'category',
    payee_aliases: [],
    transactions: [],
    stream_overrides: {},
    pnl_line_overrides: {
      ca_revenue: { ytd: 105000, remaining: 35000 },
      az_revenue: { ytd: 157500, remaining: 52500 },
      bill_officer_w2: { ytd: 52500, remaining: 17500 },
      debra_salaries_wages: { ytd: 52500, remaining: 17500 },
      sehi_medicare: { ytd: 9000, remaining: 3000 },
      payroll_taxes: { ytd: 8662.5, remaining: 2887.5 },
      other_deductions: { ytd: 33750, remaining: 11250 },
    },
    balance_sheet: {
      as_of_date: '2026-09-30',
      operating_cash_beg: 85000,
      operating_cash_ytd: 112000,
      operating_cash_ye_override: null,
      pension_payable_beg: 50000,
      pension_payable_ytd: 0,
      pension_payable_ye: 60000,
      cc_ap_beg: 4000,
      cc_ap_ytd: 3500,
      cc_ap_ye: 3500,
      member_draws_ytd: 55000,
      member_draws_remaining: 20000,
      capital_contributions_ytd: 0,
      capital_contributions_remaining: 0,
      beginning_stock_basis_override: null,
    },
  };

  const rawState: PlannerState = {
    setup,
    years,
    archived_years: [],
    schedule_view: {
      preset: 'full',
      custom_line_item_ids: [...ALL_SCHEDULE_ITEM_IDS],
      hidden_line_item_ids: [],
    },
    pnl_balance_sheet: pnlState,
    cadence_forecaster: cadenceState,
  };

  const normalizedState = normalizePlannerState(rawState);

  return {
    id: 'qa-audit-fixture-meridian-v1',
    name: AUDIT_FIXTURE_PROFILE_NAME,
    entity_name: 'Meridian Advisory LLC',
    entity_ein: '88-4102930',
    notes:
      'Deterministic QA audit fixture with round CA/AZ S-Corp revenue ($350k in 2026), DBP terminating in 2027, PTE ON, and synced Cadence/P&L.',
    created_at: '2026-01-15T12:00:00.000Z',
    updated_at: '2026-01-15T12:00:00.000Z',
    state: normalizedState,
  };
}

export function buildDeterministicAuditFixtureJson(): string {
  return serializeSingleProfileBackup(
    buildDeterministicAuditFixtureProfile(),
    '2026-01-15T12:00:00.000Z',
    { preserveProfileLabel: true }
  );
}
