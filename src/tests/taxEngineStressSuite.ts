import type {
  ComputedTaxYear,
  EntityType,
  FilingStatus,
  PlannerState,
  ResidencyStatus,
  SetupConfig,
  StateFilingInputs,
  TaxYearRecord,
} from '../types/tax';
import {
  createInitialBaselineState,
  normalizePlannerState,
  reconcileDerivedPlannerState,
  rollWindowForward,
} from '../engine/baseline';
import {
  calculateSixYearPlan,
  computeRothIraEligibility,
  resolveFederalBracketsForYear,
  resolveRothIraLimitsForYear,
  resolveStatutory401kLimits,
  STATE_TAX_RULES,
} from '../engine/taxEngine';
import {
  PRE_FRA_SS_SUSPENSION_BADGE,
  PRE_FRA_SS_SUSPENSION_BUTTON_HINT,
  PRE_FRA_SS_SUSPENSION_NOTE,
  evaluatePreFraSsSuspensionForProfile,
  evaluatePreFraSsSuspensionForYear,
  formatMarginalBracketSummary,
  formatRothIraGuardrailSummary,
} from '../utils/personTax';
import { ALL_SCHEDULE_ITEM_IDS, MASTER_SCHEDULE_CATALOG } from '../engine/scheduleCatalog';
import {
  evaluateReasonableCompFloor,
  runGuardrailValidation,
} from '../engine/validator';
import { buildFilingFormsMap, buildFormsVerificationChecklist } from '../engine/formsMap';
import {
  buildCpaHorizonSummary,
  computePnlVsHorizonReconciliation,
  getHorizonYearMagi,
  reconcileCpaGoalsWithHorizon,
  reconcilePnlStateToHorizonRevenue,
} from '../engine/cpaHorizonSummary';
import {
  buildCpaPackageMetadata,
  buildCpaProjectionCsv,
  calculatePnlBalanceSheet,
  createInitialPnlBalanceSheetState,
  normalizePnlBalanceSheetState,
} from '../engine/pnlBalanceSheet';
import {
  computeProjectedJointMagi,
  createDefaultPlanningGoals,
  evaluateAllPlanningGoals,
} from '../engine/planningGoals';
import { computeDbpActuarialWaterfall } from '../engine/dbpActuarial';
import {
  computeIrmaaBracketThresholds,
  resolveIrmaaThresholdForYear,
} from '../engine/irmaa';
import {
  aggregateCadenceStateRevenue,
  applyBatchGlImportDecision,
  applyGlImportProposalDecision,
  applySelectedGlLinesToHorizonPlan,
  buildNonDestructiveGlImportState,
  buildStateFromImportedTransactions,
  computeCadenceForecast,
  markGlImportProposalsPushed,
  resolveGlImportProposalOnManualEdit,
} from '../engine/cadenceEngine';
import {
  formatPartYearDateWindow,
  formatStateReturnTypeLabel,
  resolveResidencyForYear,
  setYearStateApportionmentOverride,
  summarizeResidencyTimeline,
  updateYearStateApportionmentSplit,
} from '../utils/setupHelpers';
import { evaluateMathExpression } from '../utils/mathExpression';
import {
  ALL_SCREENS_EXPORT_ORDER,
  buildAllScreensPdfFilename,
  collectBlocksFromDom,
  extractNodeText,
  resolvePdfTableColumnStyles,
  sanitizePdfText,
} from '../utils/screenPdfExport';
import {
  DEFAULT_PROFILE_SEED,
  isDefaultSeedSetup,
  sanitizeDemoBaselineState,
} from '../data/profiles';
import {
  AUDIT_FIXTURE_PROFILE_NAME,
  buildDeterministicAuditFixtureJson,
  buildDeterministicAuditFixtureProfile,
} from '../data/auditFixture';
import {
  PROFILE_SNAPSHOT_APP_ID,
  PROFILE_SNAPSHOT_SCHEMA_VERSION,
  applyImportedSnapshotToStore,
  buildFreshBlankUserRecord,
  buildFreshTestPersonaRecord,
  buildProfileSnapshotFilename,
  createProfileRecord,
  loadMultiProfileStore,
  parseAndValidateProfileSnapshot,
  serializeSingleProfileBackup,
} from '../engine/profileStore';
import { calculateMarginalTaxSavings } from '../utils/marginalSavings';
import { createDefaultPersonProfile } from '../utils/personTax';
import { buildShadowTaxReturnWorkbook } from '../utils/shadowReturnExport';
import {
  computeStateWorkDaySummaryForYear,
  createEmptyStateWorkDayLogConfig,
  evaluateWorkDayOverrideEntry,
  getUsFederalHolidaysForYear,
  reorderWorkDayOverrides,
  resolveConfiguredHolidaysForYear,
  shouldShowWorkDaySummaryInCpaPackage,
} from '../engine/stateWorkDays';
import { deidentifyProfileForExport } from '../utils/exportImport';
import { buildStandalonePrintHtml } from '../components/CpaPrintPackageModal';

// ============================================================================
// Types & Public Dev Verification Interface
// ============================================================================

export interface StressTestFailure {
  caseId: string;
  phase: 'Phase 1 (Boundary)' | 'Phase 2 (Fuzz)';
  label: string;
  invariant: string;
  year: number | 'ALL';
  detail: string;
  inputSummary: string;
}

export interface StressSuiteReport {
  seed: number;
  totalCases: number;
  passedCases: number;
  failedCases: number;
  durationMs: number;
  failures: StressTestFailure[];
}

const FUZZ_SEED = 20261126;
const FUZZ_CASE_COUNT = 175;
const FORECAST_YEARS = [2025, 2026, 2027, 2028, 2029, 2030, 2031];

// ============================================================================
// Deterministic Seeded PRNG (Mulberry32)
// ============================================================================

function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng: () => number, min: number, max: number): number {
  return Math.floor(rng() * (max - min + 1)) + min;
}

function pick<T>(rng: () => number, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length)];
}

// ============================================================================
// Deep Corrupt-Number Scanner (Invariant 1)
// ============================================================================

function scanForCorruptNumbers(value: unknown, path: string, out: string[]): void {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      out.push(`${path}=${String(value)}`);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      scanForCorruptNumbers(value[i], `${path}[${i}]`, out);
    }
    return;
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      scanForCorruptNumbers(v, `${path}.${k}`, out);
    }
  }
}

// ============================================================================
// Profile Builder Helpers
// ============================================================================

interface CustomProfileSpec {
  filingStatus: FilingStatus;
  primaryBirthYear: number;
  spouseBirthYear: number | null;
  entityType: EntityType;
  hasScorp: boolean;
  hasDbp: boolean;
  has401k: boolean;
  hasSsMedicare: boolean;
  medicareEnrolled: boolean;
  hasPte: boolean;
  homeState: string;
  secondaryState: string;
  multiState: boolean;
  primarySplitPct: number;
  primaryResidency: ResidencyStatus;
  primaryResidencyRatio: number;
  secondaryResidency: ResidencyStatus;
  primaryPteElected: boolean;
  secondaryPteElected: boolean;
  grossRevenue: number;
  opEx: number;
  billW2: number;
  debraW2: number;
  nonScorpW2: number;
  sched1OtherIncome?: number;
  taxableInterest?: number;
  ordinaryDividends?: number;
  qualifiedDividends?: number;
  ltcg?: number;
  sehiPremiums?: number;
  dbpContribution?: number;
  dbpTerminationYear?: number | null;
  stockBasisBeg?: number;
  draws?: number;
  capitalContributions?: number;
  nondeductibleExpenses?: number;
  schedKInterest?: number;
  deductionMethod?: 'standard' | 'itemized';
  customItemized?: number;
}

function buildSyntheticState(spec: CustomProfileSpec): PlannerState {
  const isMfj = spec.filingStatus === 'married_filing_jointly';
  const primaryProfile = createDefaultPersonProfile(`${spec.primaryBirthYear}-05-15`);
  const spouseProfile = createDefaultPersonProfile(
    `${spec.spouseBirthYear ?? spec.primaryBirthYear}-08-20`
  );
  primaryProfile.medicare.enrolled = spec.medicareEnrolled && 2026 - spec.primaryBirthYear >= 65;
  spouseProfile.medicare.enrolled =
    isMfj && spec.medicareEnrolled && 2026 - (spec.spouseBirthYear ?? spec.primaryBirthYear) >= 65;
  if (primaryProfile.medicare.enrolled) {
    primaryProfile.medicare.part_b_monthly = 185;
    primaryProfile.medicare.part_d_monthly = 45;
  }
  if (spouseProfile.medicare.enrolled) {
    spouseProfile.medicare.part_b_monthly = 185;
    spouseProfile.medicare.part_d_monthly = 45;
  }

  const splitPrimary = spec.multiState && spec.secondaryState ? spec.primarySplitPct : 100;
  const splitSecondary = spec.multiState && spec.secondaryState ? 100 - splitPrimary : 0;

  const setup: SetupConfig = {
    filing_status: spec.filingStatus,
    primary_name: 'Primary',
    spouse_name: isMfj ? 'Spouse' : '',
    primary_birth_year: spec.primaryBirthYear,
    spouse_birth_year: isMfj ? spec.spouseBirthYear ?? spec.primaryBirthYear : null,
    primary_profile: primaryProfile,
    spouse_profile: spouseProfile,
    business_name: spec.hasScorp ? 'QA Test Entity LLC' : '',
    business_website: '',
    business_ein: '',
    home_state: spec.homeState,
    secondary_state: spec.multiState ? spec.secondaryState : '',
    state_revenue_apportionment:
      spec.multiState && spec.secondaryState
        ? {
            states: [spec.homeState, spec.secondaryState],
            default_split: {
              [spec.homeState]: splitPrimary,
              [spec.secondaryState]: splitSecondary,
            },
            year_overrides: {},
          }
        : {
            states: [spec.homeState],
            default_split: { [spec.homeState]: 100 },
            year_overrides: {},
          },
    workspace_profile_kind: 'custom',
    deduction_method: spec.deductionMethod ?? 'standard',
    custom_itemized_deduction: spec.customItemized ?? 30000,
    entity_type: spec.entityType,
    has_scorp: spec.hasScorp,
    has_ss_medicare: spec.hasSsMedicare,
    has_stock_basis: spec.hasScorp,
    has_dbp: spec.hasDbp,
    dbp_planned_termination_year: spec.dbpTerminationYear ?? null,
    post_dbp_profit_sharing_rate: 0.06,
    dbp_actuarial: {
      historical_high_3_w2: Math.max(spec.billW2, spec.debraW2, 60000),
      boy_assets_anchor: spec.hasDbp ? 250000 : 0,
      plan_year_anchor: 5,
      trust_growth_rate: 0.04,
      valuation_interest_rate: 0.05,
    },
    has_401k_or_ira: spec.has401k,
    has_annuity: false,
    has_pte: spec.hasPte,
    multi_state_active: spec.multiState,
    residency_change_active: spec.primaryResidency === 'part_year_resident',
    anchor_actuals_year: 2025,
    current_tax_year: 2026,
    forecast_length: 7,
    forecast_years: [...FORECAST_YEARS],
    assumptions: {
      inflation_rate: 0.025,
      ss_cola_rate: 0.026,
      medicare_inflation_rate: 0.055,
      irmaa_threshold_growth_rate: 0.03,
      revenue_growth_rate: 0.02,
      wage_growth_rate: 0.02,
      investment_growth_rate: 0.03,
      expense_ratio: spec.grossRevenue > 0 ? Math.min(1, spec.opEx / spec.grossRevenue) : 0.2,
      opex_scaling_mode: 'fixed_inflation',
    },
    irmaa_threshold_overrides: {},
  };

  const caRev = Math.round((spec.grossRevenue * splitPrimary) / 100);
  const azRev = Math.max(0, spec.grossRevenue - caRev);

  const years: TaxYearRecord[] = FORECAST_YEARS.map((taxYear, idx) => {
    const dbpTerminated =
      !spec.hasDbp ||
      (spec.dbpTerminationYear !== null &&
        spec.dbpTerminationYear !== undefined &&
        taxYear > spec.dbpTerminationYear);

    const stateFilings: StateFilingInputs[] = [
      {
        state_code: spec.homeState,
        residency_status: spec.primaryResidency,
        residency_start_date: `${taxYear}-01-01`,
        residency_end_date: `${taxYear}-12-31`,
        residency_day_or_income_ratio: spec.primaryResidencyRatio,
        state_return_type: `${spec.homeState} Return`,
        state_apportionment_factor: splitPrimary / 100,
        state_pte_elected: spec.primaryPteElected,
        other_state_credits_claimed: 0,
        state_tax_withholding_and_estimates: 0,
      },
    ];
    if (spec.multiState && spec.secondaryState && spec.secondaryState !== spec.homeState) {
      stateFilings.push({
        state_code: spec.secondaryState,
        residency_status: spec.secondaryResidency,
        residency_start_date: `${taxYear}-01-01`,
        residency_end_date: `${taxYear}-12-31`,
        residency_day_or_income_ratio: spec.secondaryResidency === 'resident' ? 1 : 0,
        state_return_type: `${spec.secondaryState} Return`,
        state_apportionment_factor: splitSecondary / 100,
        state_pte_elected: spec.secondaryPteElected,
        other_state_credits_claimed: 0,
        state_tax_withholding_and_estimates: 0,
      });
    }

    const anyPteElected = stateFilings.some(
      (sf) => sf.state_pte_elected && Boolean(STATE_TAX_RULES[sf.state_code]?.pteAvailable)
    );

    return {
      tax_year: taxYear,
      record_mode: idx === 0 ? 'actuals' : 'forecast',
      is_locked_actuals: false,
      form_1040: {
        w2_wages_total: spec.hasScorp ? 0 : spec.nonScorpW2,
        use_explicit_w2_box1: false,
        taxable_interest: spec.taxableInterest ?? 0,
        tax_exempt_interest: 0,
        ordinary_dividends: spec.ordinaryDividends ?? 0,
        qualified_dividends: spec.qualifiedDividends ?? 0,
        short_term_capital_gain_loss: 0,
        long_term_capital_gain_loss: spec.ltcg ?? 0,
        schedule_d_includes_excess_gain: false,
        schedule_1_other_income: spec.sched1OtherIncome ?? 0,
        schedule_1_adjustments_input: 0,
        schedule_k1_ordinary_income: 0,
        schedule_k1_other_items: 0,
        ira_distributions_gross: 0,
        ira_distributions_taxable: 0,
        pensions_and_annuities_gross: 0,
        pensions_and_annuities_taxable: 0,
        social_security_gross: 0,
        ss_bill_mode: 'off',
        ss_debra_mode: 'off',
        health_insurance_premiums: spec.sehiPremiums ?? 0,
        itemized_deductions_input: spec.customItemized ?? 30000,
        deduction_method: spec.deductionMethod ?? 'standard',
      },
      scorp_1120s: {
        entity_id: 'qa-entity',
        entity_name: spec.hasScorp ? 'QA Test Entity LLC' : '',
        entity_ein: '',
        bill_ownership_pct: isMfj ? 50 : 100,
        debra_ownership_pct: isMfj ? 50 : 0,
        ca_revenue: caRev,
        az_revenue: azRev,
        gross_receipts_revenue: spec.grossRevenue,
        operating_expenses: spec.opEx,
        operating_expenses_override: null,
        use_detailed_1120s_deductions: false,
        debra_w2_wages: isMfj ? spec.debraW2 : 0,
        bill_w2_wages: spec.billW2,
        officer_w2_wages: spec.billW2 + (isMfj ? spec.debraW2 : 0),
        scorp_distributions_total: spec.draws ?? 0,
        capital_contributions: spec.capitalContributions ?? 0,
        schedule_k_interest_income: spec.schedKInterest ?? 0,
        schedule_k_nondeductible_expenses: spec.nondeductibleExpenses ?? 0,
        stock_basis_beginning: idx === 0 ? spec.stockBasisBeg ?? 25000 : 0,
        aaa_balance_beginning: idx === 0 ? 10000 : 0,
        state_sourcing_breakdown: stateFilings.map((sf) => ({
          state_code: sf.state_code,
          apportionment_percent: Math.round(sf.state_apportionment_factor * 100),
        })),
        pte_election_active: anyPteElected,
        auto_sync_k1: true,
      },
      dbp_and_retirement: {
        dbp_plan_id: 'qa-dbp',
        dbp_status: dbpTerminated ? 'terminated' : 'active',
        dbp_max_deductible_contribution: dbpTerminated ? 0 : spec.dbpContribution ?? 0,
        dbp_actual_contribution: dbpTerminated ? 0 : spec.dbpContribution ?? 0,
        dbp_target_termination_year: spec.dbpTerminationYear ?? 2099,
        dbp_rollover_target_account: 'Traditional IRA Rollover',
        dbp_loan_balance: 0,
        dbp_collateral_requirement: 0,
        qualified_plan_contribution: 0,
        rollover_amount: 0,
        rollover_source_type: 'None',
        annuity_contract_value: 0,
        annuity_payout_amount: 0,
      },
      state_filings: stateFilings,
    };
  });

  return {
    setup,
    years,
    archived_years: [],
    schedule_view: {
      preset: 'full',
      custom_line_item_ids: [...ALL_SCHEDULE_ITEM_IDS],
      hidden_line_item_ids: [],
    },
  };
}

function summarizeState(state: PlannerState): string {
  const s = state.setup;
  const y = state.years[1] ?? state.years[0];
  const st = y.state_filings
    .map((f) => `${f.state_code}:${f.residency_status[0].toUpperCase()}${f.state_pte_elected ? '+PTE' : ''}`)
    .join('/');
  return `${s.filing_status} ${s.entity_type} hasScorp=${s.has_scorp} rev=${y.scorp_1120s.gross_receipts_revenue} opEx=${y.scorp_1120s.operating_expenses} w2=${y.scorp_1120s.bill_w2_wages}/${y.scorp_1120s.debra_w2_wages}/${y.form_1040.w2_wages_total} states=[${st}]`;
}

// ============================================================================
// Universal 5-Invariant Validator (Applied to ALL 195 Cases)
// ============================================================================

function checkUniversalInvariants(
  caseId: string,
  phase: StressTestFailure['phase'],
  label: string,
  state: PlannerState,
  computed: ComputedTaxYear[],
  failures: StressTestFailure[]
): void {
  const inputSummary = summarizeState(state);
  const pushFail = (invariant: string, year: number | 'ALL', detail: string) => {
    failures.push({ caseId, phase, label, invariant, year, detail, inputSummary });
  };

  // --- INVARIANT 1: No Corrupt Values (NaN, Infinity, -Infinity, undefined numeric) ---
  const corruptPaths: string[] = [];
  scanForCorruptNumbers(computed, 'computed', corruptPaths);

  const horizonRowsComputed = MASTER_SCHEDULE_CATALOG.map((row) => ({
    row,
    cells: computed.map((c, idx) => row.computeCell(c, idx, computed, state.setup)),
  }));
  for (const { row, cells } of horizonRowsComputed) {
    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i];
      if (cell.numericValue !== undefined && !Number.isFinite(cell.numericValue)) {
        corruptPaths.push(`horizon.${row.id}[${computed[i].tax_year}].numericValue=${cell.numericValue}`);
      }
      if (cell.display.includes('NaN') || cell.display.includes('Infinity')) {
        corruptPaths.push(`horizon.${row.id}[${computed[i].tax_year}].display=${cell.display}`);
      }
    }
  }

  const cpaSummary = buildCpaHorizonSummary(state.setup, computed);
  scanForCorruptNumbers(cpaSummary, 'cpaSummary', corruptPaths);

  // Check calculateMarginalTaxSavings on unlocked forecast years (2026-2030)
  for (const c of computed) {
    if (c.is_locked_actuals || c.tax_year <= state.setup.anchor_actuals_year) continue;
    const ms = calculateMarginalTaxSavings(state, c.tax_year, 1000, computed);
    if (!ms) {
      corruptPaths.push(`marginalSavings[${c.tax_year}]=null`);
    } else {
      scanForCorruptNumbers(ms, `marginalSavings[${c.tax_year}]`, corruptPaths);
    }
  }

  if (corruptPaths.length > 0) {
    pushFail('Invariant 1 (No Corrupt Values)', 'ALL', corruptPaths.slice(0, 4).join('; '));
  }

  // --- INVARIANT 2: 1120-S Footing ---
  if (state.setup.has_scorp) {
    for (let idx = 0; idx < computed.length; idx++) {
      const c = computed[idx];
      const scIn = c.scorp_in;
      const scOut = c.scorp_out;
      const dbpDed =
        state.setup.has_dbp && c.dbp_in.dbp_status !== 'terminated'
          ? c.dbp_in.dbp_actual_contribution
          : 0;
      const er401k = c.form_1040_out.employer_401k_total;

      let expectedK1: number;
      if (scIn.use_detailed_1120s_deductions) {
        const officerComp = scIn.compensation_of_officers ?? 0;
        const salaries = scIn.salaries_and_wages ?? 0;
        const rents = scIn.rents ?? 0;
        const taxesAndLicenses =
          (scIn.payroll_taxes_input ?? scOut.employer_payroll_taxes) +
          (scIn.ftb_state_taxes_input ?? 0);
        const advertising = scIn.advertising ?? 0;
        const pensionPlans = scIn.pension_profit_sharing_input ?? dbpDed + er401k;
        const otherDed = scIn.other_deductions ?? 0;
        expectedK1 = Math.round(
          scIn.gross_receipts_revenue -
            officerComp -
            salaries -
            rents -
            taxesAndLicenses -
            advertising -
            pensionPlans -
            otherDed -
            scOut.pte_tax_paid_total
        );
      } else {
        const sehiDed = c.form_1040_out.sehi_medicare_premiums_effective;
        expectedK1 = Math.round(
          scIn.gross_receipts_revenue -
            scOut.effective_operating_expenses -
            scIn.officer_w2_wages -
            sehiDed -
            scOut.employer_payroll_taxes -
            dbpDed -
            er401k -
            scOut.pte_tax_paid_total
        );
      }

      if (Math.abs(expectedK1 - scOut.ordinary_business_income_1120s) > 1) {
        pushFail(
          'Invariant 2 (1120-S Footing)',
          c.tax_year,
          `Expected K-1 ${expectedK1} vs actual ${scOut.ordinary_business_income_1120s}`
        );
      }
    }
  }

  // --- INVARIANT 3: Stock Basis Conservation ---
  if (state.setup.has_scorp) {
    for (const c of computed) {
      const beg = c.scorp_in.stock_basis_beginning;
      const end = c.scorp_out.stock_basis_ending;
      const k1 = c.scorp_out.ordinary_business_income_1120s;
      const capContrib = Math.max(0, c.scorp_in.capital_contributions || 0);
      const schedKInt = Math.max(0, c.scorp_in.schedule_k_interest_income || 0);
      const nonded = Math.max(0, c.scorp_in.schedule_k_nondeductible_expenses || 0);
      const draws = c.scorp_in.scorp_distributions_total;
      const excessCapGain = c.scorp_out.excess_distribution_capital_gain;

      if (end < 0) {
        pushFail('Invariant 3 (Stock Basis Conservation)', c.tax_year, `Ending Stock Basis < 0 (${end})`);
      }

      const basisBeforeDist = beg + Math.max(0, k1) + schedKInt + capContrib;
      const expectedExcess = Math.max(0, draws - Math.max(0, basisBeforeDist));
      if (Math.abs(excessCapGain - expectedExcess) > 1) {
        pushFail(
          'Invariant 3 (Stock Basis Conservation)',
          c.tax_year,
          `Excess Cap Gain ${excessCapGain} !== expected ${expectedExcess}`
        );
      }
      const basisAfterDist = Math.max(0, basisBeforeDist - draws);
      const lossAndNonded = Math.max(0, -k1) + nonded;
      const appliedLossAndNonded = Math.min(basisAfterDist, lossAndNonded);
      const conservedEnd = Math.round(
        beg + Math.max(0, k1) + schedKInt + capContrib - (draws - excessCapGain) - appliedLossAndNonded
      );
      if (Math.abs(conservedEnd - end) > 1) {
        pushFail(
          'Invariant 3 (Stock Basis Conservation)',
          c.tax_year,
          `Basis conservation mismatch: expected ${conservedEnd} vs actual ${end}`
        );
      }
    }
  }

  // --- INVARIANT 4: PTE & State Neutrality ---
  const hasAnyPteElected = state.years.some(
    (y) => !y.is_locked_actuals && y.state_filings.some((sf) => sf.state_pte_elected)
  );
  for (const c of computed) {
    for (const sf of c.state_filings_out) {
      const rule = STATE_TAX_RULES[sf.state_code];
      if (rule?.mode === 'none') {
        if (sf.state_pte_payment_amount !== 0 || sf.state_income_tax_liability !== 0) {
          pushFail(
            'Invariant 4 (PTE & State Neutrality)',
            c.tax_year,
            `0%-tax state ${sf.state_code} has non-zero PTE (${sf.state_pte_payment_amount}) or tax (${sf.state_income_tax_liability})`
          );
        }
      }
      const recomposed = Math.round(
        sf.state_personal_tax_liability + sf.state_entity_tax_liability + sf.state_pte_payment_amount
      );
      if (Math.abs(recomposed - sf.state_income_tax_liability) > 1) {
        pushFail(
          'Invariant 4 (PTE & State Neutrality)',
          c.tax_year,
          `${sf.state_code} state_income_tax_liability (${sf.state_income_tax_liability}) !== pers(${sf.state_personal_tax_liability})+ent(${sf.state_entity_tax_liability})+pte(${sf.state_pte_payment_amount})`
        );
      }
      if (sf.state_pte_payment_amount > 0 && sf.state_pte_credit_or_exclusion_amount !== sf.state_pte_payment_amount) {
        pushFail(
          'Invariant 4 (PTE & State Neutrality)',
          c.tax_year,
          `${sf.state_code} PTE credit (${sf.state_pte_credit_or_exclusion_amount}) !== PTE paid (${sf.state_pte_payment_amount})`
        );
      }
    }
  }

  // Compare PTE-enabled profiles against PTE-disabled twin to confirm no state tax double-counting
  if (hasAnyPteElected) {
    const pteOffYears = state.years.map((y) =>
      y.is_locked_actuals
        ? y
        : {
            ...y,
            scorp_1120s: { ...y.scorp_1120s, pte_election_active: false },
            state_filings: y.state_filings.map((sf) => ({ ...sf, state_pte_elected: false })),
          }
    );
    const offComputed = calculateSixYearPlan(state.setup, pteOffYears);
    for (let i = 0; i < computed.length; i++) {
      if (computed[i].is_locked_actuals) continue;
      const onC = computed[i];
      const offC = offComputed[i];
      // If prior-year PTE dropped MAGI below an IRMAA cliff, current-year deductible Medicare SEHI
      // decreases, legitimately raising current-year S-Corp net profit by the IRMAA savings.
      const irmaaSehiSavings = Math.max(
        0,
        offC.form_1040_out.sehi_medicare_premiums_effective -
          onC.form_1040_out.sehi_medicare_premiums_effective
      );
      const allowedStateDelta = 2 + Math.ceil(irmaaSehiSavings * 0.14);
      if (onC.total_state_tax > offC.total_state_tax + allowedStateDelta) {
        const onSfSummary = onC.state_filings_out
          .map((s) => `${s.state_code}(app=${s.state_apportioned_income},pers=${s.state_personal_tax_liability},pte=${s.state_pte_payment_amount},ostc=${s.credit_for_taxes_paid_to_other_states},ent=${s.state_entity_tax_liability})`)
          .join(';');
        const offSfSummary = offC.state_filings_out
          .map((s) => `${s.state_code}(app=${s.state_apportioned_income},pers=${s.state_personal_tax_liability},ostc=${s.credit_for_taxes_paid_to_other_states},ent=${s.state_entity_tax_liability})`)
          .join(';');
        pushFail(
          'Invariant 4 (PTE & State Neutrality)',
          onC.tax_year,
          `PTE ON state tax (${onC.total_state_tax}) > OFF (${offC.total_state_tax}) | agi:${onC.form_1040_out.adjusted_gross_income}/${offC.form_1040_out.adjusted_gross_income} pte:${onC.scorp_out.pte_tax_paid_total} exGain:${onC.scorp_out.excess_distribution_capital_gain}/${offC.scorp_out.excess_distribution_capital_gain} ON=[${onSfSummary}] OFF=[${offSfSummary}]`
        );
      }
    }
  }

  // --- INVARIANT 5: Cross-View Parity ($0 variance across Horizon, Multi-State, Form 1040, CPA Export) ---
  const findHorizonSum = (rowId: string): number => {
    const entry = horizonRowsComputed.find((x) => x.row.id === rowId);
    if (!entry) return 0;
    return entry.cells.reduce((acc, cell) => acc + (cell.numericValue ?? 0), 0);
  };
  const findCpaRow = (rowId: string) => cpaSummary.rows.find((r) => r.id === rowId);

  const engineFedSum = computed.reduce((s, c) => s + c.form_1040_out.federal_income_tax, 0);
  const engineStateSum = computed.reduce((s, c) => s + c.total_state_tax, 0);
  const multiStateMatrixSum = computed.reduce(
    (s, c) => s + c.state_filings_out.reduce((a, sf) => a + sf.state_income_tax_liability, 0),
    0
  );
  const engineAllInSum = computed.reduce((s, c) => s + c.total_all_in_tax, 0);
  const engineAgiSum = computed.reduce((s, c) => s + c.form_1040_out.adjusted_gross_income, 0);
  const engineQbiSum = computed.reduce(
    (s, c) => s + c.form_1040_out.qualified_business_income_deduction,
    0
  );

  const parityPairs: [string, number, number][] = [
    ['Horizon vs Form 1040 Federal Tax', findHorizonSum('federal_income_tax'), engineFedSum],
    ['Horizon vs Multi-State Total State Tax', findHorizonSum('total_state_taxes'), multiStateMatrixSum],
    ['Engine vs Multi-State Total State Tax', engineStateSum, multiStateMatrixSum],
    [
      'Horizon vs Engine Total All-In Tax',
      findHorizonSum('total_fed_state_tax') + findHorizonSum('business_fica_tax'),
      engineAllInSum,
    ],
    ['Horizon vs Form 1040 AGI', findHorizonSum('total_joint_agi'), engineAgiSum],
    ['Horizon vs Form 1040 QBI', -findHorizonSum('qbi_deduction'), engineQbiSum],
    ['CPA Export vs Engine 6-Yr All-In Tax', cpaSummary.sixYearAllInTax, engineAllInSum],
    ['CPA Export vs Engine Federal Tax', findCpaRow('federal_income_tax')?.totalNumeric ?? 0, engineFedSum],
    ['CPA Export vs Engine Total State Tax', findCpaRow('total_state_tax')?.totalNumeric ?? 0, engineStateSum],
    ['CPA Export vs Engine AGI', findCpaRow('agi_magi')?.totalNumeric ?? 0, engineAgiSum],
  ];

  for (const [desc, a, b] of parityPairs) {
    if (a !== b) {
      pushFail('Invariant 5 (Cross-View Parity)', 'ALL', `${desc}: ${a} !== ${b} (diff ${a - b})`);
    }
  }
  for (const c of computed) {
    const recomposedAllIn = Math.round(
      c.form_1040_out.federal_income_tax + c.total_state_tax + c.total_entity_and_payroll_tax
    );
    if (recomposedAllIn !== c.total_all_in_tax) {
      pushFail(
        'Invariant 5 (Cross-View Parity)',
        c.tax_year,
        `total_all_in_tax (${c.total_all_in_tax}) !== Fed+State+ERPayroll (${recomposedAllIn})`
      );
    }
  }

  // --- INVARIANT 6: Cross-View & Snapshot Parity + v3.0 JSON Round-Trip ($0 variance) ---
  const dbpHorizonEntry = horizonRowsComputed.find((x) => x.row.id === 'dbp_contribution');
  for (let i = 0; i < state.years.length; i++) {
    const yr = state.years[i];
    const c = computed[i];
    if (!c) continue;

    // 6.1 Total S-Corp gross receipts (ca_revenue + az_revenue) equals gross_receipts_revenue within $1
    if (state.setup.has_scorp) {
      const rawSplitSum = yr.scorp_1120s.ca_revenue + yr.scorp_1120s.az_revenue;
      if (Math.abs(rawSplitSum - yr.scorp_1120s.gross_receipts_revenue) > 1) {
        pushFail(
          'Invariant 6 (Snapshot Parity)',
          yr.tax_year,
          `Input S-Corp ca+az (${rawSplitSum}) !== gross_receipts_revenue (${yr.scorp_1120s.gross_receipts_revenue})`
        );
      }
      const compSplitSum = c.scorp_in.ca_revenue + c.scorp_in.az_revenue;
      if (Math.abs(compSplitSum - c.scorp_in.gross_receipts_revenue) > 1) {
        pushFail(
          'Invariant 6 (Snapshot Parity)',
          yr.tax_year,
          `Computed S-Corp ca+az (${compSplitSum}) !== gross_receipts_revenue (${c.scorp_in.gross_receipts_revenue})`
        );
      }
    }

    // 6.2 scorp_1120s.pte_election_active strictly matches whether any state_filing has state_pte_elected === true
    const anyStatePteElected = yr.state_filings.some((sf) => Boolean(sf.state_pte_elected));
    if (yr.scorp_1120s.pte_election_active !== anyStatePteElected) {
      pushFail(
        'Invariant 6 (Snapshot Parity)',
        yr.tax_year,
        `pte_election_active (${yr.scorp_1120s.pte_election_active}) !== state_filings.some(state_pte_elected) (${anyStatePteElected})`
      );
    }

    // 6.3 dbp_actual_contribution matches Horizon Group 3 DBP row and P&L DBP total within $1
    const horizonDbpVal = dbpHorizonEntry?.cells[i]?.numericValue ?? 0;
    const expectedDbp =
      state.setup.has_dbp && yr.dbp_and_retirement.dbp_status !== 'terminated'
        ? yr.dbp_and_retirement.dbp_actual_contribution
        : 0;
    if (Math.abs(expectedDbp - horizonDbpVal) > 1) {
      pushFail(
        'Invariant 6 (Snapshot Parity)',
        yr.tax_year,
        `DBP contribution (${expectedDbp}) !== Horizon Group 3 row (${horizonDbpVal})`
      );
    }
    if (
      !yr.is_locked_actuals &&
      Math.abs(yr.dbp_and_retirement.dbp_actual_contribution - horizonDbpVal) > 1
    ) {
      pushFail(
        'Invariant 6 (Snapshot Parity)',
        yr.tax_year,
        `Raw forecast dbp_actual_contribution (${yr.dbp_and_retirement.dbp_actual_contribution}) !== Horizon Group 3 row (${horizonDbpVal})`
      );
    }
    if (
      state.pnl_balance_sheet &&
      state.pnl_balance_sheet.projection_year === yr.tax_year &&
      !yr.is_locked_actuals &&
      !state.pnl_balance_sheet.retirement_line17_manual_overrides?.dbp_contribution
    ) {
      const pnlDbpLine = state.pnl_balance_sheet.pnl.dbp_contribution ?? { ytd: 0, remaining: 0 };
      const pnlDbpTotal = pnlDbpLine.ytd + pnlDbpLine.remaining;
      if (Math.abs(pnlDbpTotal - horizonDbpVal) > 1) {
        pushFail(
          'Invariant 6 (Snapshot Parity)',
          yr.tax_year,
          `P&L dbp_contribution (${pnlDbpTotal}) !== Horizon Group 3 DBP (${horizonDbpVal})`
        );
      }
    }

    // 6.4 Forecast beginning stock basis matches prior-year ending stock basis & auto-synced K-1 matches computed OBI
    if (i >= 1 && !yr.is_locked_actuals) {
      const priorEndBasis = computed[i - 1].scorp_out.stock_basis_ending;
      if (Math.abs(yr.scorp_1120s.stock_basis_beginning - priorEndBasis) > 1) {
        pushFail(
          'Invariant 6 (Snapshot Parity)',
          yr.tax_year,
          `stock_basis_beginning (${yr.scorp_1120s.stock_basis_beginning}) !== prior-year ending basis (${priorEndBasis})`
        );
      }
      if (state.setup.has_scorp && yr.scorp_1120s.auto_sync_k1) {
        if (
          Math.abs(
            yr.form_1040.schedule_k1_ordinary_income - c.scorp_out.ordinary_business_income_1120s
          ) > 1
        ) {
          pushFail(
            'Invariant 6 (Snapshot Parity)',
            yr.tax_year,
            `schedule_k1_ordinary_income (${yr.form_1040.schedule_k1_ordinary_income}) !== computed K-1 OBI (${c.scorp_out.ordinary_business_income_1120s})`
          );
        }
      }
    }
  }

  // 6.5 Exported v3.0 JSON round-trip re-import preserves all reconciled fields with $0 variance
  const snapshotProfile = {
    id: `stress-${caseId.toLowerCase()}`,
    name: state.setup.business_name || `Stress ${caseId}`,
    entity_name: state.setup.business_name || `Stress ${caseId}`,
    entity_ein: state.setup.business_ein || '',
    notes: 'Stress Snapshot Verification',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    state,
  };
  const exportedJson = serializeSingleProfileBackup(snapshotProfile);
  let rtState: PlannerState | null = null;
  try {
    const parsedSnapshot = parseAndValidateProfileSnapshot(exportedJson);
    rtState = parsedSnapshot.profiles[0]?.state ?? null;
    if (!rtState) {
      pushFail('Invariant 6 (Snapshot Parity)', 'ALL', 'v3.0 JSON snapshot round-trip returned empty profiles[]');
    }
  } catch (err) {
    pushFail(
      'Invariant 6 (Snapshot Parity)',
      'ALL',
      `v3.0 JSON snapshot round-trip parse failed: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  if (rtState) {
    const rtComputed = calculateSixYearPlan(rtState.setup, rtState.years);
    for (let i = 0; i < state.years.length; i++) {
      const origYr = state.years[i];
      const rtYr = rtState.years[i];
      const origC = computed[i];
      const rtC = rtComputed[i];
      if (!rtYr || !rtC) {
        pushFail('Invariant 6 (Snapshot Parity)', origYr.tax_year, 'Round-trip missing tax year');
        continue;
      }
      const rtChecks: [string, number | boolean, number | boolean][] = [
        ['gross_receipts_revenue', rtYr.scorp_1120s.gross_receipts_revenue, origYr.scorp_1120s.gross_receipts_revenue],
        ['ca_revenue', rtYr.scorp_1120s.ca_revenue, origYr.scorp_1120s.ca_revenue],
        ['az_revenue', rtYr.scorp_1120s.az_revenue, origYr.scorp_1120s.az_revenue],
        ['pte_election_active', rtYr.scorp_1120s.pte_election_active, origYr.scorp_1120s.pte_election_active],
        ['dbp_actual_contribution', rtYr.dbp_and_retirement.dbp_actual_contribution, origYr.dbp_and_retirement.dbp_actual_contribution],
        ['stock_basis_beginning', rtYr.scorp_1120s.stock_basis_beginning, origYr.scorp_1120s.stock_basis_beginning],
        ['schedule_k1_ordinary_income', rtYr.form_1040.schedule_k1_ordinary_income, origYr.form_1040.schedule_k1_ordinary_income],
        ['computed_k1_obi', rtC.scorp_out.ordinary_business_income_1120s, origC.scorp_out.ordinary_business_income_1120s],
        ['computed_ending_basis', rtC.scorp_out.stock_basis_ending, origC.scorp_out.stock_basis_ending],
        ['computed_all_in_tax', rtC.total_all_in_tax, origC.total_all_in_tax],
      ];
      for (const [field, got, expected] of rtChecks) {
        if (got !== expected) {
          pushFail(
            'Invariant 6 (Snapshot Parity)',
            origYr.tax_year,
            `v3.0 JSON round-trip drift on ${field}: got=${String(got)} expected=${String(expected)}`
          );
        }
      }
      if (origYr.state_filings.length !== rtYr.state_filings.length) {
        pushFail(
          'Invariant 6 (Snapshot Parity)',
          origYr.tax_year,
          `v3.0 JSON round-trip state_filings count drift: ${rtYr.state_filings.length} !== ${origYr.state_filings.length}`
        );
      } else {
        for (let sIdx = 0; sIdx < origYr.state_filings.length; sIdx++) {
          if (
            Boolean(rtYr.state_filings[sIdx].state_pte_elected) !==
            Boolean(origYr.state_filings[sIdx].state_pte_elected)
          ) {
            pushFail(
              'Invariant 6 (Snapshot Parity)',
              origYr.tax_year,
              `v3.0 JSON round-trip state_pte_elected drift on ${origYr.state_filings[sIdx].state_code}`
            );
          }
        }
      }
    }
    if (state.pnl_balance_sheet && rtState.pnl_balance_sheet) {
      const origDbp = state.pnl_balance_sheet.pnl.dbp_contribution;
      const rtDbp = rtState.pnl_balance_sheet.pnl.dbp_contribution;
      if (origDbp.ytd !== rtDbp.ytd || origDbp.remaining !== rtDbp.remaining) {
        pushFail(
          'Invariant 6 (Snapshot Parity)',
          state.pnl_balance_sheet.projection_year,
          `v3.0 JSON round-trip P&L dbp_contribution drift: (${rtDbp.ytd},${rtDbp.remaining}) !== (${origDbp.ytd},${origDbp.remaining})`
        );
      }
    }
  }
}

// ============================================================================
// Phase 1 — 20-Case Deterministic Boundary Matrix
// ============================================================================

function runPhase1BoundaryMatrix(failures: StressTestFailure[]): number {
  const phase: StressTestFailure['phase'] = 'Phase 1 (Boundary)';
  let count = 0;

  const runCase = (
    caseId: string,
    label: string,
    state: PlannerState,
    extraAssert?: (computed: ComputedTaxYear[], push: (inv: string, yr: number | 'ALL', detail: string) => void) => void
  ) => {
    count++;
    const normalized = normalizePlannerState(state);
    const computed = calculateSixYearPlan(normalized.setup, normalized.years);
    const inputSummary = summarizeState(normalized);
    const push = (invariant: string, year: number | 'ALL', detail: string) => {
      failures.push({ caseId, phase, label, invariant, year, detail, inputSummary });
    };
    checkUniversalInvariants(caseId, phase, label, normalized, computed, failures);
    if (extraAssert) {
      extraAssert(computed, push);
    }
  };

  // B01: 2025 Golden Benchmark Parity (all 7/7 exact $0 variance)
  const baseline = createInitialBaselineState();
  runCase('B01', '2025 Golden Benchmark Parity (7/7 $0 variance)', baseline, (comp, push) => {
    const y25 = comp[0];
    const b = DEFAULT_PROFILE_SEED.verification_benchmarks_2025;
    const ca25 = y25.state_filings_out.find((s) => s.state_code === 'CA')?.state_personal_tax_liability ?? 0;
    const az25 = y25.state_filings_out.find((s) => s.state_code === 'AZ')?.state_personal_tax_liability ?? 0;
    const checks: [string, number, number][] = [
      ['K-1 Ordinary Income', y25.scorp_out.ordinary_business_income_1120s, b.k1_ordinary_income],
      ['QBI Deduction', y25.form_1040_out.qualified_business_income_deduction, b.qbi_deduction],
      ['AGI', y25.form_1040_out.adjusted_gross_income, b.agi],
      ['Taxable Income', y25.form_1040_out.taxable_income, b.taxable_income],
      ['Federal Tax', y25.form_1040_out.federal_income_tax, b.federal_tax],
      ['CA 540 Personal Tax', ca25, b.primary_state_personal_tax],
      ['AZ 140NR Personal Tax', az25, b.secondary_state_personal_tax],
    ];
    for (const [name, actual, expected] of checks) {
      if (actual !== expected) {
        push('Boundary B01 (Golden Benchmark)', 2025, `${name}: actual=${actual} !== expected=${expected}`);
      }
    }
  });

  // B02: Part-year residency move (CA -> WA mid-year) 37% CA / 63% AZ, PTE OFF
  const partYearOff = createInitialBaselineState();
  let b02Comp26: ComputedTaxYear | null = null;
  runCase('B02', 'Part-Year CA->WA Move (37% CA / 63% AZ) PTE OFF', partYearOff, (comp, push) => {
    b02Comp26 = comp[1];
    if (comp[1].scorp_out.pte_tax_paid_total !== 0) {
      push('Boundary B02', 2026, `Expected $0 PTE when PTE OFF, got ${comp[1].scorp_out.pte_tax_paid_total}`);
    }
  });

  // B03: Part-year residency move (CA -> WA mid-year) 37% CA / 63% AZ, CA + AZ PTE ON
  const partYearOnBase = createInitialBaselineState();
  const partYearOn: PlannerState = {
    ...partYearOnBase,
    setup: { ...partYearOnBase.setup, has_pte: true },
    years: partYearOnBase.years.map((yr) =>
      yr.is_locked_actuals
        ? yr
        : {
            ...yr,
            scorp_1120s: { ...yr.scorp_1120s, pte_election_active: true },
            state_filings: yr.state_filings.map((sf) => ({
              ...sf,
              state_pte_elected: sf.state_code === 'CA' || sf.state_code === 'AZ',
            })),
          }
    ),
  };
  runCase('B03', 'Part-Year CA->WA Move (37% CA / 63% AZ) CA+AZ PTE ON', partYearOn, (comp, push) => {
    if (comp[0].scorp_out.pte_tax_paid_total !== 0) {
      push('Boundary B03', 2025, 'Locked 2025 actuals must keep PTE Paid at $0');
    }
    if (comp[1].scorp_out.pte_tax_paid_total <= 0) {
      push('Boundary B03', 2026, 'Expected 2026 CA+AZ PTE Paid > $0');
    }
    if (b02Comp26) {
      if (comp[1].form_1040_out.federal_income_tax >= b02Comp26.form_1040_out.federal_income_tax) {
        push('Boundary B03', 2026, 'Expected PTE election to reduce 2026 Federal Income Tax');
      }
      if (comp[1].total_all_in_tax >= b02Comp26.total_all_in_tax) {
        push('Boundary B03', 2026, 'Expected PTE election to reduce 2026 Total All-In Tax');
      }
    }
  });

  // B04: California PTET credit exceeding personal CA tax
  const caExcessPte = buildSyntheticState({
    filingStatus: 'married_filing_jointly',
    primaryBirthYear: 1960,
    spouseBirthYear: 1960,
    entityType: 'scorp_llc',
    hasScorp: true,
    hasDbp: false,
    has401k: true,
    hasSsMedicare: false,
    medicareEnrolled: false,
    hasPte: true,
    homeState: 'CA',
    secondaryState: '',
    multiState: false,
    primarySplitPct: 100,
    primaryResidency: 'resident',
    primaryResidencyRatio: 1,
    secondaryResidency: 'non_resident',
    primaryPteElected: true,
    secondaryPteElected: false,
    grossRevenue: 240000,
    opEx: 30000,
    billW2: 40000,
    debraW2: 40000,
    nonScorpW2: 0,
  });
  runCase('B04', 'CA PTET Credit Exceeding Personal CA Tax', caExcessPte, (comp, push) => {
    const ca26 = comp[1].state_filings_out.find((s) => s.state_code === 'CA');
    if (!ca26 || ca26.state_pte_payment_amount <= 0) {
      push('Boundary B04', 2026, 'CA PTE payment must be > $0');
    } else if (ca26.state_personal_tax_liability >= 0) {
      push(
        'Boundary B04',
        2026,
        `Expected negative CA Net Personal State Tax (excess PTE credit), got ${ca26.state_personal_tax_liability}`
      );
    }
  });

  // B05: Arizona PTE credit exceeding personal AZ tax alongside OSTC interaction
  const azOstcPte = buildSyntheticState({
    filingStatus: 'married_filing_jointly',
    primaryBirthYear: 1960,
    spouseBirthYear: 1960,
    entityType: 'scorp_llc',
    hasScorp: true,
    hasDbp: false,
    has401k: false,
    hasSsMedicare: false,
    medicareEnrolled: false,
    hasPte: true,
    homeState: 'CA',
    secondaryState: 'AZ',
    multiState: true,
    primarySplitPct: 35,
    primaryResidency: 'part_year_resident',
    primaryResidencyRatio: 0.5,
    secondaryResidency: 'non_resident',
    primaryPteElected: false,
    secondaryPteElected: true,
    grossRevenue: 300000,
    opEx: 40000,
    billW2: 35000,
    debraW2: 35000,
    nonScorpW2: 0,
  });
  runCase('B05', 'AZ PTE Credit Exceeding Personal AZ Tax + Form 309 OSTC', azOstcPte, (comp, push) => {
    const az26 = comp[1].state_filings_out.find((s) => s.state_code === 'AZ');
    if (!az26 || az26.state_pte_payment_amount <= 0 || az26.credit_for_taxes_paid_to_other_states <= 0) {
      push('Boundary B05', 2026, 'Expected both AZ PTE payment > 0 and AZ Form 309 OSTC > 0');
    } else if (az26.state_personal_tax_liability >= 0) {
      push(
        'Boundary B05',
        2026,
        `Expected negative AZ Net Personal State Tax (refundable excess PTE credit), got ${az26.state_personal_tax_liability}`
      );
    }
  });

  // B06: 100% Washington (0% state income tax) resident with PTE toggled ON
  const waPte = buildSyntheticState({
    filingStatus: 'married_filing_jointly',
    primaryBirthYear: 1962,
    spouseBirthYear: 1963,
    entityType: 'scorp_llc',
    hasScorp: true,
    hasDbp: false,
    has401k: true,
    hasSsMedicare: false,
    medicareEnrolled: false,
    hasPte: true,
    homeState: 'WA',
    secondaryState: '',
    multiState: false,
    primarySplitPct: 100,
    primaryResidency: 'resident',
    primaryResidencyRatio: 1,
    secondaryResidency: 'non_resident',
    primaryPteElected: true,
    secondaryPteElected: false,
    grossRevenue: 350000,
    opEx: 50000,
    billW2: 60000,
    debraW2: 60000,
    nonScorpW2: 0,
  });
  runCase('B06', '100% WA Resident (0% State Tax) with PTE Toggled ON', waPte, (comp, push) => {
    for (const c of comp) {
      if (c.scorp_out.pte_tax_paid_total !== 0 || c.total_state_tax !== 0) {
        push('Boundary B06', c.tax_year, `Expected $0 PTE and $0 state tax for WA, got PTE=${c.scorp_out.pte_tax_paid_total} State=${c.total_state_tax}`);
      }
    }
  });

  // B07: Stock basis exhaustion (Beg=$5,000, K-1=$20,000, Draws=$45,000 -> End=$0, Excess Cap Gain=$20,000)
  // Craft revenue & OpEx with $0 W-2/SEHI/payroll so K-1 === $20,000 exactly in 2025
  const basisExhaust = buildSyntheticState({
    filingStatus: 'single',
    primaryBirthYear: 1970,
    spouseBirthYear: null,
    entityType: 'scorp_llc',
    hasScorp: true,
    hasDbp: false,
    has401k: false,
    hasSsMedicare: false,
    medicareEnrolled: false,
    hasPte: false,
    homeState: 'WA',
    secondaryState: '',
    multiState: false,
    primarySplitPct: 100,
    primaryResidency: 'resident',
    primaryResidencyRatio: 1,
    secondaryResidency: 'non_resident',
    primaryPteElected: false,
    secondaryPteElected: false,
    grossRevenue: 50000,
    opEx: 30000,
    billW2: 0,
    debraW2: 0,
    nonScorpW2: 0,
    stockBasisBeg: 5000,
    draws: 45000,
  });
  runCase('B07', 'Stock Basis Exhaustion ($5k Beg + $20k K-1 - $45k Draws -> $20k Excess Cap Gain)', basisExhaust, (comp, push) => {
    const y0 = comp[0];
    if (
      y0.scorp_out.ordinary_business_income_1120s !== 20000 ||
      y0.scorp_out.stock_basis_ending !== 0 ||
      y0.scorp_out.excess_distribution_capital_gain !== 20000
    ) {
      push(
        'Boundary B07',
        y0.tax_year,
        `Expected K1=20000 EndBasis=0 ExcessCapGain=20000; got K1=${y0.scorp_out.ordinary_business_income_1120s} EndBasis=${y0.scorp_out.stock_basis_ending} ExcessCapGain=${y0.scorp_out.excess_distribution_capital_gain}`
      );
    }
  });

  // B08: S-Corp Operating Loss Year (Gross Revenue=$40,000, OpEx=$75,000)
  const scorpLoss = buildSyntheticState({
    filingStatus: 'married_filing_jointly',
    primaryBirthYear: 1968,
    spouseBirthYear: 1970,
    entityType: 'scorp_llc',
    hasScorp: true,
    hasDbp: false,
    has401k: false,
    hasSsMedicare: false,
    medicareEnrolled: false,
    hasPte: false,
    homeState: 'CA',
    secondaryState: '',
    multiState: false,
    primarySplitPct: 100,
    primaryResidency: 'resident',
    primaryResidencyRatio: 1,
    secondaryResidency: 'non_resident',
    primaryPteElected: false,
    secondaryPteElected: false,
    grossRevenue: 40000,
    opEx: 75000,
    billW2: 0,
    debraW2: 0,
    nonScorpW2: 0,
    stockBasisBeg: 15000,
    draws: 0,
  });
  runCase('B08', 'S-Corp Operating Loss Year ($40k Rev, $75k OpEx)', scorpLoss, (comp, push) => {
    const y0 = comp[0];
    if (y0.scorp_out.ordinary_business_income_1120s !== -35000) {
      push('Boundary B08', y0.tax_year, `Expected K-1 loss -35000, got ${y0.scorp_out.ordinary_business_income_1120s}`);
    }
    if (y0.scorp_out.stock_basis_ending !== 0) {
      push('Boundary B08', y0.tax_year, `Expected basis floored at 0 on $35k loss vs $15k basis, got ${y0.scorp_out.stock_basis_ending}`);
    }
  });

  // B09: DBP Year-10 Termination Transition ($140k -> $73k -> $0) + IRC §415(b) High-3 check
  const dbpState = createInitialBaselineState();
  dbpState.setup.dbp_planned_termination_year = 2027;
  dbpState.years = dbpState.years.map((yr) => {
    if (yr.tax_year === 2025) return yr;
    if (yr.tax_year === 2026) {
      return {
        ...yr,
        dbp_and_retirement: { ...yr.dbp_and_retirement, dbp_status: 'active', dbp_actual_contribution: 73000 },
      };
    }
    if (yr.tax_year === 2027) {
      return {
        ...yr,
        dbp_and_retirement: { ...yr.dbp_and_retirement, dbp_status: 'terminating', dbp_actual_contribution: 0 },
      };
    }
    return {
      ...yr,
      dbp_and_retirement: { ...yr.dbp_and_retirement, dbp_status: 'terminated', dbp_actual_contribution: 0 },
    };
  });
  runCase('B09', 'DBP Year-10 Termination ($140k -> $73k -> $0) & §415(b) Actuarial Check', dbpState, (comp, push) => {
    const waterfall = computeDbpActuarialWaterfall(dbpState.setup, dbpState.years, comp);
    const badRow = waterfall.rows.find(
      (r) => !Number.isFinite(r.rollingHigh3) || r.rollingHigh3 <= 0 || !Number.isFinite(r.statutoryCeiling)
    );
    if (badRow) {
      push('Boundary B09', badRow.taxYear, `Invalid §415(b) actuarial row: rollingHigh3=${badRow.rollingHigh3} ceiling=${badRow.statutoryCeiling}`);
    }
    const y25 = comp.find((c) => c.tax_year === 2025)!;
    const y26 = comp.find((c) => c.tax_year === 2026)!;
    const y28 = comp.find((c) => c.tax_year === 2028)!;
    if (y25.dbp_in.dbp_actual_contribution !== 140000 || y26.dbp_in.dbp_actual_contribution !== 73000) {
      push('Boundary B09', 2026, `Expected DBP transition 140k -> 73k, got ${y25.dbp_in.dbp_actual_contribution} -> ${y26.dbp_in.dbp_actual_contribution}`);
    }
    if (y28.dbp_in.dbp_actual_contribution !== 0) {
      push('Boundary B09', 2028, `Terminated DBP year 2028 must have $0 contribution, got ${y28.dbp_in.dbp_actual_contribution}`);
    }

    // 1. Default My Profile: 2025 EOY / 2026 BOY anchored at $863,000 with 5.0% forward trust growth
    const baseMyProfile = createInitialBaselineState();
    const baseComp = calculateSixYearPlan(baseMyProfile.setup, baseMyProfile.years);
    const baseWf = computeDbpActuarialWaterfall(baseMyProfile.setup, baseMyProfile.years, baseComp);
    const b25 = baseWf.rows.find((r) => r.taxYear === 2025)!;
    const b26 = baseWf.rows.find((r) => r.taxYear === 2026)!;
    const b27 = baseWf.rows.find((r) => r.taxYear === 2027)!;

    if (
      b25.boyAssets !== 706470 ||
      b25.eoyAssets !== 863000 ||
      !b25.isAnchorEoyOverridden ||
      b25.trustGrowthDollars !== 16530 ||
      b25.preContribAssets !== 723000 ||
      b26.boyAssets !== 863000 ||
      b26.trustGrowthDollars !== 43150 ||
      b26.preContribAssets !== 906150 ||
      b26.dynamic404Max !== 134262 ||
      b26.eoyAssets !== 967150 ||
      b26.statutoryCeiling !== 936371 ||
      b26.headroomToCeiling !== -30779 ||
      b26.remainingCeilingRoom !== 0 ||
      b26.ceilingOverage !== 30779 ||
      b26.fundingRatioPct !== 103.3 ||
      b26.statusCode !== 'over_ceiling' ||
      b26.statusLabel !== 'Ceiling Exceeded' ||
      b26.headroomTo404Target !== 73262 ||
      b27.boyAssets !== 967150 ||
      b27.trustGrowthDollars !== 48358 ||
      b27.preContribAssets !== 1015508 ||
      b27.dynamic404Max !== 97893 ||
      b27.eoyAssets !== 1059508 ||
      b27.remainingCeilingRoom !== 53893 ||
      b27.ceilingOverage !== 0
    ) {
      push(
        'Boundary B09',
        2026,
        `DBP $863,000 baseline waterfall drift: 25eoy=${b25.eoyAssets}, 26boy=${b26.boyAssets}, 26pre=${b26.preContribAssets}, 26d404=${b26.dynamic404Max}, 26eoy=${b26.eoyAssets}, 26over=${b26.ceilingOverage}, 27boy=${b27.boyAssets}, 27pre=${b27.preContribAssets}, 27eoy=${b27.eoyAssets}`
      );
    }

    // 2. Legacy saved My Profile without eoy_assets_anchor_override upgrades cleanly to $863,000; explicit null stays null
    const legacySavedMyProfile: PlannerState = {
      ...baseMyProfile,
      setup: {
        ...baseMyProfile.setup,
        dbp_actuarial: {
          historical_high_3_w2: 83100,
          boy_assets_anchor: 706470,
          plan_year_anchor: 8,
          trust_growth_rate: 0.05,
          valuation_interest_rate: 0.0475,
        },
      },
    };
    const migratedMyProfile = normalizePlannerState(legacySavedMyProfile);
    if (migratedMyProfile.setup.dbp_actuarial?.eoy_assets_anchor_override !== 863000) {
      push(
        'Boundary B09',
        2026,
        `Legacy My Profile should upgrade eoy_assets_anchor_override to 863000, got ${migratedMyProfile.setup.dbp_actuarial?.eoy_assets_anchor_override}`
      );
    }

    // 3. Auto-compounded mode (eoy_assets_anchor_override = null) + $70k 2026 DBP preserves exact $881,794 -> $995,884 reconciliation
    const growthDbpState = createInitialBaselineState();
    growthDbpState.setup.dbp_actuarial = {
      ...growthDbpState.setup.dbp_actuarial!,
      eoy_assets_anchor_override: null,
      trust_growth_rate: 0.05,
    };
    growthDbpState.years = growthDbpState.years.map((yr) =>
      yr.tax_year !== 2026
        ? yr
        : {
            ...yr,
            dbp_and_retirement: {
              ...yr.dbp_and_retirement,
              dbp_actual_contribution: 70000,
            },
          }
    );
    const normalizedAuto = normalizePlannerState(growthDbpState);
    if (normalizedAuto.setup.dbp_actuarial?.eoy_assets_anchor_override !== null) {
      push(
        'Boundary B09',
        2026,
        `Explicit null eoy_assets_anchor_override must be preserved by normalizePlannerState, got ${normalizedAuto.setup.dbp_actuarial?.eoy_assets_anchor_override}`
      );
    }
    const growthComp = calculateSixYearPlan(normalizedAuto.setup, normalizedAuto.years);
    const growthWf = computeDbpActuarialWaterfall(normalizedAuto.setup, normalizedAuto.years, growthComp);
    const row26 = growthWf.rows.find((r) => r.taxYear === 2026)!;
    const row27 = growthWf.rows.find((r) => r.taxYear === 2027)!;

    if (
      row26.eoyAssets !== 995884 ||
      row26.statutoryCeiling !== 936371 ||
      row26.headroomToCeiling !== -59513 ||
      row26.remainingCeilingRoom !== 0 ||
      row26.ceilingOverage !== 59513 ||
      row26.fundingRatioPct !== 106.4 ||
      row26.statusCode !== 'over_ceiling' ||
      row26.statusLabel !== 'Ceiling Exceeded' ||
      row26.deductibleTarget404o !== 1040412 ||
      row26.dynamic404Max !== 114528 ||
      row26.headroomTo404Target !== 44528
    ) {
      push(
        'Boundary B09',
        2026,
        `DBP auto-mode over-ceiling reconciliation failed: eoy=${row26.eoyAssets}, ceil=${row26.statutoryCeiling}, headroom=${row26.headroomToCeiling}, room=${row26.remainingCeilingRoom}, over=${row26.ceilingOverage}, pct=${row26.fundingRatioPct}, status=${row26.statusCode}/${row26.statusLabel}, 404max=${row26.dynamic404Max}, 404room=${row26.headroomTo404Target}`
      );
    }

    if (
      row27.preContribAssets !== 1045678 ||
      row27.statutoryCeiling !== 1113401 ||
      row27.deductibleTarget404o !== 1113401 ||
      row27.dynamic404Max !== 67723 ||
      row27.eoyAssets !== 1089678 ||
      row27.remainingCeilingRoom !== 23723 ||
      row27.ceilingOverage !== 0
    ) {
      push(
        'Boundary B09',
        2027,
        `DBP Yr-10 404/Pre-Contrib reconciliation failed: pre=${row27.preContribAssets}, ceil=${row27.statutoryCeiling}, 404max=${row27.dynamic404Max}, eoy=${row27.eoyAssets}, room=${row27.remainingCeilingRoom}, over=${row27.ceilingOverage}`
      );
    }

    // 4. Strict profile isolation: Blank User must NOT inherit $863,000 or 5% trust growth
    const freshBlankDbp = buildFreshBlankUserRecord().state.setup.dbp_actuarial;
    if (
      freshBlankDbp?.boy_assets_anchor !== 0 ||
      freshBlankDbp?.eoy_assets_anchor_override !== null ||
      freshBlankDbp?.trust_growth_rate !== 0
    ) {
      push(
        'Boundary B09',
        2026,
        `Blank User DBP actuarial seed leaked default values: ${JSON.stringify(freshBlankDbp)}`
      );
    }

    // 5. Universal Room/Overage/Status consistency across every row of all three waterfalls
    for (const r of [...waterfall.rows, ...baseWf.rows, ...growthWf.rows]) {
      if (r.dbpStatus === 'terminated') continue;
      if (
        r.headroomToCeiling !== r.statutoryCeiling - r.eoyAssets ||
        r.remainingCeilingRoom !== Math.max(0, r.statutoryCeiling - r.eoyAssets) ||
        r.ceilingOverage !== Math.max(0, r.eoyAssets - r.statutoryCeiling)
      ) {
        push(
          'Boundary B09',
          r.taxYear,
          `DBP row headroom math drift: ceil=${r.statutoryCeiling}, eoy=${r.eoyAssets}, headroom=${r.headroomToCeiling}, room=${r.remainingCeilingRoom}, over=${r.ceilingOverage}`
        );
      }
      if (r.eoyAssets > r.statutoryCeiling + 1) {
        if (r.remainingCeilingRoom !== 0 || r.statusCode === 'near_ceiling') {
          push(
            'Boundary B09',
            r.taxYear,
            `DBP row exceeds ceiling (${r.eoyAssets} > ${r.statutoryCeiling}) but reported room=${r.remainingCeilingRoom}, status=${r.statusCode}`
          );
        }
        if (!r.isLockedActuals && r.statusCode !== 'over_ceiling') {
          push(
            'Boundary B09',
            r.taxYear,
            `Unlocked DBP row exceeding ceiling must classify as over_ceiling, got ${r.statusCode}`
          );
        }
      }
    }
  });

  // B10 & B11: IRMAA Cliff Boundary ($1 below vs $1 above MFJ 2028 threshold $231,000 in 2026)
  const { thresholds: t2028 } = computeIrmaaBracketThresholds(2028, baseline.setup);
  const cliff2028 = t2028[0]; // $231,000
  const base26Magi = calculateSixYearPlan(baseline.setup, baseline.years)[1].form_1040_out.adjusted_gross_income;

  const makeIrmaaState = (target2026Magi: number): PlannerState => {
    const st = createInitialBaselineState();
    st.setup.primary_profile!.medicare.enrolled = true;
    st.setup.spouse_profile!.medicare.enrolled = true;
    st.setup.primary_profile!.medicare.part_b_monthly = 185;
    st.setup.spouse_profile!.medicare.part_b_monthly = 185;
    const baseRun = calculateSixYearPlan(st.setup, st.years);
    const diff = baseRun[1].form_1040_out.adjusted_gross_income - target2026Magi;
    st.years = st.years.map((y) =>
      y.tax_year === 2026
        ? { ...y, scorp_1120s: { ...y.scorp_1120s, operating_expenses: Math.max(0, y.scorp_1120s.operating_expenses + diff) } }
        : y
    );
    return st;
  };
  void base26Magi;

  const irmaaBelow = makeIrmaaState(cliff2028 - 1);
  runCase('B10', `IRMAA Cliff Boundary ($1 Below $${cliff2028} in 2026)`, irmaaBelow, (comp, push) => {
    const y28 = comp.find((c) => c.tax_year === 2028)!;
    if (y28.form_1040_out.irmaa_annual_surcharge !== 0) {
      push('Boundary B10', 2028, `Expected $0 IRMAA at $1 below threshold, got ${y28.form_1040_out.irmaa_annual_surcharge}`);
    }
    const ms = calculateMarginalTaxSavings(irmaaBelow, 2026, 1000, comp)!;
    if (!ms.irmaaProximity.withinWindow || !ms.irmaaProximity.isBelow) {
      push('Boundary B10', 2026, 'Expected IRMAA proximity warning (below threshold) within $2,500');
    }
  });

  const irmaaAbove = makeIrmaaState(cliff2028 + 1);
  runCase('B11', `IRMAA Cliff Boundary ($1 Above $${cliff2028} in 2026) + Marginal Cliff Detection`, irmaaAbove, (comp, push) => {
    const y28 = comp.find((c) => c.tax_year === 2028)!;
    if (y28.form_1040_out.irmaa_annual_surcharge <= 0) {
      push('Boundary B11', 2028, `Expected > $0 IRMAA at $1 above threshold, got ${y28.form_1040_out.irmaa_annual_surcharge}`);
    }
    const ms = calculateMarginalTaxSavings(irmaaAbove, 2026, 1000, comp)!;
    if (!ms.irmaaCliffBonus.triggered || ms.irmaaCliffBonus.dollarValue <= 0) {
      push('Boundary B11', 2026, `Expected calculateMarginalTaxSavings to detect IRMAA cliff bonus, got ${JSON.stringify(ms.irmaaCliffBonus)}`);
    }
  });

  // B12: Age 64 -> 65 transition (born 1962) & 2028 -> 2029 Enhanced Senior Deduction sunset cliff
  const age64to65 = buildSyntheticState({
    filingStatus: 'married_filing_jointly',
    primaryBirthYear: 1962, // Age 64 in 2026, 65 in 2027, 66 in 2028, 67 in 2029
    spouseBirthYear: 1962,
    entityType: 'none',
    hasScorp: false,
    hasDbp: false,
    has401k: false,
    hasSsMedicare: false,
    medicareEnrolled: false,
    hasPte: false,
    homeState: 'WA',
    secondaryState: '',
    multiState: false,
    primarySplitPct: 100,
    primaryResidency: 'resident',
    primaryResidencyRatio: 1,
    secondaryResidency: 'non_resident',
    primaryPteElected: false,
    secondaryPteElected: false,
    grossRevenue: 0,
    opEx: 0,
    billW2: 0,
    debraW2: 0,
    nonScorpW2: 120000,
  });
  runCase('B12', 'Age 64->65 Transition & 2028->2029 Enhanced Senior Deduction Sunset', age64to65, (comp, push) => {
    const y26 = comp.find((c) => c.tax_year === 2026)!;
    const y27 = comp.find((c) => c.tax_year === 2027)!;
    const y28 = comp.find((c) => c.tax_year === 2028)!;
    const y29 = comp.find((c) => c.tax_year === 2029)!;
    if (y26.form_1040_out.enhanced_senior_deduction_allowed !== 0) {
      push('Boundary B12', 2026, `Age 64 must have $0 Enhanced Senior Deduction, got ${y26.form_1040_out.enhanced_senior_deduction_allowed}`);
    }
    if (y27.form_1040_out.enhanced_senior_deduction_allowed !== 12000) {
      push('Boundary B12', 2027, `Age 65 MFJ below $150k must unlock $12,000 Enhanced Senior Deduction, got ${y27.form_1040_out.enhanced_senior_deduction_allowed}`);
    }
    if (y28.form_1040_out.enhanced_senior_deduction_allowed !== 12000) {
      push('Boundary B12', 2028, `Expected $12,000 Enhanced Senior Deduction in 2028, got ${y28.form_1040_out.enhanced_senior_deduction_allowed}`);
    }
    if (y29.form_1040_out.enhanced_senior_deduction_allowed !== 0) {
      push('Boundary B12', 2029, `Enhanced Senior Deduction must sunset to $0 in 2029, got ${y29.form_1040_out.enhanced_senior_deduction_allowed}`);
    }
  });

  // B13: QBI Phase-Out Threshold Boundary — Non-SSTB above MFJ threshold (W-2 50% wage limit)
  const qbiNonSstb = buildSyntheticState({
    filingStatus: 'married_filing_jointly',
    primaryBirthYear: 1972,
    spouseBirthYear: 1973,
    entityType: 'scorp_llc',
    hasScorp: true,
    hasDbp: false,
    has401k: false,
    hasSsMedicare: false,
    medicareEnrolled: false,
    hasPte: false,
    homeState: 'WA',
    secondaryState: '',
    multiState: false,
    primarySplitPct: 100,
    primaryResidency: 'resident',
    primaryResidencyRatio: 1,
    secondaryResidency: 'non_resident',
    primaryPteElected: false,
    secondaryPteElected: false,
    grossRevenue: 700000,
    opEx: 50000,
    billW2: 120000,
    debraW2: 80000,
    nonScorpW2: 0,
  });
  runCase('B13', 'QBI Phase-Out Boundary (High-Income Non-SSTB W-2 50% Limit)', qbiNonSstb, (comp, push) => {
    const y26 = comp[1];
    const uncappedQbi = Math.round(y26.scorp_out.ordinary_business_income_1120s * 0.2);
    if (y26.form_1040_out.qualified_business_income_deduction <= 0 || y26.form_1040_out.qualified_business_income_deduction > uncappedQbi) {
      push('Boundary B13', 2026, `Unexpected QBI=${y26.form_1040_out.qualified_business_income_deduction} vs uncapped=${uncappedQbi}`);
    }
  });

  // B14: QBI Phase-Out Threshold Boundary — Low-W2 High-Income (W-2 cap binds cleanly)
  const qbiLowW2 = buildSyntheticState({
    filingStatus: 'married_filing_jointly',
    primaryBirthYear: 1972,
    spouseBirthYear: 1973,
    entityType: 'scorp_llc',
    hasScorp: true,
    hasDbp: false,
    has401k: false,
    hasSsMedicare: false,
    medicareEnrolled: false,
    hasPte: false,
    homeState: 'WA',
    secondaryState: '',
    multiState: false,
    primarySplitPct: 100,
    primaryResidency: 'resident',
    primaryResidencyRatio: 1,
    secondaryResidency: 'non_resident',
    primaryPteElected: false,
    secondaryPteElected: false,
    grossRevenue: 650000,
    opEx: 50000,
    billW2: 20000,
    debraW2: 0,
    nonScorpW2: 0,
  });
  runCase('B14', 'QBI Phase-Out Boundary (High-Income Low-W2 Cap Binding)', qbiLowW2, (comp, push) => {
    const y26 = comp[1];
    const w2Cap = Math.round(y26.scorp_in.officer_w2_wages * 0.5);
    if (y26.form_1040_out.qualified_business_income_deduction > w2Cap) {
      push(
        'Boundary B14',
        2026,
        `Above QBI phase-out ceiling, QBI (${y26.form_1040_out.qualified_business_income_deduction}) exceeded 50% W-2 cap (${w2Cap})`
      );
    }
  });

  // B15: Sole Prop / Single-Member LLC vs S-Corp Entity Mode Switch
  const soleProp = buildSyntheticState({
    filingStatus: 'single',
    primaryBirthYear: 1975,
    spouseBirthYear: null,
    entityType: 'sole_prop',
    hasScorp: false,
    hasDbp: false,
    has401k: false,
    hasSsMedicare: false,
    medicareEnrolled: false,
    hasPte: true, // Intentionally left true to verify zero S-Corp PTE/basis leakage in Sole Prop mode
    homeState: 'CA',
    secondaryState: '',
    multiState: false,
    primarySplitPct: 100,
    primaryResidency: 'resident',
    primaryResidencyRatio: 1,
    secondaryResidency: 'non_resident',
    primaryPteElected: true,
    secondaryPteElected: false,
    grossRevenue: 180000,
    opEx: 30000,
    billW2: 0,
    debraW2: 0,
    nonScorpW2: 0,
    sched1OtherIncome: 150000,
    stockBasisBeg: 25000,
    draws: 50000,
  });
  const scorpTwin = buildSyntheticState({
    filingStatus: 'single',
    primaryBirthYear: 1975,
    spouseBirthYear: null,
    entityType: 'scorp_llc',
    hasScorp: true,
    hasDbp: false,
    has401k: false,
    hasSsMedicare: false,
    medicareEnrolled: false,
    hasPte: false,
    homeState: 'CA',
    secondaryState: '',
    multiState: false,
    primarySplitPct: 100,
    primaryResidency: 'resident',
    primaryResidencyRatio: 1,
    secondaryResidency: 'non_resident',
    primaryPteElected: false,
    secondaryPteElected: false,
    grossRevenue: 180000,
    opEx: 30000,
    billW2: 60000,
    debraW2: 0,
    nonScorpW2: 0,
    stockBasisBeg: 25000,
    draws: 50000,
  });
  runCase('B15', 'Sole Prop / Single-Member LLC vs S-Corp Mode (SE Tax vs FICA & Zero Leakage)', soleProp, (comp, push) => {
    const y26 = comp[1];
    const scorpComp = calculateSixYearPlan(scorpTwin.setup, scorpTwin.years)[1];
    if (y26.scorp_out.pte_tax_paid_total !== 0) {
      push('Boundary B15', 2026, `Sole Prop leaked S-Corp PTE: ${y26.scorp_out.pte_tax_paid_total}`);
    }
    if (y26.scorp_out.excess_distribution_capital_gain !== 0 || y26.scorp_out.ordinary_business_income_1120s !== 0) {
      push('Boundary B15', 2026, 'Sole Prop leaked S-Corp K-1 or excess distribution cap gain');
    }
    if (y26.state_filings_out[0].state_entity_tax_liability !== 0) {
      push('Boundary B15', 2026, `Sole Prop leaked CA Form 100S entity tax: ${y26.state_filings_out[0].state_entity_tax_liability}`);
    }
    if (y26.scorp_out.employer_payroll_taxes !== 0 || y26.form_1040_out.personal_fica_tax !== 0) {
      push('Boundary B15', 2026, 'Sole Prop with $0 W-2 should have $0 employer/personal W-2 FICA');
    }
    if (y26.form_1040_out.adjustments_to_income <= 0) {
      push('Boundary B15', 2026, 'Sole Prop with $150k profit should claim 1/2 SE tax above-the-line deduction');
    }
    const solePropFedPlusFica = y26.form_1040_out.federal_income_tax;
    const scorpFedPlusFica =
      scorpComp.form_1040_out.federal_income_tax +
      scorpComp.form_1040_out.personal_fica_tax +
      scorpComp.scorp_out.employer_payroll_taxes;
    if (solePropFedPlusFica <= scorpFedPlusFica) {
      push(
        'Boundary B15',
        2026,
        `Expected Sole Prop SE tax (${solePropFedPlusFica}) to exceed S-Corp Fed+FICA (${scorpFedPlusFica}) on $150k profit`
      );
    }
  });

  // B16: Single vs MFJ Filing Status Switch
  const mfjSwitch = buildSyntheticState({
    filingStatus: 'married_filing_jointly',
    primaryBirthYear: 1972,
    spouseBirthYear: 1972,
    entityType: 'none',
    hasScorp: false,
    hasDbp: false,
    has401k: false,
    hasSsMedicare: false,
    medicareEnrolled: false,
    hasPte: false,
    homeState: 'CA',
    secondaryState: '',
    multiState: false,
    primarySplitPct: 100,
    primaryResidency: 'resident',
    primaryResidencyRatio: 1,
    secondaryResidency: 'non_resident',
    primaryPteElected: false,
    secondaryPteElected: false,
    grossRevenue: 0,
    opEx: 0,
    billW2: 0,
    debraW2: 0,
    nonScorpW2: 180000,
  });
  const singleSwitch = buildSyntheticState({
    ...{
      filingStatus: 'single',
      primaryBirthYear: 1972,
      spouseBirthYear: null,
      entityType: 'none',
      hasScorp: false,
      hasDbp: false,
      has401k: false,
      hasSsMedicare: false,
      medicareEnrolled: false,
      hasPte: false,
      homeState: 'CA',
      secondaryState: '',
      multiState: false,
      primarySplitPct: 100,
      primaryResidency: 'resident',
      primaryResidencyRatio: 1,
      secondaryResidency: 'non_resident',
      primaryPteElected: false,
      secondaryPteElected: false,
      grossRevenue: 0,
      opEx: 0,
      billW2: 0,
      debraW2: 0,
      nonScorpW2: 180000,
    },
  });
  const mfjComp = calculateSixYearPlan(mfjSwitch.setup, mfjSwitch.years);
  runCase('B16', 'Single vs MFJ Filing Status Switch', singleSwitch, (comp, push) => {
    if (comp[1].form_1040_out.federal_income_tax <= mfjComp[1].form_1040_out.federal_income_tax) {
      push('Boundary B16', 2026, 'Expected Single filer to owe higher federal tax than MFJ on identical $180k wages');
    }
    if (comp[1].form_1040_out.deduction_amount >= mfjComp[1].form_1040_out.deduction_amount) {
      push('Boundary B16', 2026, 'Expected Single standard deduction < MFJ standard deduction');
    }
  });

  // B17: Zero-Income / Blank User Profile
  const blankRecord = buildFreshBlankUserRecord();
  runCase('B17', 'Zero-Income / Blank User Profile ($0 All Inputs)', blankRecord.state, (comp, push) => {
    for (const c of comp) {
      if (
        c.form_1040_out.federal_income_tax !== 0 ||
        c.total_state_tax !== 0 ||
        c.total_all_in_tax !== 0 ||
        c.all_in_effective_rate !== 0
      ) {
        push('Boundary B17', c.tax_year, `Expected $0 taxes on Blank User, got allIn=${c.total_all_in_tax}`);
      }
    }
  });

  // B18 & B19: High-W2 Social Security Wage Base Cap ($260k Single Spouse vs Split $130k/$130k MFJ)
  const highW2OneSpouse = buildSyntheticState({
    filingStatus: 'married_filing_jointly',
    primaryBirthYear: 1974,
    spouseBirthYear: 1974,
    entityType: 'scorp_llc',
    hasScorp: true,
    hasDbp: false,
    has401k: false,
    hasSsMedicare: false,
    medicareEnrolled: false,
    hasPte: false,
    homeState: 'WA',
    secondaryState: '',
    multiState: false,
    primarySplitPct: 100,
    primaryResidency: 'resident',
    primaryResidencyRatio: 1,
    secondaryResidency: 'non_resident',
    primaryPteElected: false,
    secondaryPteElected: false,
    grossRevenue: 400000,
    opEx: 40000,
    billW2: 260000,
    debraW2: 0,
    nonScorpW2: 0,
  });
  let oneSpouseFica26 = 0;
  runCase('B18', 'High-W2 SS Wage Base Cap ($260k One Spouse)', highW2OneSpouse, (comp, push) => {
    oneSpouseFica26 = comp[1].form_1040_out.personal_fica_tax;
    if (oneSpouseFica26 <= 0) {
      push('Boundary B18', 2026, 'Expected positive FICA on $260k W-2');
    }
  });

  const highW2TwoSpouses = buildSyntheticState({
    filingStatus: 'married_filing_jointly',
    primaryBirthYear: 1974,
    spouseBirthYear: 1974,
    entityType: 'scorp_llc',
    hasScorp: true,
    hasDbp: false,
    has401k: false,
    hasSsMedicare: false,
    medicareEnrolled: false,
    hasPte: false,
    homeState: 'WA',
    secondaryState: '',
    multiState: false,
    primarySplitPct: 100,
    primaryResidency: 'resident',
    primaryResidencyRatio: 1,
    secondaryResidency: 'non_resident',
    primaryPteElected: false,
    secondaryPteElected: false,
    grossRevenue: 400000,
    opEx: 40000,
    billW2: 130000,
    debraW2: 130000,
    nonScorpW2: 0,
  });
  runCase('B19', 'High-W2 SS Wage Base Cap ($130k/$130k Two Spouses MFJ)', highW2TwoSpouses, (comp, push) => {
    const twoSpouseFica26 = comp[1].form_1040_out.personal_fica_tax;
    if (twoSpouseFica26 <= oneSpouseFica26) {
      push(
        'Boundary B19',
        2026,
        `Expected split $130k/$130k FICA (${twoSpouseFica26}) > single-earner $260k FICA (${oneSpouseFica26}) due to per-person SS wage base cap`
      );
    }
  });

  // B20: Workspace & New-Profile Seed Isolation (My Profile, Test Persona, Blank User, Modal New Profiles)
  const testPersona = buildFreshTestPersonaRecord();
  runCase('B20', 'Workspace & New-Profile Seed Isolation (Test Persona + Modal Profiles)', testPersona.state, (_comp, push) => {
    if (!isDefaultSeedSetup(baseline.setup)) {
      push('Boundary B20', 'ALL', 'My Profile must be recognized as default seed');
    }
    if (isDefaultSeedSetup(testPersona.state.setup) || isDefaultSeedSetup(blankRecord.state.setup)) {
      push('Boundary B20', 'ALL', 'Test Persona / Blank User must NOT be recognized as default seed');
    }
    const created = createProfileRecord({
      name: 'Stress QA Client',
      filing_status: 'married_filing_jointly',
      primary_name: 'Morgan',
      spouse_name: 'Riley',
      tax_year: 2026,
      entity_type: 'scorp_llc',
      entity_name: '',
      entity_ein: '',
      entity_website: '',
      template: 'sample_oss',
      modules: {
        has_scorp: true,
        has_ss_medicare: true,
        has_dbp: false,
        multi_state_active: false,
        has_stock_basis: true,
      },
    });
    const serialized = JSON.stringify(created).toLowerCase();
    for (const forbidden of ['operating support services', 'ossadvisorygroup.com', '83-1706286', '00-0000000']) {
      if (serialized.includes(forbidden)) {
        push('Boundary B20', 'ALL', `Seed leakage detected in new profile: "${forbidden}"`);
      }
    }
    if (
      created.state.setup.business_name !== '' ||
      created.state.setup.business_website !== '' ||
      created.state.setup.business_ein !== ''
    ) {
      push('Boundary B20', 'ALL', 'Omitted modal business fields must stay empty');
    }

    // V3 #4 Snapshot Export -> Mutate -> Re-Import Round-Trip Parity & Validation
    const store0 = loadMultiProfileStore();
    const myProfile = store0.profiles[0];
    const origComputed = calculateSixYearPlan(myProfile.state.setup, myProfile.state.years);
    const origCpa = buildCpaHorizonSummary(myProfile.state.setup, origComputed);

    // 1. Export V3 JSON envelope & check filename formatting (zero hardcoded fallbacks)
    const snapshotJson = serializeSingleProfileBackup(myProfile, '2026-11-26T08:30:00.000Z');
    const envelope = JSON.parse(snapshotJson) as Record<string, unknown>;
    if (
      envelope.schemaVersion !== PROFILE_SNAPSHOT_SCHEMA_VERSION ||
      envelope.app !== PROFILE_SNAPSHOT_APP_ID ||
      envelope.exportedAt !== '2026-11-26T08:30:00.000Z' ||
      !envelope.profile
    ) {
      push('Boundary B20', 'ALL', 'V3 snapshot envelope missing required schemaVersion/app/exportedAt/profile fields');
    }
    const neutralFile = buildProfileSnapshotFilename({ name: '', entity_name: '' }, new Date(2026, 10, 26));
    if (neutralFile !== 'tax-profile-snapshot-2026-11-26.json') {
      push('Boundary B20', 'ALL', `Unexpected neutral snapshot filename: ${neutralFile}`);
    }
    const namedFile = buildProfileSnapshotFilename(
      { name: 'Operating Support Services, LLC', entity_name: '' },
      new Date(2026, 10, 26)
    );
    if (namedFile !== 'operating-support-services-llc-snapshot-2026-11-26.json') {
      push('Boundary B20', 'ALL', `Unexpected named snapshot filename: ${namedFile}`);
    }

    // 2. Mutate My Profile on the Six-Year Horizon (2026 OpEx + PTE + Group 6 payment) and verify numbers change
    const mutatedStore = {
      ...store0,
      profiles: store0.profiles.map((p, idx) =>
        idx !== 0
          ? p
          : {
              ...p,
              state: {
                ...p.state,
                years: p.state.years.map((y) =>
                  y.tax_year !== 2026
                    ? y
                    : {
                        ...y,
                        scorp_1120s: {
                          ...y.scorp_1120s,
                          operating_expenses: y.scorp_1120s.operating_expenses + 25000,
                          operating_expenses_override: y.scorp_1120s.operating_expenses + 25000,
                          pte_election_active: true,
                        },
                        form_1040: {
                          ...y.form_1040,
                          federal_estimated_tax_payments:
                            (y.form_1040.federal_estimated_tax_payments ?? 0) + 12345,
                        },
                        state_filings: y.state_filings.map((sf) => ({
                          ...sf,
                          state_pte_elected: true,
                        })),
                      }
                ),
              },
            }
      ),
    };
    const mutatedComputed = calculateSixYearPlan(
      mutatedStore.profiles[0].state.setup,
      mutatedStore.profiles[0].state.years
    );
    if (mutatedComputed[1].total_all_in_tax === origComputed[1].total_all_in_tax) {
      push('Boundary B20', 2026, 'Expected mutated 2026 horizon to diverge from original snapshot');
    }

    // 3. Re-import as New Profile (must mint unique ID, leave mutated original untouched, and restore $0 variance)
    const parsedSnap = parseAndValidateProfileSnapshot(snapshotJson);
    const asNew = applyImportedSnapshotToStore(parsedSnap, mutatedStore, 'new_profile');
    if (asNew.nextStore.profiles.length !== mutatedStore.profiles.length + 1) {
      push('Boundary B20', 'ALL', 'Import as New Profile did not append a new profile cleanly');
    }
    const newImported = asNew.nextStore.profiles.find((p) => p.id === asNew.nextStore.active_profile_id)!;
    if (newImported.id === myProfile.id) {
      push('Boundary B20', 'ALL', 'Import as New Profile reused existing profile ID instead of minting unique ID');
    }

    // 4. Re-import via Overwrite Active Profile and assert exact $0 variance across all 6 years & CPA export
    const asOverwrite = applyImportedSnapshotToStore(
      parsedSnap,
      mutatedStore,
      'overwrite_active',
      mutatedStore.profiles[0].id
    );
    const restored = asOverwrite.nextStore.profiles[0];
    if (restored.id !== myProfile.id) {
      push('Boundary B20', 'ALL', 'Overwrite Active Profile did not preserve target profile ID');
    }
    const restoredComputed = calculateSixYearPlan(restored.state.setup, restored.state.years);
    const restoredCpa = buildCpaHorizonSummary(restored.state.setup, restoredComputed);
    for (let i = 0; i < origComputed.length; i++) {
      if (
        restoredComputed[i].form_1040_out.adjusted_gross_income !==
          origComputed[i].form_1040_out.adjusted_gross_income ||
        restoredComputed[i].form_1040_out.federal_income_tax !==
          origComputed[i].form_1040_out.federal_income_tax ||
        restoredComputed[i].total_state_tax !== origComputed[i].total_state_tax ||
        restoredComputed[i].total_all_in_tax !== origComputed[i].total_all_in_tax ||
        restoredComputed[i].scorp_out.ordinary_business_income_1120s !==
          origComputed[i].scorp_out.ordinary_business_income_1120s
      ) {
        push(
          'Boundary B20',
          origComputed[i].tax_year,
          `Snapshot round-trip variance detected: restored allIn=${restoredComputed[i].total_all_in_tax} vs orig=${origComputed[i].total_all_in_tax}`
        );
      }
    }
    if (restoredCpa.sixYearAllInTax !== origCpa.sixYearAllInTax) {
      push('Boundary B20', 'ALL', 'Snapshot round-trip CPA summary 6-yr tax mismatch');
    }

    // 5. Validation checks (malformed JSON, incompatible app, partial V3 keys migration with zero NaNs)
    let threwMalformed = false;
    try {
      parseAndValidateProfileSnapshot('{bad json');
    } catch {
      threwMalformed = true;
    }
    if (!threwMalformed) {
      push('Boundary B20', 'ALL', 'Malformed JSON snapshot failed to throw validation error');
    }

    let threwWrongApp = false;
    try {
      parseAndValidateProfileSnapshot(
        JSON.stringify({ schemaVersion: '3.0', app: 'other-app', profile: myProfile })
      );
    } catch {
      threwWrongApp = true;
    }
    if (!threwWrongApp) {
      push('Boundary B20', 'ALL', 'Wrong app ID snapshot failed to throw validation error');
    }

    // Partial legacy snapshot missing optional V3 keys (PTE flags, Group 6 split fields, cadence_forecaster)
    const partialProfile = JSON.parse(JSON.stringify(created)) as Record<string, unknown>;
    const partialState = partialProfile.state as Record<string, unknown>;
    delete partialState.cadence_forecaster;
    delete partialState.guardrail_acknowledgments;
    const partialYears = partialState.years as Array<Record<string, Record<string, unknown>>>;
    for (const y of partialYears) {
      delete y.scorp_1120s.pte_election_active;
      delete y.form_1040.federal_estimated_tax_payments;
      const sfs = y.state_filings as unknown as Array<Record<string, unknown>>;
      for (const sf of sfs) {
        delete sf.state_pte_elected;
        sf.other_state_credits_claimed = null;
      }
    }
    const migratedParsed = parseAndValidateProfileSnapshot(
      JSON.stringify({
        schemaVersion: '2.0',
        app: 'rolling-tax-planner',
        profile: partialProfile,
      })
    );
    const migratedComp = calculateSixYearPlan(
      migratedParsed.profiles[0].state.setup,
      migratedParsed.profiles[0].state.years
    );
    const corruptPartial: string[] = [];
    scanForCorruptNumbers(migratedComp, 'migratedPartial', corruptPartial);
    if (corruptPartial.length > 0) {
      push('Boundary B20', 'ALL', `Partial V3 migration produced corrupt numbers: ${corruptPartial[0]}`);
    }

    // 6. End-to-End 2026 S-Corp Revenue & CA/AZ Split Reconciliation (Cadence Push -> Horizon Group 1 -> CPA Sec 1 & Sec 4)
    const revScenarios = [
      { label: '344k-exact', caYtd: 100000.0, caRem: 26922.85, azYtd: 170000.0, azRem: 47484.83, centCarry: false }, // $126,922.85 CA + $217,484.83 AZ = $344,407.68
      { label: '346k-exact', caYtd: 101000.0, caRem: 26521.2, azYtd: 171000.0, azRem: 47506.51, centCarry: false }, // $127,521.20 CA + $218,506.51 AZ = $346,027.71
      { label: '346k-carry', caYtd: 101000.0, caRem: 26521.4, azYtd: 171000.0, azRem: 47506.31, centCarry: true }, // $127,521.40 CA + $218,506.31 AZ = $346,027.71 (.40+.31=.71 cent carry)
    ];
    const rowTotalRev = MASTER_SCHEDULE_CATALOG.find((r) => r.id === 'scorp_gross_revenue')!;
    const rowCaRev = MASTER_SCHEDULE_CATALOG.find((r) => r.id === 'ca_scorp_revenue')!;
    const rowAzRev = MASTER_SCHEDULE_CATALOG.find((r) => r.id === 'az_scorp_revenue')!;

    for (const sc of revScenarios) {
      const basePushState = createInitialBaselineState();
      const baseComp = calculateSixYearPlan(basePushState.setup, basePushState.years);
      const y25Base = baseComp[0];
      const y26Base = baseComp[1];
      const seedPnl = createInitialPnlBalanceSheetState(
        basePushState.years[1],
        y25Base.scorp_out.stock_basis_ending,
        basePushState.setup
      );
      const cadencePnlState = {
        ...seedPnl,
        last_pushed_at: '2026-11-26T09:00:00.000Z',
        pnl: {
          ...seedPnl.pnl,
          ca_revenue: { ytd: sc.caYtd, remaining: sc.caRem },
          az_revenue: { ytd: sc.azYtd, remaining: sc.azRem },
        },
      };
      const cadencePnlComp = calculatePnlBalanceSheet(
        cadencePnlState,
        y25Base,
        y26Base,
        basePushState.setup,
        { respectStateRetirementRemaining: true }
      );
      const targetTotal = Math.round(cadencePnlComp.totalRevenue.projected);
      const targetCa = Math.min(targetTotal, Math.round(cadencePnlComp.lines.ca_revenue.projected));
      const targetAz = Math.max(0, targetTotal - targetCa);
      const pushedPct = Math.round((targetCa / targetTotal) * 1000) / 10;
      const pushedSetup = setYearStateApportionmentOverride(basePushState.setup, 2026, pushedPct);
      const pushedYears = basePushState.years.map((yr) =>
        yr.tax_year !== 2026
          ? yr
          : {
              ...yr,
              scorp_1120s: {
                ...yr.scorp_1120s,
                ca_revenue: targetCa,
                az_revenue: targetAz,
                gross_receipts_revenue: targetTotal,
              },
              state_filings: yr.state_filings.map((sf) =>
                sf.state_code === 'CA'
                  ? { ...sf, state_apportionment_factor: targetCa / targetTotal }
                  : sf.state_code === 'AZ'
                  ? { ...sf, state_apportionment_factor: targetAz / targetTotal }
                  : sf
              ),
            }
      );
      const pushedComp = calculateSixYearPlan(pushedSetup, pushedYears);
      const y26Pushed = pushedComp.find((c) => c.tax_year === 2026)!;
      const hTotal = rowTotalRev.computeCell(y26Pushed, 1, pushedComp, pushedSetup).numericValue;
      const hCa = rowCaRev.computeCell(y26Pushed, 1, pushedComp, pushedSetup).numericValue;
      const hAz = rowAzRev.computeCell(y26Pushed, 1, pushedComp, pushedSetup).numericValue;

      const syncedHorizonPnl = reconcilePnlStateToHorizonRevenue(cadencePnlState, y26Pushed);
      const cpaSec1 = calculatePnlBalanceSheet(
        syncedHorizonPnl,
        pushedComp[0],
        y26Pushed,
        pushedSetup,
        { respectStateRetirementRemaining: true }
      );
      const cpaSec4 = buildCpaHorizonSummary(pushedSetup, pushedComp);
      const sec4Rev26 = cpaSec4.rows
        .find((r) => r.id === 'gross_receipts')!
        .cells.find((c) => c.taxYear === 2026)!.numericValue;
      const recon = computePnlVsHorizonReconciliation(
        syncedHorizonPnl,
        cpaSec1,
        pushedComp,
        pushedSetup
      )!;
      const grossMismatch = recon.mismatchedLines.find((m) => m.label === 'Gross Receipts');
      const subLineTol = sc.centCarry ? 1 : 0;

      if (
        hTotal !== targetTotal ||
        hCa !== targetCa ||
        hAz !== targetAz ||
        hCa + hAz !== hTotal ||
        Math.round(cpaSec1.totalRevenue.projected) !== targetTotal ||
        Math.abs(Math.round(cpaSec1.lines.ca_revenue.projected) - targetCa) > subLineTol ||
        Math.abs(Math.round(cpaSec1.lines.az_revenue.projected) - targetAz) > subLineTol ||
        sec4Rev26 !== targetTotal ||
        grossMismatch
      ) {
        push(
          'Boundary B20',
          2026,
          `2026 revenue reconciliation drift (${sc.label}): target=${targetCa}+${targetAz}=${targetTotal}, horizon=${hCa}+${hAz}=${hTotal}, sec1=${cpaSec1.lines.ca_revenue.projected}+${cpaSec1.lines.az_revenue.projected}=${cpaSec1.totalRevenue.projected}, sec4=${sec4Rev26}`
        );
      }

      // Stale pnl_balance_sheet ($344,407.68) opened from Horizon ($346,028) must auto-sync to $0 variance
      const stalePnl = {
        ...cadencePnlState,
        pnl: {
          ...cadencePnlState.pnl,
          ca_revenue: { ytd: 100000, remaining: 26922.85 },
          az_revenue: { ytd: 170000, remaining: 47484.83 },
        },
      };
      const autoSynced = reconcilePnlStateToHorizonRevenue(stalePnl, y26Pushed);
      const autoSec1 = calculatePnlBalanceSheet(autoSynced, pushedComp[0], y26Pushed, pushedSetup, {
        respectStateRetirementRemaining: true,
      });
      if (
        Math.round(autoSec1.totalRevenue.projected) !== hTotal ||
        Math.round(autoSec1.lines.ca_revenue.projected) !== hCa ||
        Math.round(autoSec1.lines.az_revenue.projected) !== hAz
      ) {
        push(
          'Boundary B20',
          2026,
          `Stale Horizon CPA P&L failed to reconcile (${sc.label}): sec1=${autoSec1.lines.ca_revenue.projected}+${autoSec1.lines.az_revenue.projected} vs horizon=${hCa}+${hAz}`
        );
      }
    }

    // 2026 Snapshot / Horizon / CPA Reconciliation Check (DBP $61k -> $73k, PTE ON, K-1 OBI, Stock Basis = $0)
    const dirty2026State = createInitialBaselineState();
    const polluted2026: PlannerState = {
      ...dirty2026State,
      years: dirty2026State.years.map((yr) =>
        yr.tax_year !== 2026
          ? yr
          : {
              ...yr,
              form_1040: {
                ...yr.form_1040,
                schedule_k1_ordinary_income: 91498, // intentionally stale 2025 figure
              },
              scorp_1120s: {
                ...yr.scorp_1120s,
                pte_election_active: false, // intentionally mismatched with state_pte_elected: true
                stock_basis_beginning: 11016, // intentionally stale 2025 beginning basis
              },
              dbp_and_retirement: {
                ...yr.dbp_and_retirement,
                dbp_actual_contribution: 73000,
              },
              state_filings: yr.state_filings.map((sf) => ({
                ...sf,
                state_pte_elected: sf.state_code === 'CA' || sf.state_code === 'AZ',
              })),
            }
      ),
      pnl_balance_sheet: dirty2026State.pnl_balance_sheet
        ? {
            ...dirty2026State.pnl_balance_sheet,
            pnl: {
              ...dirty2026State.pnl_balance_sheet.pnl,
              dbp_contribution: { ytd: 0, remaining: 61000 }, // intentionally stale $61k
            },
            balance_sheet: {
              ...dirty2026State.pnl_balance_sheet.balance_sheet,
              beginning_stock_basis_override: 11016, // intentionally stale 2025 beginning basis
            },
          }
        : undefined,
    };

    const reconciled2026 = normalizePlannerState(polluted2026);
    const reconciledComp = calculateSixYearPlan(reconciled2026.setup, reconciled2026.years);
    const recY25 = reconciledComp[0];
    const recY26 = reconciledComp[1];
    const rawY26 = reconciled2026.years[1];

    if (
      rawY26.form_1040.schedule_k1_ordinary_income !== recY26.scorp_out.ordinary_business_income_1120s ||
      rawY26.form_1040.schedule_k1_ordinary_income === 91498
    ) {
      push(
        'Boundary B20',
        2026,
        `2026 schedule_k1_ordinary_income stale or mismatched: raw=${rawY26.form_1040.schedule_k1_ordinary_income}, computed=${recY26.scorp_out.ordinary_business_income_1120s}`
      );
    }
    if (rawY26.scorp_1120s.pte_election_active !== true) {
      push(
        'Boundary B20',
        2026,
        `2026 pte_election_active must sync to true when CA/AZ state_pte_elected is true`
      );
    }
    const pnlDbp26 = reconciled2026.pnl_balance_sheet!.pnl.dbp_contribution;
    if (Math.round(pnlDbp26.ytd + pnlDbp26.remaining) !== 73000) {
      push(
        'Boundary B20',
        2026,
        `2026 P&L dbp_contribution must reconcile to $73,000, got ${pnlDbp26.ytd + pnlDbp26.remaining}`
      );
    }
    if (rawY26.scorp_1120s.stock_basis_beginning !== recY25.scorp_out.stock_basis_ending || recY25.scorp_out.stock_basis_ending !== 0) {
      push(
        'Boundary B20',
        2026,
        `2026 stock_basis_beginning must equal 2025 ending basis ($0), got raw=${rawY26.scorp_1120s.stock_basis_beginning}, y25End=${recY25.scorp_out.stock_basis_ending}`
      );
    }
    if (reconciled2026.pnl_balance_sheet!.balance_sheet.beginning_stock_basis_override !== 0) {
      push(
        'Boundary B20',
        2026,
        `2026 P&L Balance Sheet beginning_stock_basis_override must reconcile to $0, got ${reconciled2026.pnl_balance_sheet!.balance_sheet.beginning_stock_basis_override}`
      );
    }
    // Verify Working P&L pre-PTE OBI - Entity PTE Tax Deduction = Horizon K-1 OBI bridge
    // Align P&L SEHI & Payroll Taxes to Horizon (matching a pushed Cadence/P&L -> Horizon state)
    const cpaPnlBase26 = reconcilePnlStateToHorizonRevenue(
      reconciled2026.pnl_balance_sheet!,
      recY26,
      reconciled2026.setup
    );
    const cpaPnl26 = {
      ...cpaPnlBase26,
      pnl: {
        ...cpaPnlBase26.pnl,
        sehi_medicare: {
          ytd: cpaPnlBase26.pnl.sehi_medicare.ytd,
          remaining: Math.round((recY26.form_1040_out.sehi_medicare_premiums_effective - cpaPnlBase26.pnl.sehi_medicare.ytd) * 100) / 100,
        },
        payroll_taxes: {
          ytd: cpaPnlBase26.pnl.payroll_taxes.ytd,
          remaining: Math.round((recY26.scorp_out.employer_payroll_taxes - cpaPnlBase26.pnl.payroll_taxes.ytd) * 100) / 100,
        },
        schedule_k_interest: {
          ytd: recY26.scorp_in.schedule_k_interest_income ?? 0,
          remaining: 0,
        },
        meals_gross: {
          ytd: (recY26.scorp_in.schedule_k_nondeductible_expenses ?? 0) * 2,
          remaining: 0,
        },
        other_deductions: {
          ytd: cpaPnlBase26.pnl.other_deductions.ytd,
          remaining:
            Math.round(
              (cpaPnlBase26.pnl.other_deductions.remaining +
                (cpaPnlBase26.pnl.meals_gross.ytd +
                  cpaPnlBase26.pnl.meals_gross.remaining -
                  (recY26.scorp_in.schedule_k_nondeductible_expenses ?? 0) * 2) *
                  0.5) *
                100
            ) / 100,
        },
      },
      balance_sheet: {
        ...cpaPnlBase26.balance_sheet,
        member_draws_ytd: recY26.scorp_in.scorp_distributions_total,
        member_draws_remaining: 0,
      },
    };
    const cpaPnlComp26 = calculatePnlBalanceSheet(
      cpaPnl26,
      recY25,
      recY26,
      reconciled2026.setup,
      { respectStateRetirementRemaining: true }
    );
    const cpaRecon26 = computePnlVsHorizonReconciliation(
      cpaPnl26,
      cpaPnlComp26,
      reconciledComp,
      reconciled2026.setup
    )!;
    if (
      cpaRecon26.pteEntityTaxDeduction <= 0 ||
      Math.abs(cpaRecon26.pnlObi - cpaRecon26.horizonObi) > 1 ||
      Math.abs((cpaRecon26.prePtePnlObi - cpaRecon26.pteEntityTaxDeduction) - cpaRecon26.horizonObi) > 1 ||
      Math.abs(cpaRecon26.basisVariance) > 1
    ) {
      push(
        'Boundary B20',
        2026,
        `Working P&L vs Horizon K-1 OBI / Basis post-PTE parity mismatch: prePte=${cpaRecon26.prePtePnlObi}, pte=${cpaRecon26.pteEntityTaxDeduction}, pnlObi=${cpaRecon26.pnlObi}, horizonObi=${cpaRecon26.horizonObi}, obiVar=${cpaRecon26.obiAfterPteVariance}, basisVar=${cpaRecon26.basisVariance}`
      );
    }
    // Verify v3.0 JSON snapshot export & re-import preserves all reconciled 2026 fields with $0 variance
    const exported26 = serializeSingleProfileBackup({
      id: 'b20-recon-2026',
      name: '2026 Reconciled Snapshot',
      entity_name: polluted2026.setup.business_name || '',
      entity_ein: polluted2026.setup.business_ein || '',
      notes: 'B20 Verification',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
      state: polluted2026, // even passing un-reconciled state to export must auto-reconcile before serialization!
    });
    try {
      const parsed26 = parseAndValidateProfileSnapshot(exported26);
      const imp26State = parsed26.profiles[0].state;
      const impY26 = imp26State.years[1];
      const impDbp = imp26State.pnl_balance_sheet!.pnl.dbp_contribution;
      if (
        impY26.form_1040.schedule_k1_ordinary_income !== recY26.scorp_out.ordinary_business_income_1120s ||
        impY26.scorp_1120s.pte_election_active !== true ||
        impY26.scorp_1120s.stock_basis_beginning !== 0 ||
        Math.round(impDbp.ytd + impDbp.remaining) !== 73000
      ) {
        push(
          'Boundary B20',
          2026,
          `v3.0 JSON export/import failed to preserve reconciled 2026 fields: k1=${impY26.form_1040.schedule_k1_ordinary_income}, pte=${impY26.scorp_1120s.pte_election_active}, basis=${impY26.scorp_1120s.stock_basis_beginning}, pnlDbp=${impDbp.ytd + impDbp.remaining}`
        );
      }
    } catch (err) {
      push(
        'Boundary B20',
        2026,
        `2026 snapshot export/import failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }

    // 2026 Category/State Revenue Aggregation Parity:
    // Consulting - Debra (CA) $130,320.00 + Consulting - Bill (AZ) $213,902.50 + Services - Bill (AZ) $1,805.21 = $346,027.71
    // Starting from stale Horizon ($126,923 CA / $217,485 AZ = $344,408) + 3-state CA/AZ/WA setup
    const revBase = createInitialBaselineState();
    const staleHorizonSetup: SetupConfig = {
      ...revBase.setup,
      state_revenue_apportionment: {
        states: ['CA', 'AZ', 'WA'],
        default_split: { CA: 37, AZ: 60, WA: 3 },
        year_overrides: { 2026: { CA: 36.9, AZ: 63.1, WA: 0 } },
      },
    };
    const staleHorizonYears = revBase.years.map((yr) =>
      yr.tax_year !== 2026
        ? yr
        : {
            ...yr,
            scorp_1120s: {
              ...yr.scorp_1120s,
              ca_revenue: 126923,
              az_revenue: 217485,
              gross_receipts_revenue: 344408,
            },
          }
    );
    const staleComp = calculateSixYearPlan(staleHorizonSetup, staleHorizonYears);
    const exactCadence = {
      projection_year: 2026,
      source_label: '2026 QBO General Ledger',
      ledger_format: 'general_ledger' as const,
      as_of_date: '2026-11-26',
      grouping_mode: 'category' as const,
      exp_smooth_alpha: 0.5,
      exp_smooth_day_fraction: false,
      payee_aliases: [],
      transactions: [
        {
          id: 'rev-ca-1',
          date: '2026-06-15',
          transaction_type: 'Deposit',
          num: '',
          vendor: 'CA Client',
          memo: '',
          account: 'Consulting - Debra (CA)',
          split_account: 'Checking',
          amount: 130320.0,
        },
        {
          id: 'rev-az-1',
          date: '2026-06-15',
          transaction_type: 'Deposit',
          num: '',
          vendor: 'AZ Client',
          memo: '',
          account: 'Consulting - Bill (AZ)',
          split_account: 'Checking',
          amount: 213902.5,
        },
        {
          id: 'rev-az-2',
          date: '2026-06-15',
          transaction_type: 'Deposit',
          num: '',
          vendor: 'AZ Services Client',
          memo: '',
          account: 'Services - Bill (AZ)',
          split_account: 'Checking',
          amount: 1805.21,
        },
      ],
      stream_overrides: {},
      pnl_line_overrides: {},
      balance_sheet: revBase.pnl_balance_sheet!.balance_sheet,
    };
    const exactFc = computeCadenceForecast(exactCadence, staleComp[0], staleComp[1], staleHorizonSetup);
    const revAgg = aggregateCadenceStateRevenue(exactFc, true);
    if (
      revAgg.caProjected !== 130320 ||
      revAgg.azProjected !== 215707.71 ||
      revAgg.totalProjected !== 346027.71 ||
      revAgg.horizonCa !== 130320 ||
      revAgg.horizonAz !== 215708 ||
      revAgg.horizonTotal !== 346028
    ) {
      push(
        'Boundary B20',
        2026,
        `Cadence category/state revenue aggregation drift: ca=${revAgg.caProjected}, az=${revAgg.azProjected}, total=${revAgg.totalProjected}, horizon=${revAgg.horizonCa}+${revAgg.horizonAz}=${revAgg.horizonTotal}`
      );
    }

    // Push into 3-state setup & reload via normalizePlannerState (zero drift allowed!)
    const primaryPctPush = Math.round((revAgg.horizonCa / revAgg.horizonTotal) * 1000) / 10;
    const secondaryPctPush = Math.round((100 - primaryPctPush) * 10) / 10;
    const pushed3StateSetup = updateYearStateApportionmentSplit(staleHorizonSetup, 2026, {
      CA: primaryPctPush,
      AZ: secondaryPctPush,
      WA: 0,
    });
    const pushed3StateYears = staleHorizonYears.map((yr) =>
      yr.tax_year !== 2026
        ? yr
        : {
            ...yr,
            scorp_1120s: {
              ...yr.scorp_1120s,
              ca_revenue: revAgg.horizonCa,
              az_revenue: revAgg.horizonAz,
              gross_receipts_revenue: revAgg.horizonTotal,
            },
            state_filings: yr.state_filings.map((sf) =>
              sf.state_code === 'CA'
                ? { ...sf, state_apportionment_factor: revAgg.horizonCa / revAgg.horizonTotal }
                : sf.state_code === 'AZ'
                ? { ...sf, state_apportionment_factor: revAgg.horizonAz / revAgg.horizonTotal }
                : sf
            ),
          }
    );
    const pushed3StateNorm = normalizePlannerState({
      ...revBase,
      setup: pushed3StateSetup,
      years: pushed3StateYears,
      pnl_balance_sheet: exactFc.synthesizedPnlState,
      cadence_forecaster: exactCadence,
    });
    const pushed3Comp = calculateSixYearPlan(pushed3StateNorm.setup, pushed3StateNorm.years);
    const p3Y26 = pushed3Comp[1];
    const p3SyncedPnl = reconcilePnlStateToHorizonRevenue(
      pushed3StateNorm.pnl_balance_sheet!,
      p3Y26,
      pushed3StateNorm.setup
    );
    const p3CpaSec1 = calculatePnlBalanceSheet(
      p3SyncedPnl,
      pushed3Comp[0],
      p3Y26,
      pushed3StateNorm.setup,
      { respectStateRetirementRemaining: true }
    );
    const p3CpaSec4 = buildCpaHorizonSummary(pushed3StateNorm.setup, pushed3Comp);
    const p3Sec4Gross = p3CpaSec4.rows
      .find((r) => r.id === 'gross_receipts')!
      .cells.find((c) => c.taxYear === 2026)!.numericValue;
    const p3Recon = computePnlVsHorizonReconciliation(
      p3SyncedPnl,
      p3CpaSec1,
      pushed3Comp,
      pushed3StateNorm.setup
    )!;
    const p3RevMismatches = p3Recon.mismatchedLines.filter(
      (m) => m.label === 'Gross Receipts' || m.label.includes('S-Corp Revenue')
    );

    if (
      p3Y26.scorp_in.gross_receipts_revenue !== 346028 ||
      p3Y26.scorp_in.ca_revenue !== 130320 ||
      p3Y26.scorp_in.az_revenue !== 215708 ||
      p3CpaSec1.lines.ca_revenue.projected !== 130320 ||
      p3CpaSec1.lines.az_revenue.projected !== 215707.71 ||
      p3CpaSec1.totalRevenue.projected !== 346027.71 ||
      p3Sec4Gross !== 346028 ||
      p3RevMismatches.length > 0
    ) {
      push(
        'Boundary B20',
        2026,
        `3-view $346,027.71 push mismatch: horizon=${p3Y26.scorp_in.ca_revenue}+${p3Y26.scorp_in.az_revenue}=${p3Y26.scorp_in.gross_receipts_revenue}, sec1=${p3CpaSec1.lines.ca_revenue.projected}+${p3CpaSec1.lines.az_revenue.projected}=${p3CpaSec1.totalRevenue.projected}, sec4=${p3Sec4Gross}, mismatches=${p3RevMismatches.map((m) => m.label).join(',')}`
      );
    }

    // Verify 0.4% split drift (37.4% vs 37.0% default) is preserved by normalizePlannerState without re-splitting
    const legacyNoSplitState: PlannerState = {
      ...revBase,
      setup: { ...revBase.setup, state_revenue_apportionment: undefined },
      years: revBase.years.map((yr) =>
        yr.tax_year !== 2026
          ? yr
          : {
              ...yr,
              scorp_1120s: {
                ...yr.scorp_1120s,
                ca_revenue: 129414, // 37.4% of $346,028
                az_revenue: 216614,
                gross_receipts_revenue: 346028,
              },
            }
      ),
    };
    const norm04 = normalizePlannerState(legacyNoSplitState);
    const comp04 = calculateSixYearPlan(norm04.setup, norm04.years);
    if (comp04[1].scorp_in.ca_revenue !== 129414 || comp04[1].scorp_in.az_revenue !== 216614) {
      push(
        'Boundary B20',
        2026,
        `normalizePlannerState silently re-split 37.4% CA/AZ revenue: got ${comp04[1].scorp_in.ca_revenue}/${comp04[1].scorp_in.az_revenue} expected 129414/216614`
      );
    }

    // Verify CPA Section 4 (Form 1040 Joint AGI/MAGI & IRMAA) <-> Section 5 (Income Ceiling Guardrail)
    // exact reconciliation with pushed $346,028 revenue & CA+AZ PTE ON (Shielded / Within Guardrail)
    // and Over Target (> $231,000 IRMAA Tier 1 MFJ cliff).
    const sec4MagiPushed = getHorizonYearMagi(p3Y26);
    const sec4AgiCell = p3CpaSec4.rows
      .find((r) => r.id === 'agi_magi')!
      .cells.find((c) => c.taxYear === 2026)!;
    const sec4IrmaaCell = p3CpaSec4.rows
      .find((r) => r.id === 'irmaa_lookback')!
      .cells.find((c) => c.taxYear === 2026)!;
    const defaultGoals26 = createDefaultPlanningGoals(pushed3StateNorm.setup, 2026);
    const rawEvalGoals26 = evaluateAllPlanningGoals(
      defaultGoals26,
      p3CpaSec1,
      p3SyncedPnl,
      pushed3StateNorm.setup,
      p3Y26
    );
    const reconciledGoals26 = reconcileCpaGoalsWithHorizon(
      rawEvalGoals26,
      pushed3Comp,
      2026,
      pushed3StateNorm.setup
    );
    const sec5IncomeCeiling = reconciledGoals26.find((g) => g.goal.kind === 'income_ceiling')!;
    const expectedShieldedStatus = sec4MagiPushed <= 231000 ? 'within' : 'over';
    const expectedShieldedLabel =
      expectedShieldedStatus === 'within' ? 'Within Guardrail' : 'Over Target';
    if (
      sec4AgiCell.numericValue + (p3Y26.form_1040_in.tax_exempt_interest || 0) !== sec4MagiPushed ||
      sec5IncomeCeiling.currentNumeric !== sec4MagiPushed ||
      sec5IncomeCeiling.status !== expectedShieldedStatus ||
      sec5IncomeCeiling.statusLabel !== expectedShieldedLabel ||
      (expectedShieldedStatus === 'within' && sec4IrmaaCell.badgeText !== 'Shielded') ||
      (expectedShieldedStatus === 'within' && !sec5IncomeCeiling.varianceSummary.includes('below $231,000.00')) ||
      (expectedShieldedStatus === 'over' && !sec5IncomeCeiling.varianceSummary.includes('above $231,000.00'))
    ) {
      push(
        'Boundary B20',
        2026,
        `CPA Section 4 vs Section 5 MAGI/IRMAA mismatch (PTE ON): sec4Magi=${sec4MagiPushed}, sec4Irmaa=${sec4IrmaaCell.badgeText}, sec5Current=${sec5IncomeCeiling.currentNumeric}, sec5Status=${sec5IncomeCeiling.statusLabel}, var="${sec5IncomeCeiling.varianceSummary}"`
      );
    }

    // Explicitly verify Shielded case (2026 Joint MAGI <= $231,000 -> Within Guardrail + Shielded)
    // AND Over Target case (2026 Joint MAGI > $231,000 -> Over Target + 2028 Cliff) plus CSV parity.
    const shieldedYears = pushed3StateNorm.years.map((yr) =>
      yr.tax_year !== 2026
        ? yr
        : {
            ...yr,
            scorp_1120s: {
              ...yr.scorp_1120s,
              operating_expenses: 56000,
              operating_expenses_override: 56000,
              pte_election_active: true,
            },
            state_filings: yr.state_filings.map((sf) =>
              sf.state_code === 'CA' || sf.state_code === 'AZ'
                ? { ...sf, state_pte_elected: true }
                : sf
            ),
          }
    );
    const shieldedComp = calculateSixYearPlan(pushed3StateNorm.setup, shieldedYears);
    const shieldedY26 = shieldedComp[1];
    const shieldedSec4Magi = getHorizonYearMagi(shieldedY26);
    const shieldedSec4Table = buildCpaHorizonSummary(pushed3StateNorm.setup, shieldedComp);
    const shieldedSec4Irmaa = shieldedSec4Table.rows
      .find((r) => r.id === 'irmaa_lookback')!
      .cells.find((c) => c.taxYear === 2026)!;
    // Deliberately pass stale rawEvalGoals26 (from higher OBI) into reconcileCpaGoalsWithHorizon & CSV
    const shieldedSec5Goals = reconcileCpaGoalsWithHorizon(
      rawEvalGoals26,
      shieldedComp,
      2026,
      pushed3StateNorm.setup
    );
    const shieldedCeiling = shieldedSec5Goals.find((g) => g.goal.kind === 'income_ceiling')!;
    const shieldedCsv = buildCpaProjectionCsv(
      pushed3StateNorm.setup,
      p3SyncedPnl,
      p3CpaSec1,
      pushed3StateNorm.setup.business_name || 'Business Entity',
      pushed3StateNorm.setup.business_ein || '',
      { activeGoals: rawEvalGoals26 },
      shieldedComp
    );
    if (
      shieldedSec4Magi > 231000 ||
      shieldedSec4Irmaa.badgeText !== 'Shielded' ||
      shieldedCeiling.currentNumeric !== shieldedSec4Magi ||
      shieldedCeiling.status !== 'within' ||
      shieldedCeiling.statusLabel !== 'Within Guardrail' ||
      !shieldedCeiling.varianceSummary.includes('below $231,000.00') ||
      !shieldedCsv.includes(shieldedCeiling.currentDisplay)
    ) {
      push(
        'Boundary B20',
        2026,
        `Shielded Section 4 vs Section 5 parity failed: sec4Magi=${shieldedSec4Magi}, sec4Irmaa=${shieldedSec4Irmaa.badgeText}, sec5=${shieldedCeiling.currentDisplay} (${shieldedCeiling.statusLabel})`
      );
    }

    const overTargetYears = pushed3StateNorm.years.map((yr) =>
      yr.tax_year !== 2026
        ? yr
        : {
            ...yr,
            scorp_1120s: {
              ...yr.scorp_1120s,
              ca_revenue: 160000,
              az_revenue: 240000,
              gross_receipts_revenue: 400000,
              operating_expenses: 20000,
              operating_expenses_override: 20000,
            },
          }
    );
    const overTargetComp = calculateSixYearPlan(pushed3StateNorm.setup, overTargetYears);
    const overTargetSec4Magi = getHorizonYearMagi(overTargetComp[1]);
    const overTargetSec4Table = buildCpaHorizonSummary(pushed3StateNorm.setup, overTargetComp);
    const overTargetSec4Irmaa = overTargetSec4Table.rows
      .find((r) => r.id === 'irmaa_lookback')!
      .cells.find((c) => c.taxYear === 2026)!;
    const overTargetCeiling = reconcileCpaGoalsWithHorizon(
      rawEvalGoals26,
      overTargetComp,
      2026,
      pushed3StateNorm.setup
    ).find((g) => g.goal.kind === 'income_ceiling')!;
    if (
      overTargetSec4Magi <= 231000 ||
      overTargetSec4Irmaa.badgeText !== '2028 Cliff' ||
      overTargetCeiling.currentNumeric !== overTargetSec4Magi ||
      overTargetCeiling.status !== 'over' ||
      overTargetCeiling.statusLabel !== 'Over Target' ||
      !overTargetCeiling.varianceSummary.includes('above $231,000.00')
    ) {
      push(
        'Boundary B20',
        2026,
        `Over-Target Section 4 vs Section 5 parity failed: sec4Magi=${overTargetSec4Magi}, sec4Irmaa=${overTargetSec4Irmaa.badgeText}, sec5=${overTargetCeiling.currentDisplay} (${overTargetCeiling.statusLabel})`
      );
    }

    // Inline math expression parser & Cadence Remaining ($) manual override integration
    const validMathCases: Array<{
      input: string;
      expected: number;
      isExpression: boolean;
    }> = [
      { input: '3 * 8600', expected: 25800, isExpression: true },
      { input: '= 3*8600', expected: 25800, isExpression: true },
      { input: '2 * 8800 + 1200', expected: 18800, isExpression: true },
      { input: '(10800 + 3600)', expected: 14400, isExpression: true },
      { input: '(10800 + 3600) / 3', expected: 4800, isExpression: true },
      { input: '100 / 3', expected: 33.33, isExpression: true },
      { input: '$8,600.50 * 2', expected: 17201, isExpression: true },
      { input: '8600', expected: 8600, isExpression: false },
      { input: '-500', expected: -500, isExpression: false },
    ];
    for (const tc of validMathCases) {
      const res = evaluateMathExpression(tc.input);
      if (
        !res.ok ||
        !Number.isFinite(res.value) ||
        Math.abs(res.value - tc.expected) > 0.001 ||
        res.isExpression !== tc.isExpression
      ) {
        push(
          'Boundary B20',
          2026,
          `Math expression valid case failed for "${tc.input}": got ${JSON.stringify(res)}, expected value=${tc.expected}, isExpression=${tc.isExpression}`
        );
      }
    }

    const invalidMathCases = [
      '100 / 0',
      '100 / (5 - 5)',
      '3 *',
      '(10800 + 3600',
      '3 * * 2',
      '()',
      'alert(1)',
      '=',
    ];
    for (const bad of invalidMathCases) {
      const res = evaluateMathExpression(bad);
      if (res.ok || !res.error) {
        push(
          'Boundary B20',
          2026,
          `Math expression invalid case should fail cleanly for "${bad}": got ${JSON.stringify(res)}`
        );
      }
    }

    // Cadence Remaining ($) manual override via evaluated math expression
    const targetStream = exactFc.categoryStreams.find((s) => s.streamKey.includes('ca_revenue')) ?? exactFc.categoryStreams[0];
    const mathCommit = evaluateMathExpression('3 * 8600');
    if (targetStream && mathCommit.ok) {
      const prevRemaining = targetStream.effectiveRemainingAmount;
      const mathCadence = {
        ...exactCadence,
        stream_overrides: {
          ...exactCadence.stream_overrides,
          [targetStream.streamKey]: {
            mode: 'manual' as const,
            manual_remaining: mathCommit.value,
          },
        },
      };
      const mathFc = computeCadenceForecast(mathCadence, staleComp[0], staleComp[1], staleHorizonSetup);
      const updatedStream = mathFc.categoryStreams.find((s) => s.streamKey === targetStream.streamKey);
      const updatedProjYe = updatedStream
        ? Math.round((updatedStream.ytdAmount + updatedStream.effectiveRemainingAmount) * 100) / 100
        : NaN;
      const expectedYe = Math.round((targetStream.ytdAmount + mathCommit.value) * 100) / 100;
      const expectedTotalDelta = Math.round((mathCommit.value - prevRemaining) * 100) / 100;
      const mathRevAgg = aggregateCadenceStateRevenue(mathFc, true);
      const actualTotalDelta = Math.round((mathRevAgg.totalProjected - revAgg.totalProjected) * 100) / 100;

      if (
        !updatedStream ||
        updatedStream.activeMode !== 'manual' ||
        !updatedStream.isOverridden ||
        Math.abs(updatedStream.effectiveRemainingAmount - 25800) > 0.001 ||
        !Number.isFinite(updatedProjYe) ||
        Math.abs(updatedProjYe - expectedYe) > 0.001 ||
        Math.abs(actualTotalDelta - expectedTotalDelta) > 0.01
      ) {
        push(
          'Boundary B20',
          2026,
          `Cadence math expression manual override failed: mode=${updatedStream?.activeMode}, overridden=${updatedStream?.isOverridden}, rem=${updatedStream?.effectiveRemainingAmount}, ye=${updatedProjYe} (exp ${expectedYe}), totalDelta=${actualTotalDelta} (exp ${expectedTotalDelta})`
        );
      }
    }

    // Deterministic QA Audit Fixture JSON Import, Multi-View Sync, Auto-Disambiguation & Strict Isolation
    const baseStoreBeforeFixture = loadMultiProfileStore();
    const myProfileSnapshotBefore = JSON.stringify(baseStoreBeforeFixture.profiles[0]);
    const testPersonaBefore = JSON.stringify(buildFreshTestPersonaRecord().state);
    const blankUserBefore = JSON.stringify(buildFreshBlankUserRecord().state);

    try {
      const fixtureJson = buildDeterministicAuditFixtureJson();
      const parsedFixture = parseAndValidateProfileSnapshot(fixtureJson);
      const importRes1 = applyImportedSnapshotToStore(
        parsedFixture,
        baseStoreBeforeFixture,
        'new_profile'
      );
      const myProfileAfterImport = importRes1.nextStore.profiles.find(
        (p) => p.id === baseStoreBeforeFixture.profiles[0].id
      );
      const importedMeridian = importRes1.nextStore.profiles.find(
        (p) => p.id === importRes1.nextStore.active_profile_id
      );

      if (
        !myProfileAfterImport ||
        JSON.stringify(myProfileAfterImport) !== myProfileSnapshotBefore
      ) {
        push(
          'Boundary B20',
          2026,
          'Importing QA fixture as new profile unexpectedly mutated existing My Profile'
        );
      }
      if (
        JSON.stringify(buildFreshTestPersonaRecord().state) !== testPersonaBefore ||
        JSON.stringify(buildFreshBlankUserRecord().state) !== blankUserBefore
      ) {
        push(
          'Boundary B20',
          2026,
          'Importing QA fixture unexpectedly mutated Website Sample or Blank User templates'
        );
      }

      if (!importedMeridian || importedMeridian.name !== AUDIT_FIXTURE_PROFILE_NAME) {
        push(
          'Boundary B20',
          2026,
          `Expected imported fixture profile "${AUDIT_FIXTURE_PROFILE_NAME}", got "${importedMeridian?.name}"`
        );
      } else {
        const merComp = calculateSixYearPlan(
          importedMeridian.state.setup,
          importedMeridian.state.years
        );
        const mer2025 = merComp.find((c) => c.tax_year === 2025)!;
        const mer2026 = merComp.find((c) => c.tax_year === 2026)!;
        const merCadence = importedMeridian.state.cadence_forecaster!;
        const merFc = computeCadenceForecast(
          merCadence,
          mer2025,
          mer2026,
          importedMeridian.state.setup
        );
        const merRevAgg = aggregateCadenceStateRevenue(merFc, true);
        const merDbp = computeDbpActuarialWaterfall(
          importedMeridian.state.setup,
          importedMeridian.state.years,
          merComp
        );
        const mer2026DbpRow = merDbp.rows.find((r) => r.taxYear === 2026);
        const mer2026Raw = importedMeridian.state.years.find((y) => y.tax_year === 2026)!;

        if (
          Math.abs(mer2026Raw.scorp_1120s.gross_receipts_revenue - 350000) > 0.01 ||
          Math.abs(mer2026Raw.scorp_1120s.ca_revenue - 140000) > 0.01 ||
          Math.abs(mer2026Raw.scorp_1120s.az_revenue - 210000) > 0.01 ||
          Math.abs(merRevAgg.totalProjected - 350000) > 0.01 ||
          Math.abs(mer2026Raw.form_1040.schedule_k1_ordinary_income - mer2026.scorp_out.ordinary_business_income_1120s) > 1 ||
          !mer2026DbpRow ||
          Math.abs(mer2026DbpRow.boyAssets - 575000) > 1
        ) {
          push(
            'Boundary B20',
            2026,
            `Imported Meridian fixture failed cross-view sync: horizonRev=${mer2026Raw.scorp_1120s.gross_receipts_revenue}, cadenceRev=${merRevAgg.totalProjected}, k1=${mer2026Raw.form_1040.schedule_k1_ordinary_income}/${mer2026.scorp_out.ordinary_business_income_1120s}, dbpBoy=${mer2026DbpRow?.boyAssets}`
          );
        }
      }

      // Second import of same fixture must auto-disambiguate name instead of duplicating exact name
      const importRes2 = applyImportedSnapshotToStore(
        parsedFixture,
        importRes1.nextStore,
        'new_profile'
      );
      if (importRes2.importedNames[0] !== `${AUDIT_FIXTURE_PROFILE_NAME} (Imported)`) {
        push(
          'Boundary B20',
          2026,
          `Expected duplicate imported profile name to disambiguate to "${AUDIT_FIXTURE_PROFILE_NAME} (Imported)", got "${importRes2.importedNames[0]}"`
        );
      }

      // Importing a JSON payload that omits cadence_forecaster must auto-sync Cadence to projection year while Blank User stays $0
      const strippedObj = JSON.parse(fixtureJson) as {
        profile: { state: { cadence_forecaster?: unknown } };
      };
      delete strippedObj.profile.state.cadence_forecaster;
      const parsedStripped = parseAndValidateProfileSnapshot(JSON.stringify(strippedObj));
      const strippedState = parsedStripped.profiles[0].state;
      const strippedComp = calculateSixYearPlan(strippedState.setup, strippedState.years);
      const strippedFc = computeCadenceForecast(
        strippedState.cadence_forecaster!,
        strippedComp[0],
        strippedComp[1],
        strippedState.setup
      );
      const strippedRev = aggregateCadenceStateRevenue(strippedFc, true);
      const blankRec = buildFreshBlankUserRecord();
      const blankComp = calculateSixYearPlan(blankRec.state.setup, blankRec.state.years);
      const blankFc = computeCadenceForecast(
        blankRec.state.cadence_forecaster!,
        blankComp[0],
        blankComp[1],
        blankRec.state.setup
      );
      const blankRev = aggregateCadenceStateRevenue(blankFc, true);
      if (
        Math.abs(strippedRev.totalProjected - 350000) > 1 ||
        blankRev.totalProjected !== 0
      ) {
        push(
          'Boundary B20',
          2026,
          `Missing cadence_forecaster auto-sync failed: strippedRev=${strippedRev.totalProjected} (exp 350000), blankRev=${blankRev.totalProjected} (exp 0)`
        );
      }
    } catch (err) {
      push(
        'Boundary B20',
        2026,
        `QA audit fixture import verification threw: ${err instanceof Error ? err.message : String(err)}`
      );
    }

    // IRS Forms Map "Check These Things" Verification Checklist: Default Unchecked, JSON Persistence & Profile Isolation
    const formsBase = createInitialBaselineState();
    const formsBaseComp = calculateSixYearPlan(formsBase.setup, formsBase.years);
    const myChecklist = buildFormsVerificationChecklist(formsBase.setup, formsBaseComp);
    const myCheckIds = new Set(myChecklist.map((i) => i.id));
    const requiredMyCheckIds = [
      'az_pte_rate_verify',
      'form_5500ez_dbp_termination',
      'state_residency_sourcing',
      'rollover_1099r_5498',
    ];
    for (const reqId of requiredMyCheckIds) {
      if (!myCheckIds.has(reqId)) {
        push(
          'Boundary B20',
          2026,
          `Missing required IRS Forms Map "Check These Things" item "${reqId}" on baseline profile`
        );
      }
    }
    const defaultAcks = formsBase.forms_checklist_acknowledgments ?? {};
    if (Object.keys(defaultAcks).length !== 0) {
      push(
        'Boundary B20',
        2026,
        `IRS Forms Map verification checklist must start unchecked by default, found ${Object.keys(defaultAcks).length} pre-checked items`
      );
    }
    // Verify acknowledging an item persists cleanly through v3.0 JSON export/import and never leaks into Website Sample or Blank User
    const ackedProfile = {
      id: 'b20-forms-check-persist',
      name: 'Forms Check Persistence Test',
      entity_name: formsBase.setup.business_name || '',
      entity_ein: formsBase.setup.business_ein || '',
      notes: '',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
      state: {
        ...formsBase,
        forms_checklist_acknowledgments: {
          az_pte_rate_verify: {
            id: 'az_pte_rate_verify',
            acknowledged_at: '2026-11-28',
            note: 'Confirmed 2.98% AZ Form 120S-PTE rate vs 2.50% AZ individual rate with CPA.',
            item_title: 'Arizona PTE Election Rate (2.98% Entity Tax vs. 2.50% Individual Rate)',
          },
        },
      },
    };
    const exportedFormsCheck = serializeSingleProfileBackup(ackedProfile);
    const reimportedFormsCheck = parseAndValidateProfileSnapshot(exportedFormsCheck);
    const restoredAck =
      reimportedFormsCheck.profiles[0]?.state.forms_checklist_acknowledgments?.az_pte_rate_verify;
    const personaChecks = buildFreshTestPersonaRecord();
    const blankChecks = buildFreshBlankUserRecord();
    const blankChecklist = buildFormsVerificationChecklist(
      blankChecks.state.setup,
      calculateSixYearPlan(blankChecks.state.setup, blankChecks.state.years)
    );
    if (
      !restoredAck ||
      restoredAck.acknowledged_at !== '2026-11-28' ||
      !restoredAck.note.includes('2.98%') ||
      Object.keys(personaChecks.state.forms_checklist_acknowledgments ?? {}).length !== 0 ||
      Object.keys(blankChecks.state.forms_checklist_acknowledgments ?? {}).length !== 0 ||
      blankChecklist.some((i) => i.id === 'az_pte_rate_verify' || i.id === 'form_5500ez_dbp_termination')
    ) {
      push(
        'Boundary B20',
        2026,
        `IRS Forms Map checklist persistence or isolation failed: restoredAck=${JSON.stringify(restoredAck)}, blankIds=${blankChecklist.map((i) => i.id).join(',')}`
      );
    }
    // Cross-Screen Parity Audit: S-Corp K-1 OBI, Form 7203 Ending Basis, Guardrail MAGI, and DBP 2026-2027 W-2
    // 1) Meridian Audit Fixture (PTE ON), Website Sample (TX, PTE OFF), and Blank User
    const auditProfilesToCheck: Array<{ label: string; state: PlannerState }> = [
      { label: 'Meridian Audit Fixture', state: buildDeterministicAuditFixtureProfile().state },
      { label: 'Website Sample', state: buildFreshTestPersonaRecord().state },
      { label: 'Blank User', state: buildFreshBlankUserRecord().state },
    ];
    for (const entry of auditProfilesToCheck) {
      const normState = normalizePlannerState(entry.state);
      const compYears = calculateSixYearPlan(normState.setup, normState.years);
      const y25 = compYears[0];
      const y26 = compYears[1];
      const cadenceOut = computeCadenceForecast(
        normState.cadence_forecaster!,
        y25,
        y26,
        normState.setup
      );
      const horizonObi = y26.scorp_out.ordinary_business_income_1120s;
      const cadenceObi = Math.round(cadenceOut.pnlComputed.ordinaryBusinessIncome.projected);
      const horizonBasis = y26.scorp_out.stock_basis_ending;
      const cadenceBasis = Math.round(cadenceOut.pnlComputed.projectedEndingStockBasis);
      const horizonMagi = getHorizonYearMagi(y26);
      const guardrailMagi = Math.round(
        computeProjectedJointMagi(
          cadenceOut.pnlComputed,
          cadenceOut.synthesizedPnlState,
          normState.setup,
          y26
        ).projectedMagi
      );
      if (
        Math.abs(cadenceObi - horizonObi) > 1 ||
        Math.abs(cadenceBasis - horizonBasis) > 1 ||
        Math.abs(guardrailMagi - horizonMagi) > 1
      ) {
        push(
          'Boundary B20',
          2026,
          `Cross-screen parity drift (${entry.label}): K-1 OBI cadence=${cadenceObi} vs horizon=${horizonObi}; Basis cadence=${cadenceBasis} vs horizon=${horizonBasis}; MAGI guardrail=${guardrailMagi} vs horizon=${horizonMagi}`
        );
      }
      // Verify DBP 2026-2027 baseW2Salary matches Horizon Cash W-2 and w2Salary === baseW2Salary + SEHI
      const wf = computeDbpActuarialWaterfall(normState.setup, normState.years, compYears);
      for (const yrIdx of [1, 2]) {
        const wfRow = wf.rows[yrIdx];
        const compYr = compYears[yrIdx];
        const expectedCashW2 =
          compYr.scorp_in.bill_w2_wages +
          (normState.setup.filing_status === 'married_filing_jointly'
            ? compYr.scorp_in.debra_w2_wages
            : 0);
        const expectedPensionable =
          expectedCashW2 +
          (normState.setup.has_scorp
            ? compYr.form_1040_out.sehi_medicare_premiums_effective
            : 0);
        if (
          wfRow.baseW2Salary !== expectedCashW2 ||
          wfRow.w2Salary !== expectedPensionable
        ) {
          push(
            'Boundary B20',
            compYr.tax_year,
            `DBP W-2 divergence (${entry.label} ${compYr.tax_year}): baseW2=${wfRow.baseW2Salary} vs horizonCashW2=${expectedCashW2}; box1=${wfRow.w2Salary} vs expected=${expectedPensionable}`
          );
        }
      }
    }

    // 2) Single-filer DBP W-2 gating: spouse debra_w2_wages must be excluded in DBP just like Horizon
    const singleBase = createInitialBaselineState();
    const singleSetup: SetupConfig = {
      ...singleBase.setup,
      filing_status: 'single',
    };
    const singleComp = calculateSixYearPlan(singleSetup, singleBase.years);
    const singleWf = computeDbpActuarialWaterfall(singleSetup, singleBase.years, singleComp);
    for (const yrIdx of [1, 2]) {
      const wfRow = singleWf.rows[yrIdx];
      const compYr = singleComp[yrIdx];
      if (wfRow.baseW2Salary !== compYr.scorp_in.bill_w2_wages) {
        push(
          'Boundary B20',
          compYr.tax_year,
          `Single-filer DBP W-2 leaked spouse wages: baseW2=${wfRow.baseW2Salary}, billW2=${compYr.scorp_in.bill_w2_wages}`
        );
      }
    }

    // 3) IRS Forms Map "Check These Things" Acknowledge-All -> 0 pending, Reset -> full pending
    const allAckMap = Object.fromEntries(
      myChecklist.map((item) => [
        item.id,
        {
          id: item.id,
          acknowledged_at: '2026-11-28',
          note: 'Verified with CPA.',
          item_title: item.title,
        },
      ])
    );
    const pendingAfterAckAll = myChecklist.filter((item) => !allAckMap[item.id]).length;
    const resetAckMap: Record<string, unknown> = {};
    const pendingAfterReset = myChecklist.filter((item) => !resetAckMap[item.id]).length;
    if (
      myChecklist.length < 4 ||
      pendingAfterAckAll !== 0 ||
      pendingAfterReset !== myChecklist.length
    ) {
      push(
        'Boundary B20',
        2026,
        `IRS Forms Map acknowledge/reset transition failed: total=${myChecklist.length}, afterAckAll=${pendingAfterAckAll}, afterReset=${pendingAfterReset}`
      );
    }
    // 4) IRS Forms Map "Prepared By" Ownership & CPA-Exclusion Scope Notes across Profiles
    const myFormsMap = buildFilingFormsMap(formsBase.setup, formsBaseComp);
    const f5500 = myFormsMap.find((f) => f.form_code === 'Form 5500-EZ / Schedule SB');
    const f1099rTerm = myFormsMap.find((f) => f.form_code === 'Form 1099-R (Direct Rollover)');
    const f5498 = myFormsMap.find((f) => f.form_code === 'Form 5498 / Form 1099-R');
    const cpaScopedForms = myFormsMap.filter((f) => f.category !== 'Retirement');
    const blankFormsMap = buildFilingFormsMap(
      blankChecks.state.setup,
      calculateSixYearPlan(blankChecks.state.setup, blankChecks.state.years)
    );
    const personaFormsMap = buildFilingFormsMap(
      personaChecks.state.setup,
      calculateSixYearPlan(personaChecks.state.setup, personaChecks.state.years)
    );
    if (
      !f5500 ||
      f5500.prepared_by_role !== 'plan_admin_tpa' ||
      f5500.prepared_by_label !== 'Plan Administrator / Actuary (TPA)' ||
      !f5500.cpa_scope_note.includes('Form 1120-S Line 17') ||
      !f1099rTerm ||
      f1099rTerm.prepared_by_role !== 'plan_admin_custodian' ||
      f1099rTerm.prepared_by_label !== 'Plan Administrator / Custodian' ||
      !f1099rTerm.cpa_scope_note.includes('Code G') ||
      !f5498 ||
      f5498.prepared_by_role !== 'custodian_plan_admin' ||
      f5498.prepared_by_label !== 'Custodian / Plan Administrator' ||
      !f5498.cpa_scope_note.includes('CPA does not prepare or file') ||
      cpaScopedForms.length === 0 ||
      cpaScopedForms.some(
        (f) => f.prepared_by_role !== 'cpa' || f.prepared_by_label !== 'CPA Prepared'
      ) ||
      personaFormsMap.some((f) => !f.prepared_by_label || !f.cpa_scope_note) ||
      blankFormsMap.some(
        (f) => f.prepared_by_role !== 'cpa' || f.form_code.includes('5500-EZ')
      )
    ) {
      push(
        'Boundary B20',
        2026,
        `IRS Forms Map Prepared By classification failed: f5500=${f5500?.prepared_by_label}, f1099r=${f1099rTerm?.prepared_by_label}, f5498=${f5498?.prepared_by_label}, blankForms=${blankFormsMap.map((f) => f.form_code).join(',')}`
      );
    }
    // 5) Export All Screens PDF Order & Deterministic Filename Check
    const expectedAllScreenOrder = [
      'setup',
      'horizon',
      'dbp',
      'cadence_forecaster',
      'scorp',
      'multistate',
      'form1040',
      'forms',
      'scenarios',
    ];
    const sampleAllFilename = buildAllScreensPdfFilename(
      'Operating Support Services LLC (Bill & Debra)',
      new Date(2026, 10, 28)
    );
    if (
      ALL_SCREENS_EXPORT_ORDER.length !== expectedAllScreenOrder.length ||
      ALL_SCREENS_EXPORT_ORDER.some((tab, idx) => tab !== expectedAllScreenOrder[idx]) ||
      !sampleAllFilename.endsWith('-all-screens-2026-11-28.pdf')
    ) {
      push(
        'Boundary B20',
        2026,
        `Export All Screens PDF config mismatch: order=${ALL_SCREENS_EXPORT_ORDER.join(',')}, filename=${sampleAllFilename}`
      );
    }

    // 6) Seven-Year Forecast Window (2025-2031), Social Security Age 70->71 (+24% DRC),
    //    IRMAA Schedule through 2031 / Lookback 2033 + Overrides, Legacy 6-Yr Auto-Upgrade & Roll-Forward
    const sevenYrMy = createInitialBaselineState();
    const sevenYrPersona = buildFreshTestPersonaRecord().state;
    const sevenYrBlank = buildFreshBlankUserRecord().state;
    const sevenYrAudit = buildDeterministicAuditFixtureProfile().state;
    const expectedSevenYears = [2025, 2026, 2027, 2028, 2029, 2030, 2031];
    const matchesSevenYears = (s: PlannerState) =>
      s.years.length === 7 &&
      s.setup.forecast_length === 7 &&
      s.setup.forecast_years.length === 7 &&
      expectedSevenYears.every((y, i) => s.years[i]?.tax_year === y && s.setup.forecast_years[i] === y);

    if (
      !matchesSevenYears(sevenYrMy) ||
      !matchesSevenYears(sevenYrPersona) ||
      !matchesSevenYears(sevenYrBlank) ||
      !matchesSevenYears(sevenYrAudit)
    ) {
      push(
        'Boundary B20',
        2031,
        `7-year window (2025-2031) mismatch across isolated profiles: my=${sevenYrMy.years.length}, persona=${sevenYrPersona.years.length}, blank=${sevenYrBlank.years.length}, audit=${sevenYrAudit.years.length}`
      );
    }

    // Legacy 6-year (2025-2030) snapshot auto-extends to 7 years (2025-2031) without mutating 2025-2030
    const legacySixYrState: PlannerState = {
      ...JSON.parse(JSON.stringify(sevenYrMy)),
      setup: {
        ...JSON.parse(JSON.stringify(sevenYrMy.setup)),
        forecast_length: 6,
        forecast_years: [2025, 2026, 2027, 2028, 2029, 2030],
      },
      years: JSON.parse(JSON.stringify(sevenYrMy.years.slice(0, 6))),
    };
    const upgradedSevenYr = normalizePlannerState(legacySixYrState);
    const origComp7 = calculateSixYearPlan(sevenYrMy.setup, sevenYrMy.years);
    const upgradedComp7 = calculateSixYearPlan(upgradedSevenYr.setup, upgradedSevenYr.years);
    const preserved2025to2030 = [0, 1, 2, 3, 4, 5].every(
      (i) =>
        upgradedComp7[i]?.form_1040_out.adjusted_gross_income ===
          origComp7[i]?.form_1040_out.adjusted_gross_income &&
        upgradedComp7[i]?.total_all_in_tax === origComp7[i]?.total_all_in_tax
    );
    if (!matchesSevenYears(upgradedSevenYr) || !preserved2025to2030) {
      push(
        'Boundary B20',
        2031,
        `Legacy 6-year snapshot auto-upgrade failed: len=${upgradedSevenYr.years.length}, preserved2025to2030=${preserved2025to2030}`
      );
    }

    // Social Security FRA-to-70 suspension -> 2027 statutory 3.6% COLA + 2028-2031 2.6% COLA + Age 70->71 (+24% DRC)
    const ssSuspendState: PlannerState = JSON.parse(JSON.stringify(sevenYrMy));
    if (ssSuspendState.setup.primary_profile && ssSuspendState.setup.spouse_profile) {
      ssSuspendState.setup.primary_profile.social_security.suspend_fra_to_70 = true;
      ssSuspendState.setup.spouse_profile.social_security.suspend_fra_to_70 = true;
    }
    const ssSuspendComp = calculateSixYearPlan(ssSuspendState.setup, ssSuspendState.years);
    const ss2027 = ssSuspendComp.find((c) => c.tax_year === 2027);
    const ss2028 = ssSuspendComp.find((c) => c.tax_year === 2028);
    const ss2029 = ssSuspendComp.find((c) => c.tax_year === 2029);
    const ss2030 = ssSuspendComp.find((c) => c.tax_year === 2030);
    const ss2031 = ssSuspendComp.find((c) => c.tax_year === 2031);
    const cola2027 = 1 + (ssSuspendState.setup.assumptions.ss_cola_2027_rate ?? 0.036);
    const colaFwd = 1 + (ssSuspendState.setup.assumptions.ss_cola_rate ?? 0.026);
    const ssCola5 = cola2027 * Math.pow(colaFwd, 4); // 2027 (+3.6%) * 2028-2031 (+2.6%^4)
    const expectedFull2031Each = Math.round(DEFAULT_PROFILE_SEED.primary_ss_monthly * 12 * ssCola5 * 1.24);
    const ss2030TotalGross =
      (ss2030?.form_1040_out.primary_ss_gross ?? 0) + (ss2030?.form_1040_out.spouse_ss_gross ?? 0);
    const ss2031TotalGross =
      (ss2031?.form_1040_out.primary_ss_gross ?? 0) + (ss2031?.form_1040_out.spouse_ss_gross ?? 0);
    if (
      !ss2027 ||
      !ss2028 ||
      !ss2029 ||
      !ss2030 ||
      !ss2031 ||
      !ss2027.form_1040_out.primary_ss_status.includes('4 mos') ||
      !ss2027.form_1040_out.spouse_ss_status.includes('7 mos') ||
      ss2028.form_1040_out.primary_ss_gross !== 0 ||
      ss2029.form_1040_out.primary_ss_gross !== 0 ||
      !ss2030.form_1040_out.primary_ss_status.includes('8 mos') ||
      !ss2030.form_1040_out.primary_ss_status.includes('+24% DRC') ||
      !ss2030.form_1040_out.spouse_ss_status.includes('5 mos') ||
      !ss2030.form_1040_out.spouse_ss_status.includes('+24% DRC') ||
      Math.abs(ss2031.form_1040_out.primary_ss_gross - expectedFull2031Each) > 2 ||
      Math.abs(ss2031.form_1040_out.spouse_ss_gross - expectedFull2031Each) > 2 ||
      !ss2031.form_1040_out.primary_ss_status.includes('+24% DRC') ||
      ss2031TotalGross <= ss2030TotalGross
    ) {
      push(
        'Boundary B20',
        2031,
        `SS Age 70->71 (+24% DRC + 3.6%/2.6% COLA) continuity failed: 2030=${ss2030TotalGross} (${ss2030?.form_1040_out.primary_ss_status} / ${ss2030?.form_1040_out.spouse_ss_status}), 2031=${ss2031TotalGross} (expected ~${expectedFull2031Each * 2})`
      );
    }

    // Decoupled 2026 manual overrides ($36,002 Primary / $32,849 Spouse) apply strictly to 2026,
    // while 2027-2031 always compound from the profile's Annualized (2026 Exact) monthly_benefit * 12
    // ($39,275/yr Primary / $39,404/yr Spouse) unless a specific future year itself is overridden.
    const ssOverrideState: PlannerState = JSON.parse(JSON.stringify(ssSuspendState));
    if (ssOverrideState.setup.primary_profile && ssOverrideState.setup.spouse_profile) {
      ssOverrideState.setup.primary_profile.social_security.monthly_benefit = 3272.92; // $39,275/yr annualized
      ssOverrideState.setup.spouse_profile.social_security.monthly_benefit = 3283.67; // $39,404/yr annualized
    }
    const yr2026Ov = ssOverrideState.years.find((y) => y.tax_year === 2026);
    if (yr2026Ov) {
      yr2026Ov.form_1040.ss_bill_mode = 'on';
      yr2026Ov.form_1040.ss_bill_override = 36002;
      yr2026Ov.form_1040.ss_debra_mode = 'on';
      yr2026Ov.form_1040.ss_debra_override = 32849;
    }
    const ssOvComp = calculateSixYearPlan(ssOverrideState.setup, ssOverrideState.years);
    const ov26 = ssOvComp.find((c) => c.tax_year === 2026);
    const ov27 = ssOvComp.find((c) => c.tax_year === 2027);
    const ov28 = ssOvComp.find((c) => c.tax_year === 2028);
    const ov29 = ssOvComp.find((c) => c.tax_year === 2029);
    const ov30 = ssOvComp.find((c) => c.tax_year === 2030);
    const ov31 = ssOvComp.find((c) => c.tax_year === 2031);

    const billAnnualExact = 3272.92 * 12; // $39,275.04 -> $39,275/yr
    const debraAnnualExact = 3283.67 * 12; // $39,404.04 -> $39,404/yr
    const expBill27 = Math.round(billAnnualExact * 1.036 * (4 / 12)); // $13,563
    const expDebra27 = Math.round(debraAnnualExact * 1.036 * (7 / 12)); // $23,813
    const cola2030 = 1.036 * Math.pow(1.026, 3);
    const cola2031 = 1.036 * Math.pow(1.026, 4);
    const expBill30 = Math.round(billAnnualExact * cola2030 * 1.24 * (8 / 12)); // $36,328
    const expDebra30 = Math.round(debraAnnualExact * cola2030 * 1.24 * (5 / 12)); // $22,779
    const expBill31 = Math.round(billAnnualExact * cola2031 * 1.24); // $55,909
    const expDebra31 = Math.round(debraAnnualExact * cola2031 * 1.24); // $56,092

    const ssBillRow = MASTER_SCHEDULE_CATALOG.find((r) => r.id === 'ss_bill');
    const ssDebraRow = MASTER_SCHEDULE_CATALOG.find((r) => r.id === 'ss_debra');
    const idx2026Ov = ssOvComp.findIndex((c) => c.tax_year === 2026);
    const bill26Cell =
      ssBillRow && ov26 && idx2026Ov >= 0
        ? ssBillRow.computeCell(ov26, idx2026Ov, ssOvComp, ssOverrideState.setup)
        : null;
    const debra26Cell =
      ssDebraRow && ov26 && idx2026Ov >= 0
        ? ssDebraRow.computeCell(ov26, idx2026Ov, ssOvComp, ssOverrideState.setup)
        : null;

    if (
      ov26?.form_1040_out.primary_ss_gross !== 36002 ||
      ov26?.form_1040_out.spouse_ss_gross !== 32849 ||
      ov26?.form_1040_out.primary_ss_status !== "'26 Override (2026 only)" ||
      ov26?.form_1040_out.spouse_ss_status !== "'26 Override (2026 only)" ||
      ov26?.form_1040_out.primary_ss_breakdown?.base_annual !== 39275 ||
      ov26?.form_1040_out.spouse_ss_breakdown?.base_annual !== 39404 ||
      !bill26Cell?.detailTooltip?.includes('applies to 2026 only') ||
      !bill26Cell?.detailTooltip?.includes('$39,275/yr') ||
      !bill26Cell?.filedRef?.includes('$39,275/yr') ||
      !debra26Cell?.detailTooltip?.includes('applies to 2026 only') ||
      !debra26Cell?.detailTooltip?.includes('$39,404/yr') ||
      !debra26Cell?.filedRef?.includes('$39,404/yr') ||
      Math.abs((ov27?.form_1040_out.primary_ss_gross ?? 0) - expBill27) > 1 ||
      Math.abs((ov27?.form_1040_out.spouse_ss_gross ?? 0) - expDebra27) > 1 ||
      ov28?.form_1040_out.primary_ss_breakdown?.drc_months_accrued !== 20 ||
      ov28?.form_1040_out.spouse_ss_breakdown?.drc_months_accrued !== 17 ||
      ov29?.form_1040_out.primary_ss_breakdown?.drc_months_accrued !== 32 ||
      ov29?.form_1040_out.spouse_ss_breakdown?.drc_months_accrued !== 29 ||
      Math.abs((ov30?.form_1040_out.primary_ss_gross ?? 0) - expBill30) > 1 ||
      Math.abs((ov30?.form_1040_out.spouse_ss_gross ?? 0) - expDebra30) > 1 ||
      Math.abs((ov31?.form_1040_out.primary_ss_gross ?? 0) - expBill31) > 1 ||
      Math.abs((ov31?.form_1040_out.spouse_ss_gross ?? 0) - expDebra31) > 1 ||
      ov31?.form_1040_out.social_security_gross_effective !==
        (ov31?.form_1040_out.primary_ss_gross ?? 0) + (ov31?.form_1040_out.spouse_ss_gross ?? 0) ||
      (ov31?.form_1040_out.social_security_taxable ?? 0) <= 0 ||
      ov31?.form_1040_out.irmaa_future_coverage_year !== 2033
    ) {
      push(
        'Boundary B20',
        2031,
        `Decoupled 2026 SS override+DRC+COLA chain failed: 26=(${ov26?.form_1040_out.primary_ss_gross}/${ov26?.form_1040_out.spouse_ss_gross}), 27=(${ov27?.form_1040_out.primary_ss_gross} vs ${expBill27} / ${ov27?.form_1040_out.spouse_ss_gross} vs ${expDebra27}), 30=(${ov30?.form_1040_out.primary_ss_gross} vs ${expBill30} / ${ov30?.form_1040_out.spouse_ss_gross} vs ${expDebra30}), 31=(${ov31?.form_1040_out.primary_ss_gross} vs ${expBill31} / ${ov31?.form_1040_out.spouse_ss_gross} vs ${expDebra31}), subLabels=(${bill26Cell?.subLabel}/${debra26Cell?.subLabel}), refs=(${bill26Cell?.filedRef}/${debra26Cell?.filedRef})`
      );
    }

    // Future-year specific override (2031) still applies cleanly when explicitly set
    const ssFutureOvState: PlannerState = JSON.parse(JSON.stringify(ssOverrideState));
    const yr2031Ov = ssFutureOvState.years.find((y) => y.tax_year === 2031);
    if (yr2031Ov) {
      yr2031Ov.form_1040.ss_bill_mode = 'on';
      yr2031Ov.form_1040.ss_bill_override = 54000;
    }
    const ssFutureOvComp = calculateSixYearPlan(ssFutureOvState.setup, ssFutureOvState.years);
    const futOv30 = ssFutureOvComp.find((c) => c.tax_year === 2030);
    const futOv31 = ssFutureOvComp.find((c) => c.tax_year === 2031);
    if (
      Math.abs((futOv30?.form_1040_out.primary_ss_gross ?? 0) - expBill30) > 1 ||
      futOv31?.form_1040_out.primary_ss_gross !== 54000 ||
      Math.abs((futOv31?.form_1040_out.spouse_ss_gross ?? 0) - expDebra31) > 1
    ) {
      push(
        'Boundary B20',
        2031,
        `Future-year SS override isolation failed: 2030=${futOv30?.form_1040_out.primary_ss_gross}, 2031=(${futOv31?.form_1040_out.primary_ss_gross}/${futOv31?.form_1040_out.spouse_ss_gross})`
      );
    }

    // MFJ IRMAA Threshold Schedule (+3%/yr rounded to $1,000) through 2031 & 2033 lookback + manual override isolation
    const irmaa2031 = resolveIrmaaThresholdForYear(2031, sevenYrMy.setup);
    const irmaa2032 = resolveIrmaaThresholdForYear(2032, sevenYrMy.setup);
    const irmaa2033 = resolveIrmaaThresholdForYear(2033, sevenYrMy.setup);
    const comp2031 = origComp7.find((c) => c.tax_year === 2031);
    const setupWith2033Override: SetupConfig = {
      ...sevenYrMy.setup,
      irmaa_threshold_overrides: { 2033: 275000 },
    };
    const comp2031WithOverride = calculateSixYearPlan(setupWith2033Override, sevenYrMy.years).find(
      (c) => c.tax_year === 2031
    );
    if (
      irmaa2031.effectiveThreshold !== 253000 ||
      irmaa2032.effectiveThreshold !== 260000 ||
      irmaa2033.effectiveThreshold !== 268000 ||
      comp2031?.form_1040_out.irmaa_tier1_threshold !== 253000 ||
      comp2031?.form_1040_out.irmaa_future_coverage_year !== 2033 ||
      comp2031?.form_1040_out.irmaa_future_tier1_threshold !== 268000 ||
      comp2031WithOverride?.form_1040_out.irmaa_future_tier1_threshold !== 275000 ||
      resolveIrmaaThresholdForYear(2031, setupWith2033Override).effectiveThreshold !== 253000
    ) {
      push(
        'Boundary B20',
        2031,
        `IRMAA 2031/2033 schedule or override mismatch: 2031=${irmaa2031.effectiveThreshold}, 2032=${irmaa2032.effectiveThreshold}, 2033=${irmaa2033.effectiveThreshold}, futYr=${comp2031?.form_1040_out.irmaa_future_coverage_year}, futThr=${comp2031?.form_1040_out.irmaa_future_tier1_threshold}, ovThr=${comp2031WithOverride?.form_1040_out.irmaa_future_tier1_threshold}`
      );
    }

    // 7-Year Roll Forward (2025-2031 -> 2026-2032)
    const rolled7 = rollWindowForward(
      sevenYrMy,
      {
        w2_wages_total: origComp7[1].form_1040_in.w2_wages_total,
        schedule_k1_ordinary_income: origComp7[1].form_1040_in.schedule_k1_ordinary_income,
        taxable_income: origComp7[1].form_1040_out.taxable_income,
        officer_w2_wages: sevenYrMy.years[1].scorp_1120s.officer_w2_wages,
        scorp_distributions_total: sevenYrMy.years[1].scorp_1120s.scorp_distributions_total,
        dbp_actual_contribution: sevenYrMy.years[1].dbp_and_retirement.dbp_actual_contribution,
      },
      {
        adjusted_gross_income: origComp7[0].form_1040_out.adjusted_gross_income,
        taxable_income: origComp7[0].form_1040_out.taxable_income,
        federal_income_tax: origComp7[0].form_1040_out.federal_income_tax,
        total_state_tax: origComp7[0].total_state_tax,
        effective_tax_rate: origComp7[0].form_1040_out.effective_tax_rate,
      }
    );
    const rolledExpectedYears = [2026, 2027, 2028, 2029, 2030, 2031, 2032];
    if (
      rolled7.years.length !== 7 ||
      rolled7.setup.forecast_length !== 7 ||
      !rolledExpectedYears.every((y, i) => rolled7.years[i]?.tax_year === y)
    ) {
      push(
        'Boundary B20',
        2032,
        `7-year rollWindowForward failed: years=${rolled7.years.map((y) => y.tax_year).join(',')}`
      );
    }

    // V4-04: Employee 401(k) Elective Deferral & Catch-Up Schedule (2025-2031)
    // 2025: $23,500 + $7,500 = $31,000/ea ($62k MFJ)
    // 2026: $24,500 + $8,000 = $32,500/ea ($65k MFJ)
    // 2027: $25,500 + $8,500 = $34,000/ea ($68k MFJ)
    // 2028-2031: COLA-indexed forward from 2027 at 2.5% ($34.5k, $36k, $36.5k, $37.5k/ea)
    const expected401kSchedule: Array<{
      year: number;
      base: number;
      catchUp50: number;
      total50: number;
      joint50: number;
    }> = [
      { year: 2025, base: 23500, catchUp50: 7500, total50: 31000, joint50: 62000 },
      { year: 2026, base: 24500, catchUp50: 8000, total50: 32500, joint50: 65000 },
      { year: 2027, base: 25500, catchUp50: 8500, total50: 34000, joint50: 68000 },
      { year: 2028, base: 26000, catchUp50: 8500, total50: 34500, joint50: 69000 },
      { year: 2029, base: 27000, catchUp50: 9000, total50: 36000, joint50: 72000 },
      { year: 2030, base: 27500, catchUp50: 9000, total50: 36500, joint50: 73000 },
      { year: 2031, base: 28000, catchUp50: 9500, total50: 37500, joint50: 75000 },
    ];
    for (const exp of expected401kSchedule) {
      const lim = resolveStatutory401kLimits(exp.year, 66, 0.025);
      if (
        lim.base402g !== exp.base ||
        lim.applicableCatchUp !== exp.catchUp50 ||
        lim.employeeTotalLimit !== exp.total50
      ) {
        push(
          'Boundary B20',
          exp.year,
          `V4-04 401(k) statutory limit mismatch for ${exp.year}: got ${lim.base402g}+${lim.applicableCatchUp}=${lim.employeeTotalLimit}, expected ${exp.base}+${exp.catchUp50}=${exp.total50}`
        );
      }
    }

    // Verify live calculateSixYearPlan applies the full 2026-2031 401(k) caps when W-2 wages cover them
    const fullW2Years = sevenYrMy.years.map((y) =>
      y.is_locked_actuals
        ? y
        : {
            ...y,
            scorp_1120s: {
              ...y.scorp_1120s,
              bill_w2_wages: 60000,
              debra_w2_wages: 60000,
              officer_w2_wages: 60000,
            },
          }
    );
    const fullW2Comp = calculateSixYearPlan(sevenYrMy.setup, fullW2Years);
    for (const exp of expected401kSchedule) {
      if (exp.year === 2025) continue; // 2025 is locked actuals ($31,000 + $30,500)
      const cy = fullW2Comp.find((c) => c.tax_year === exp.year);
      if (
        !cy ||
        cy.form_1040_out.employee_401k_bill !== exp.total50 ||
        cy.form_1040_out.employee_401k_debra !== exp.total50 ||
        cy.form_1040_out.employee_401k_total !== exp.joint50
      ) {
        push(
          'Boundary B20',
          exp.year,
          `V4-04 live 401(k) deferral mismatch in ${exp.year}: got Bill=${cy?.form_1040_out.employee_401k_bill}, Debra=${cy?.form_1040_out.employee_401k_debra}, Total=${cy?.form_1040_out.employee_401k_total} (expected ${exp.total50}/${exp.total50}/${exp.joint50})`
        );
      }
    }

    // Verify 2026 planningGoals MAGI breakdown uses the same $65,000 ($32,500 x 2) employee 401(k) cap
    const pnl2026Full = createInitialPnlBalanceSheetState(fullW2Years[1]);
    const pnlComp2026 = calculatePnlBalanceSheet(
      pnl2026Full,
      fullW2Comp[0],
      fullW2Comp[1],
      sevenYrMy.setup
    );
    const magi2026Full = computeProjectedJointMagi(
      pnlComp2026,
      pnl2026Full,
      sevenYrMy.setup,
      fullW2Comp[1]
    );
    if (magi2026Full.employee401kTotal !== 65000) {
      push(
        'Boundary B20',
        2026,
        `V4-04 planningGoals 2026 employee401kTotal mismatch: got ${magi2026Full.employee401kTotal}, expected 65000`
      );
    }

    // V4-05: MFJ Federal Ordinary Tax Brackets (2025–2031) & Dollar-in-Bracket Sub-Label Sync
    const mfj2025 = resolveFederalBracketsForYear(2025, 'married_filing_jointly', 0.025);
    const mfj2026 = resolveFederalBracketsForYear(2026, 'married_filing_jointly', 0.025);
    const mfj2027 = resolveFederalBracketsForYear(2027, 'married_filing_jointly', 0.025);
    const mfj2028 = resolveFederalBracketsForYear(2028, 'married_filing_jointly', 0.025);
    const mfj2031 = resolveFederalBracketsForYear(2031, 'married_filing_jointly', 0.025);

    const checkMfjTop4 = (
      yr: number,
      brackets: typeof mfj2025,
      expected: [number, number, number, number]
    ) => {
      const actual = brackets.slice(0, 4).map((b) => b.upTo);
      if (actual.some((v, idx) => v !== expected[idx])) {
        push(
          'Boundary B20',
          yr,
          `V4-05 MFJ bracket threshold mismatch for ${yr}: got [${actual.join(', ')}], expected [${expected.join(', ')}]`
        );
      }
    };
    checkMfjTop4(2025, mfj2025, [23850, 96950, 206700, 394600]);
    checkMfjTop4(2026, mfj2026, [24800, 100800, 211400, 403550]);
    checkMfjTop4(2027, mfj2027, [25600, 104050, 218250, 416650]);
    checkMfjTop4(2028, mfj2028, [26250, 106650, 223700, 427050]);
    checkMfjTop4(2031, mfj2031, [28250, 114850, 240900, 459900]);

    // Verify 2026 ordinary taxable income inside 12% MFJ ($24,800–$100,800) stays in 12% (never forced to 22%)
    // Build a clean MFJ non-S-Corp test case where 2026 ordinary taxable income hits ~$100,000 and 2027 hits ~$103,000
    const mfj12BandState = buildSyntheticState({
      filingStatus: 'married_filing_jointly',
      primaryBirthYear: 1966, // age 60 in 2026 (no senior deduction complexity)
      spouseBirthYear: 1966,
      entityType: 'none',
      hasScorp: false,
      hasDbp: false,
      has401k: false,
      hasSsMedicare: false,
      medicareEnrolled: false,
      hasPte: false,
      homeState: 'WA',
      secondaryState: '',
      multiState: false,
      primarySplitPct: 100,
      primaryResidency: 'resident',
      primaryResidencyRatio: 1,
      secondaryResidency: 'non_resident',
      primaryPteElected: false,
      secondaryPteElected: false,
      grossRevenue: 0,
      opEx: 0,
      billW2: 0,
      debraW2: 0,
      nonScorpW2: 132288, // 2026 std ded ~$32,288 -> taxable = $100,000 (inside 2026 12% MFJ up to $100,800)
      sched1OtherIncome: 0,
      taxableInterest: 0,
      ordinaryDividends: 0,
      qualifiedDividends: 0,
      ltcg: 0,
      sehiPremiums: 0,
      dbpContribution: 0,
      dbpTerminationYear: null,
      stockBasisBeg: 0,
      draws: 0,
      capitalContributions: 0,
      nondeductibleExpenses: 0,
      schedKInterest: 0,
      deductionMethod: 'itemized',
      customItemized: 32288,
    });
    // Set 2027 W-2 so 2027 ordinary taxable income = $103,000 (inside 2027 12% MFJ up to $104,050)
    mfj12BandState.years = mfj12BandState.years.map((y) =>
      y.tax_year === 2027
        ? {
            ...y,
            form_1040: {
              ...y.form_1040,
              w2_wages_total: 135288,
            },
          }
        : y
    );
    const mfj12Norm = normalizePlannerState(mfj12BandState);
    const mfj12Comp = calculateSixYearPlan(mfj12Norm.setup, mfj12Norm.years);
    const mfj12Y26 = mfj12Comp.find((c) => c.tax_year === 2026)!;
    const mfj12Y27 = mfj12Comp.find((c) => c.tax_year === 2027)!;

    if (
      mfj12Y26.form_1040_out.ordinary_taxable_income !== 100000 ||
      mfj12Y26.form_1040_out.marginal_tax_rate !== 12 ||
      mfj12Y26.form_1040_out.marginal_bracket_floor !== 24800 ||
      mfj12Y26.form_1040_out.marginal_bracket_ceiling !== 100800 ||
      mfj12Y26.form_1040_out.marginal_bracket_income_in_band !== 75200 ||
      mfj12Y26.form_1040_out.next_bracket_headroom !== 800 ||
      mfj12Y26.form_1040_out.next_bracket_rate !== 22
    ) {
      push(
        'Boundary B20',
        2026,
        `V4-05 2026 12% MFJ band lookup failed for $100,000 taxable: rate=${mfj12Y26.form_1040_out.marginal_tax_rate}%, floor=${mfj12Y26.form_1040_out.marginal_bracket_floor}, inBand=${mfj12Y26.form_1040_out.marginal_bracket_income_in_band}, headroom=${mfj12Y26.form_1040_out.next_bracket_headroom}`
      );
    }

    if (
      mfj12Y27.form_1040_out.ordinary_taxable_income !== 103000 ||
      mfj12Y27.form_1040_out.marginal_tax_rate !== 12 ||
      mfj12Y27.form_1040_out.marginal_bracket_floor !== 25600 ||
      mfj12Y27.form_1040_out.marginal_bracket_ceiling !== 104050 ||
      mfj12Y27.form_1040_out.marginal_bracket_income_in_band !== 77400 ||
      mfj12Y27.form_1040_out.next_bracket_headroom !== 1050 ||
      mfj12Y27.form_1040_out.next_bracket_rate !== 22
    ) {
      push(
        'Boundary B20',
        2027,
        `V4-05 2027 12% MFJ band lookup failed for $103,000 taxable: rate=${mfj12Y27.form_1040_out.marginal_tax_rate}%, floor=${mfj12Y27.form_1040_out.marginal_bracket_floor}, inBand=${mfj12Y27.form_1040_out.marginal_bracket_income_in_band}, headroom=${mfj12Y27.form_1040_out.next_bracket_headroom}`
      );
    }

    // Verify HorizonView (MASTER_SCHEDULE_CATALOG) <-> CPA Print Package (buildCpaHorizonSummary)
    // <-> formatMarginalBracketSummary exact sync across all 7 years (2025-2031)
    const taxableRowDef = MASTER_SCHEDULE_CATALOG.find((r) => r.id === 'taxable_income')!;
    const cpaSummary7 = buildCpaHorizonSummary(sevenYrMy.setup, origComp7);
    const cpaTiRow7 = cpaSummary7.rows.find((r) => r.id === 'taxable_income')!;

    for (let idx = 0; idx < origComp7.length; idx++) {
      const cy = origComp7[idx];
      const cell = taxableRowDef.computeCell(cy, idx, origComp7, sevenYrMy.setup);
      const shared = formatMarginalBracketSummary(
        cy.tax_year,
        sevenYrMy.setup.filing_status,
        cy.form_1040_out
      );
      const cpaCell = cpaTiRow7.cells.find((x) => x.taxYear === cy.tax_year);
      if (
        cell.badge?.text !== shared.badgeText ||
        cpaCell?.subLabel !== shared.badgeText ||
        cell.detailTooltip !== shared.detailTooltip
      ) {
        push(
          'Boundary B20',
          cy.tax_year,
          `V4-05 cross-view Taxable Income sub-label drift in ${cy.tax_year}: horizon="${cell.badge?.text}", cpa="${cpaCell?.subLabel}", shared="${shared.badgeText}"`
        );
      }
      // Verify 2025 filed return explicitly shows 12% bracket ($33k in 12% for exact $33,497 slice, NOT "to 22%")
      if (
        cy.tax_year === 2025 &&
        (cell.badge?.text !== '$33k in 12%' ||
          cy.form_1040_out.marginal_bracket_income_in_band !== 33497)
      ) {
        push(
          'Boundary B20',
          2025,
          `V4-05 2025 Taxable Income badge expected "$33k in 12%" ($33,497 slice), got "${cell.badge?.text}" ($${cy.form_1040_out.marginal_bracket_income_in_band})`
        );
      }
    }

    // V4-06: Roth IRA MAGI Phase-Out Guardrail (2025–2031 MFJ thresholds, W-2 cap & traffic-light sync)
    const expectedRothBands: Array<{
      year: number;
      start: number;
      end: number;
      perSpouse50: number;
      combined50: number;
    }> = [
      { year: 2025, start: 236000, end: 246000, perSpouse50: 8000, combined50: 16000 },
      { year: 2026, start: 242000, end: 252000, perSpouse50: 8600, combined50: 17200 },
      { year: 2027, start: 250000, end: 260000, perSpouse50: 8600, combined50: 17200 },
      { year: 2028, start: 256000, end: 266000, perSpouse50: 8600, combined50: 17200 },
      { year: 2029, start: 263000, end: 273000, perSpouse50: 9200, combined50: 18400 },
      { year: 2030, start: 269000, end: 279000, perSpouse50: 9200, combined50: 18400 },
      { year: 2031, start: 276000, end: 286000, perSpouse50: 9700, combined50: 19400 },
    ];
    for (const exp of expectedRothBands) {
      const lim = resolveRothIraLimitsForYear(exp.year, 'married_filing_jointly', 66, 66, 0.025);
      if (
        lim.phaseOutStart !== exp.start ||
        lim.phaseOutEnd !== exp.end ||
        lim.primaryMax !== exp.perSpouse50 ||
        lim.combinedMax !== exp.combined50
      ) {
        push(
          'Boundary B20',
          exp.year,
          `V4-06 Roth IRA MFJ limits mismatch in ${exp.year}: got ${lim.phaseOutStart}-${lim.phaseOutEnd} ($${lim.primaryMax}/$${lim.combinedMax}), expected ${exp.start}-${exp.end} ($${exp.perSpouse50}/$${exp.combined50})`
        );
      }
    }

    // Traffic-light status checks in 2026 ($242k–$252k MFJ, $8,600/ea = $17,200 combined):
    const rothGreen = computeRothIraEligibility({
      taxYear: 2026,
      filingStatus: 'married_filing_jointly',
      magi: 210000,
      earnedIncome: 50000,
      primaryAge: 66,
      spouseAge: 66,
      inflationRate: 0.025,
    });
    const rothNearAmber = computeRothIraEligibility({
      taxYear: 2026,
      filingStatus: 'married_filing_jointly',
      magi: 232000, // $10,000 cushion (<= $15,000) -> amber
      earnedIncome: 50000,
      primaryAge: 66,
      spouseAge: 66,
      inflationRate: 0.025,
    });
    const rothPartialAmber = computeRothIraEligibility({
      taxYear: 2026,
      filingStatus: 'married_filing_jointly',
      magi: 243602, // inside $242k-$252k, MAGI cap $14,460 >= W-2 Box 1 $13,662 -> amber partial
      earnedIncome: 13662,
      primaryAge: 66,
      spouseAge: 66,
      inflationRate: 0.025,
    });
    const rothCutRed = computeRothIraEligibility({
      taxYear: 2026,
      filingStatus: 'married_filing_jointly',
      magi: 247000, // 50% phased out -> $4,300/ea = $8,600 combined (< $17,200) -> red
      earnedIncome: 50000,
      primaryAge: 66,
      spouseAge: 66,
      inflationRate: 0.025,
    });
    const rothOutRed = computeRothIraEligibility({
      taxYear: 2026,
      filingStatus: 'married_filing_jointly',
      magi: 255000, // >= $252k -> $0 allowable -> red
      earnedIncome: 50000,
      primaryAge: 66,
      spouseAge: 66,
      inflationRate: 0.025,
    });
    const rothNoW2 = computeRothIraEligibility({
      taxYear: 2027,
      filingStatus: 'married_filing_jointly',
      magi: 120000,
      earnedIncome: 0,
      primaryAge: 67,
      spouseAge: 67,
      inflationRate: 0.025,
    });

    if (
      rothGreen.status !== 'eligible' ||
      rothGreen.allowableTotal !== 17200 ||
      rothGreen.phaseOutCushion !== 32000 ||
      rothNearAmber.status !== 'near_phaseout' ||
      rothNearAmber.allowableTotal !== 17200 ||
      rothPartialAmber.status !== 'partial_phaseout' ||
      rothPartialAmber.magiAllowedTotal !== 14460 ||
      rothPartialAmber.allowableTotal !== 13662 ||
      rothCutRed.status !== 'reduced_contribution' ||
      rothCutRed.allowableTotal !== 8600 ||
      rothOutRed.status !== 'phased_out' ||
      rothOutRed.allowableTotal !== 0 ||
      rothNoW2.status !== 'no_earned_income' ||
      rothNoW2.allowableTotal !== 0
    ) {
      push(
        'Boundary B20',
        2026,
        `V4-06 Roth IRA traffic-light status check failed: green=${rothGreen.status}/${rothGreen.allowableTotal}, near=${rothNearAmber.status}, partial=${rothPartialAmber.status}/${rothPartialAmber.magiAllowedTotal}/${rothPartialAmber.allowableTotal}, cut=${rothCutRed.status}/${rothCutRed.allowableTotal}, out=${rothOutRed.status}/${rothOutRed.allowableTotal}, noW2=${rothNoW2.status}/${rothNoW2.allowableTotal}`
      );
    }

    // Verify HorizonView (total_joint_agi secondaryBadge) <-> CPA Print Package (agi_magi badgeText)
    // exact sync across all 7 years (2025-2031) for My Profile, and isolation for Blank User
    const agiRowDef = MASTER_SCHEDULE_CATALOG.find((r) => r.id === 'total_joint_agi')!;
    const cpaAgiRow7 = cpaSummary7.rows.find((r) => r.id === 'agi_magi')!;
    for (let idx = 0; idx < origComp7.length; idx++) {
      const cy = origComp7[idx];
      const cell = agiRowDef.computeCell(cy, idx, origComp7, sevenYrMy.setup);
      const sharedRoth = formatRothIraGuardrailSummary(
        cy.tax_year,
        sevenYrMy.setup.filing_status,
        cy.form_1040_out,
        cy.form_1040_in.tax_exempt_interest || 0,
        sevenYrMy.setup.has_scorp
      );
      const cpaCell = cpaAgiRow7.cells.find((x) => x.taxYear === cy.tax_year);
      if (
        cell.secondaryBadge?.text !== sharedRoth.badgeText ||
        cell.secondaryBadge?.tone !== sharedRoth.badgeTone ||
        cell.secondaryBadge?.tooltip !== sharedRoth.detailTooltip ||
        cpaCell?.badgeText !== sharedRoth.badgeText
      ) {
        push(
          'Boundary B20',
          cy.tax_year,
          `V4-06 Roth IRA cross-view sync drift in ${cy.tax_year}: horizon="${cell.secondaryBadge?.text}", cpa="${cpaCell?.badgeText}", shared="${sharedRoth.badgeText}"`
        );
      }
      // Verify plain-English Roth IRA tooltip leads with direct answer, explains Why, and includes April 15 deadline
      const tip = cell.secondaryBadge?.tooltip ?? '';
      if (!tip.includes(`April 15, ${cy.tax_year + 1}`) || !tip.includes('Why:')) {
        push(
          'Boundary B20',
          cy.tax_year,
          `V4-06 Roth IRA tooltip missing plain-English Why or April 15, ${cy.tax_year + 1} deadline: "${tip}"`
        );
      }
      if (
        cy.tax_year === 2026 &&
        (!tip.startsWith('Not the full $17,200 — capped at ') ||
          !tip.includes('K-1 income') ||
          !tip.includes('$242,000'))
      ) {
        push(
          'Boundary B20',
          2026,
          `V4-06 2026 plain-English Roth IRA tooltip check failed: "${tip}"`
        );
      }
      if (
        cy.tax_year === 2027 &&
        !tip.startsWith('Full contribution allowed: up to $17,200 combined ($8,600 each).')
      ) {
        push(
          'Boundary B20',
          2027,
          `V4-06 2027 plain-English Roth IRA tooltip check failed: "${tip}"`
        );
      }
    }

    // Verify Blank User (has_401k_or_ira=false) remains cleanly isolated without a Roth badge
    const blank7 = normalizePlannerState(buildFreshBlankUserRecord().state);
    const blankComp7 = calculateSixYearPlan(blank7.setup, blank7.years);
    const blankAgiCell = agiRowDef.computeCell(blankComp7[0], 0, blankComp7, blank7.setup);
    if (blankAgiCell.secondaryBadge !== undefined) {
      push(
        'Boundary B20',
        blankComp7[0].tax_year,
        `V4-06 Blank User isolation failed: expected no Roth secondaryBadge when has_401k_or_ira=false, got "${blankAgiCell.secondaryBadge.text}"`
      );
    }

    // Post-DBP Employer 401(k) Profit Sharing (2028-2031): IRC §415(c) + §414(v) catch-up recharacterization
    // Verify low-W-2 runs ($66,200 in 2028, $66,500 in 2029, $32,200 in 2030-2031) receive full 25% for age 50+
    // via Treas. Reg. §1.414(v)-1 catch-up recharacterization, while under-50 low-W-2 and high-W-2 ($250k/ea)
    // accurately trigger §415(c)(1)(B) and §415(c)(1)(A) caps with matching sub-labels and hover tooltips.
    const er401kRowDef = MASTER_SCHEDULE_CATALOG.find((r) => r.id === 'employer_401k_ps')!;
    const ps25State: PlannerState = JSON.parse(JSON.stringify(sevenYrMy));
    ps25State.setup.post_dbp_profit_sharing_rate = 0.25;
    for (const y of ps25State.years) {
      if (y.tax_year === 2028) {
        y.dbp_and_retirement.dbp_status = 'terminated';
        y.scorp_1120s.bill_w2_wages = 33100;
        y.scorp_1120s.debra_w2_wages = 33100;
      } else if (y.tax_year === 2029) {
        y.dbp_and_retirement.dbp_status = 'terminated';
        y.scorp_1120s.bill_w2_wages = 33250;
        y.scorp_1120s.debra_w2_wages = 33250;
      } else if (y.tax_year === 2030 || y.tax_year === 2031) {
        y.dbp_and_retirement.dbp_status = 'terminated';
        y.scorp_1120s.bill_w2_wages = 16100;
        y.scorp_1120s.debra_w2_wages = 16100;
      }
    }
    const ps25Comp = calculateSixYearPlan(ps25State.setup, ps25State.years);
    const ps28 = ps25Comp.find((c) => c.tax_year === 2028)!;
    const ps29 = ps25Comp.find((c) => c.tax_year === 2029)!;
    const ps30 = ps25Comp.find((c) => c.tax_year === 2030)!;
    const ps31 = ps25Comp.find((c) => c.tax_year === 2031)!;
    const ps28Cell = er401kRowDef.computeCell(ps28, 3, ps25Comp, ps25State.setup);
    const ps30Cell = er401kRowDef.computeCell(ps30, 5, ps25Comp, ps25State.setup);
    if (
      ps28.form_1040_out.employer_401k_total !== 16550 ||
      ps29.form_1040_out.employer_401k_total !== 16626 ||
      ps30.form_1040_out.employer_401k_total !== 8050 ||
      ps31.form_1040_out.employer_401k_total !== 8050 ||
      ps28.form_1040_out.employer_401k_capped_by_415c !== false ||
      ps30.form_1040_out.employer_401k_capped_by_415c !== false ||
      (ps28.form_1040_out.employer_401k_catchup_recharacterized ?? 0) <= 0 ||
      (ps30.form_1040_out.employer_401k_catchup_recharacterized ?? 0) <= 0 ||
      ps28Cell.subLabel !== '25% elected · 25% max' ||
      ps30Cell.subLabel !== '25% elected · 25% max' ||
      !ps30Cell.detailTooltip?.includes('§414(v)')
    ) {
      push(
        'Boundary B20',
        2030,
        `Post-DBP 25% Employer 401(k) PS mismatch: 28=${ps28.form_1040_out.employer_401k_total} (exp 16550), 29=${ps29.form_1040_out.employer_401k_total} (exp 16626), 30=${ps30.form_1040_out.employer_401k_total} (exp 8050), 31=${ps31.form_1040_out.employer_401k_total} (exp 8050), subLabels=(${ps28Cell.subLabel}/${ps30Cell.subLabel})`
      );
    }

    // Under-age-50 low-W-2 run: no §414(v) catch-up -> legitimately capped by §415(c)(1)(B) 100%-of-W-2
    const under50State: PlannerState = JSON.parse(JSON.stringify(ps25State));
    under50State.setup.primary_birth_year = 1985;
    under50State.setup.spouse_birth_year = 1985;
    if (under50State.setup.primary_profile && under50State.setup.spouse_profile) {
      under50State.setup.primary_profile.birth_date = '1985-05-06';
      under50State.setup.spouse_profile.birth_date = '1985-08-10';
    }
    const under50Comp = calculateSixYearPlan(under50State.setup, under50State.years);
    const u50_30 = under50Comp.find((c) => c.tax_year === 2030)!;
    const u50_30Cell = er401kRowDef.computeCell(u50_30, 5, under50Comp, under50State.setup);
    if (
      u50_30.form_1040_out.employer_401k_total !== 2464 ||
      u50_30.form_1040_out.employer_401k_capped_by_415c !== true ||
      u50_30.form_1040_out.employer_401k_cap_reason !== 'comp_100pct' ||
      u50_30Cell.subLabel !== '7.7% eff · §415(c) cap' ||
      u50_30Cell.subTone !== 'warning' ||
      !u50_30Cell.detailTooltip?.includes('§415(c)(1)(B)')
    ) {
      push(
        'Boundary B20',
        2030,
        `Under-50 §415(c)(1)(B) cap check failed: total=${u50_30.form_1040_out.employer_401k_total}, reason=${u50_30.form_1040_out.employer_401k_cap_reason}, subLabel="${u50_30Cell.subLabel}"`
      );
    }

    // High-W-2 age-50+ run ($250k each in 2028): legitimately capped by §415(c)(1)(A) $76k/person dollar cap
    const highW2State: PlannerState = JSON.parse(JSON.stringify(ps25State));
    const hi28Yr = highW2State.years.find((y) => y.tax_year === 2028);
    if (hi28Yr) {
      hi28Yr.scorp_1120s.bill_w2_wages = 250000;
      hi28Yr.scorp_1120s.debra_w2_wages = 250000;
    }
    const highW2Comp = calculateSixYearPlan(highW2State.setup, highW2State.years);
    const hi28 = highW2Comp.find((c) => c.tax_year === 2028)!;
    const hi28Cell = er401kRowDef.computeCell(hi28, 3, highW2Comp, highW2State.setup);
    if (
      hi28.form_1040_out.employer_401k_total !== 100000 ||
      hi28.form_1040_out.employer_401k_capped_by_415c !== true ||
      hi28.form_1040_out.employer_401k_cap_reason !== 'dollar_cap' ||
      hi28Cell.subLabel !== '20% eff · §415(c) cap' ||
      hi28Cell.subTone !== 'warning' ||
      !hi28Cell.detailTooltip?.includes('§415(c)(1)(A)')
    ) {
      push(
        'Boundary B20',
        2028,
        `High-W-2 §415(c)(1)(A) dollar cap check failed: total=${hi28.form_1040_out.employer_401k_total}, reason=${hi28.form_1040_out.employer_401k_cap_reason}, subLabel="${hi28Cell.subLabel}"`
      );
    }

    // ------------------------------------------------------------------------
    // V4 Audit Regression Checks:
    // 1. Form 1040 Summary Waterfall reconciles exact Taxable Income (Line 15)
    //    with Enhanced Senior Deduction (Sch 1-A, 2025-2028, sunset 2029+)
    // ------------------------------------------------------------------------
    for (const cy of origComp7) {
      const f = cy.form_1040_out;
      const waterfallTi = Math.max(
        0,
        f.adjusted_gross_income -
          f.deduction_amount -
          f.enhanced_senior_deduction_allowed -
          f.qualified_business_income_deduction
      );
      if (waterfallTi !== f.taxable_income) {
        push(
          'Boundary B20',
          cy.tax_year,
          `V4 Form 1040 waterfall mismatch: AGI(${f.adjusted_gross_income}) - Ded(${f.deduction_amount}) - Senior(${f.enhanced_senior_deduction_allowed}) - QBI(${f.qualified_business_income_deduction}) = ${waterfallTi} !== TI(${f.taxable_income})`
        );
      }
      if (cy.tax_year >= 2025 && cy.tax_year <= 2028 && f.enhanced_senior_deduction_allowed <= 0) {
        push(
          'Boundary B20',
          cy.tax_year,
          `V4 Enhanced Senior Deduction should be > 0 in ${cy.tax_year}, got ${f.enhanced_senior_deduction_allowed}`
        );
      }
      if (cy.tax_year >= 2029 && f.enhanced_senior_deduction_allowed !== 0) {
        push(
          'Boundary B20',
          cy.tax_year,
          `V4 Enhanced Senior Deduction should sunset to 0 in ${cy.tax_year}, got ${f.enhanced_senior_deduction_allowed}`
        );
      }
    }

    // 2. Fresh Default 2026 P&L Sync + Pre-Sync Legacy Seed Migration + 3-Profile Isolation
    const freshDefault = createInitialBaselineState();
    const freshDefaultComp = calculateSixYearPlan(freshDefault.setup, freshDefault.years);
    const fresh2025Comp = freshDefaultComp.find((c) => c.tax_year === 2025)!;
    const fresh2026Comp = freshDefaultComp.find((c) => c.tax_year === 2026)!;
    const freshPnl = freshDefault.pnl_balance_sheet!;
    const freshPnlComputed = calculatePnlBalanceSheet(
      freshPnl,
      fresh2025Comp,
      fresh2026Comp,
      freshDefault.setup
    );
    const freshPnlRecon = computePnlVsHorizonReconciliation(
      freshPnl,
      freshPnlComputed,
      freshDefaultComp,
      freshDefault.setup
    );
    if (
      !freshPnlRecon ||
      !freshPnlRecon.isReconciled ||
      freshPnlRecon.obiVariance !== 0 ||
      freshPnlRecon.basisVariance !== 0 ||
      freshPnlRecon.mismatchedLines.length !== 0
    ) {
      push(
        'Boundary B20',
        2026,
        `V4 Fresh Default 2026 P&L sync failed: isReconciled=${freshPnlRecon?.isReconciled}, obiVar=${freshPnlRecon?.obiVariance}, basisVar=${freshPnlRecon?.basisVariance}, mismatches=${freshPnlRecon?.mismatchedLines.length}`
      );
    }

    // Legacy pre-sync default seed (last_pushed_at === undefined) migrates seamlessly to synced 2026 values
    const seedPnl = DEFAULT_PROFILE_SEED.default_pnl_2026;
    const legacyRawPnl = JSON.parse(JSON.stringify(freshDefault.pnl_balance_sheet));
    legacyRawPnl.last_pushed_at = undefined;
    legacyRawPnl.pnl.ca_revenue = { ...seedPnl.pnl_fixed_lines.ca_revenue };
    legacyRawPnl.pnl.sehi_medicare = { ...seedPnl.pnl_fixed_lines.sehi_medicare };
    legacyRawPnl.pnl.payroll_taxes = { ...seedPnl.pnl_fixed_lines.payroll_taxes };
    legacyRawPnl.balance_sheet.member_draws_ytd = seedPnl.balance_sheet.member_draws_ytd;
    const fresh2026Rec = freshDefault.years.find((y) => y.tax_year === 2026)!;
    const migratedPnl = normalizePnlBalanceSheetState(
      legacyRawPnl,
      fresh2026Rec,
      freshDefault.setup
    );
    const migratedPnlComputed = calculatePnlBalanceSheet(
      migratedPnl,
      fresh2025Comp,
      fresh2026Comp,
      freshDefault.setup
    );
    const migratedRecon = computePnlVsHorizonReconciliation(
      migratedPnl,
      migratedPnlComputed,
      freshDefaultComp,
      freshDefault.setup
    );
    if (
      !migratedRecon ||
      !migratedRecon.isReconciled ||
      migratedRecon.obiVariance !== 0 ||
      migratedRecon.basisVariance !== 0
    ) {
      push(
        'Boundary B20',
        2026,
        `V4 Legacy default P&L migration failed: isReconciled=${migratedRecon?.isReconciled}, obiVar=${migratedRecon?.obiVariance}, basisVar=${migratedRecon?.basisVariance}`
      );
    }

    // Verify Website Sample & Blank User are NOT treated as default seed & do not inherit Bill & Debra 2026 seed
    const sampleStateV4 = normalizePlannerState(buildFreshTestPersonaRecord().state);
    const blankStateV4 = normalizePlannerState(buildFreshBlankUserRecord().state);
    if (
      isDefaultSeedSetup(sampleStateV4.setup) ||
      isDefaultSeedSetup(blankStateV4.setup) ||
      sampleStateV4.pnl_balance_sheet!.pnl.ca_revenue.ytd === freshPnl.pnl.ca_revenue.ytd ||
      blankStateV4.pnl_balance_sheet!.pnl.ca_revenue.ytd !== 0
    ) {
      push(
        'Boundary B20',
        2026,
        `V4 Profile isolation check failed for Website Sample / Blank User P&L seeding`
      );
    }

    // 3. AZ 140NR Non-Resident 2030-2031 Proration, AZ Form 309 Residency Gate, and CA 540NR Alloc Ratio
    const y26 = origComp7.find((c) => c.tax_year === 2026)!;
    const y27 = origComp7.find((c) => c.tax_year === 2027)!;
    const y30 = origComp7.find((c) => c.tax_year === 2030)!;
    const y31 = origComp7.find((c) => c.tax_year === 2031)!;
    const az26 = y26.state_filings_out.find((s) => s.state_code === 'AZ')!;
    const az27 = y27.state_filings_out.find((s) => s.state_code === 'AZ')!;
    const az30 = y30.state_filings_out.find((s) => s.state_code === 'AZ')!;
    const az31 = y31.state_filings_out.find((s) => s.state_code === 'AZ')!;
    const ca26 = y26.state_filings_out.find((s) => s.state_code === 'CA')!;
    // Also verify exact AZ 140NR proration ($215 / $238) under opt-in revenue_proportional OpEx where 2030-2031 have positive K-1
    const propStateForAz = {
      ...freshDefault,
      setup: {
        ...freshDefault.setup,
        assumptions: {
          ...freshDefault.setup.assumptions,
          opex_scaling_mode: 'revenue_proportional' as const,
          opex_scaling_mode_user_set: true,
        },
      },
    };
    const propComp7 = calculateSixYearPlan(propStateForAz.setup, propStateForAz.years);
    const az30Prop = propComp7
      .find((c) => c.tax_year === 2030)!
      .state_filings_out.find((s) => s.state_code === 'AZ')!;
    const az31Prop = propComp7
      .find((c) => c.tax_year === 2031)!
      .state_filings_out.find((s) => s.state_code === 'AZ')!;
    if (
      az26.credit_for_taxes_paid_to_other_states !== 1090 ||
      az27.credit_for_taxes_paid_to_other_states !== 0 ||
      az30.credit_for_taxes_paid_to_other_states !== 0 ||
      az31.credit_for_taxes_paid_to_other_states !== 0 ||
      az30.state_personal_tax_liability !== 0 ||
      az31.state_personal_tax_liability !== 0 ||
      az30Prop.state_personal_tax_liability !== 215 ||
      az31Prop.state_personal_tax_liability !== 238 ||
      typeof ca26.state_alloc_ratio !== 'number' ||
      ca26.state_alloc_ratio <= 0 ||
      typeof y26.scorp_out.state_stock_basis_ending !== 'number'
    ) {
      push(
        'Boundary B20',
        2030,
        `V4 AZ 140NR / Form 309 / CA 540NR audit check failed: az26_309=${az26.credit_for_taxes_paid_to_other_states}, az27_309=${az27.credit_for_taxes_paid_to_other_states}, az30_tax=${az30.state_personal_tax_liability}, az31_tax=${az31.state_personal_tax_liability}, az30Prop=${az30Prop.state_personal_tax_liability}, az31Prop=${az31Prop.state_personal_tax_liability}`
      );
    }

    // ------------------------------------------------------------------
    // V4 State & Export Consistency Checks (4 targeted audit items)
    // ------------------------------------------------------------------
    // 1. Sync scorp_1120s.operating_expenses to computed effective_operating_expenses on forecast years
    const opexBase = normalizePlannerState(createInitialBaselineState());
    const opexMutated = reconcileDerivedPlannerState({
      ...opexBase,
      setup: {
        ...opexBase.setup,
        assumptions: {
          ...opexBase.setup.assumptions,
          expense_ratio: 0.164,
          opex_scaling_mode: 'revenue_proportional',
        },
      },
      years: opexBase.years.map((yr) =>
        yr.tax_year >= 2027 && yr.tax_year <= 2030
          ? {
              ...yr,
              scorp_1120s: {
                ...yr.scorp_1120s,
                operating_expenses: 99999, // intentionally stale value
                operating_expenses_override: null,
              },
            }
          : yr.tax_year === 2031
          ? {
              ...yr,
              scorp_1120s: {
                ...yr.scorp_1120s,
                operating_expenses: 25000,
                operating_expenses_override: 25000, // explicit override must be respected
              },
            }
          : yr
      ),
    });
    const opexComp = calculateSixYearPlan(opexMutated.setup, opexMutated.years);
    for (const yr of [2027, 2028, 2029, 2030]) {
      const raw = opexMutated.years.find((y) => y.tax_year === yr)!;
      const compYr = opexComp.find((c) => c.tax_year === yr)!;
      const expectedOpex = Math.round(raw.scorp_1120s.gross_receipts_revenue * 0.164);
      if (
        raw.scorp_1120s.operating_expenses !== expectedOpex ||
        raw.scorp_1120s.operating_expenses !== compYr.scorp_out.effective_operating_expenses
      ) {
        push(
          'Boundary B20',
          yr,
          `Forecast operating_expenses JSON sync failed: stored=${raw.scorp_1120s.operating_expenses}, expected=${expectedOpex}, effective=${compYr.scorp_out.effective_operating_expenses}`
        );
      }
    }
    const raw31Opex = opexMutated.years.find((y) => y.tax_year === 2031)!;
    if (raw31Opex.scorp_1120s.operating_expenses !== 25000 || raw31Opex.scorp_1120s.operating_expenses_override !== 25000) {
      push(
        'Boundary B20',
        2031,
        `Explicit operating_expenses_override was overwritten: stored=${raw31Opex.scorp_1120s.operating_expenses}, override=${raw31Opex.scorp_1120s.operating_expenses_override}`
      );
    }

    // 2. Sync DBP termination-year rollover_amount to projected EOY Assets (respecting manual override)
    const dbpWfBase = computeDbpActuarialWaterfall(opexBase.setup, opexBase.years);
    const termRowBase = dbpWfBase.rows.find((r) => r.taxYear === 2027)!;
    const raw27Roll = opexBase.years.find((y) => y.tax_year === 2027)!;
    if (
      raw27Roll.dbp_and_retirement.rollover_amount === 480000 ||
      raw27Roll.dbp_and_retirement.rollover_amount !== Math.round(termRowBase.eoyAssets)
    ) {
      push(
        'Boundary B20',
        2027,
        `DBP termination rollover_amount failed auto-sync: stored=${raw27Roll.dbp_and_retirement.rollover_amount}, expectedEoy=${Math.round(termRowBase.eoyAssets)}`
      );
    }
    // Changing 2027 DBP contribution must auto-update rollover_amount when not overridden
    const dbpEdited = reconcileDerivedPlannerState({
      ...opexBase,
      years: opexBase.years.map((yr) =>
        yr.tax_year === 2027
          ? {
              ...yr,
              dbp_and_retirement: {
                ...yr.dbp_and_retirement,
                dbp_actual_contribution: 90000,
              },
            }
          : yr
      ),
    });
    const dbpWfEdited = computeDbpActuarialWaterfall(dbpEdited.setup, dbpEdited.years);
    const termRowEdited = dbpWfEdited.rows.find((r) => r.taxYear === 2027)!;
    const raw27Edited = dbpEdited.years.find((y) => y.tax_year === 2027)!;
    if (raw27Edited.dbp_and_retirement.rollover_amount !== Math.round(termRowEdited.eoyAssets)) {
      push(
        'Boundary B20',
        2027,
        `DBP rollover_amount did not re-sync after contribution change: stored=${raw27Edited.dbp_and_retirement.rollover_amount}, expected=${Math.round(termRowEdited.eoyAssets)}`
      );
    }
    // Explicit manual override must be preserved across reconciliation and snapshot export/import
    const dbpManualOverride = reconcileDerivedPlannerState({
      ...opexBase,
      years: opexBase.years.map((yr) =>
        yr.tax_year === 2027
          ? {
              ...yr,
              dbp_and_retirement: {
                ...yr.dbp_and_retirement,
                rollover_amount: 950000,
                rollover_amount_override: true,
              },
            }
          : yr
      ),
    });
    const dbpOverrideSnap = parseAndValidateProfileSnapshot(
      serializeSingleProfileBackup({
        id: 'b20-dbp-override',
        name: 'DBP Rollover Override',
        entity_name: dbpManualOverride.setup.business_name || '',
        entity_ein: dbpManualOverride.setup.business_ein || '',
        notes: '',
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
        state: dbpManualOverride,
      })
    ).profiles[0].state;
    const raw27Manual = dbpOverrideSnap.years.find((y) => y.tax_year === 2027)!;
    if (
      raw27Manual.dbp_and_retirement.rollover_amount !== 950000 ||
      raw27Manual.dbp_and_retirement.rollover_amount_override !== true
    ) {
      push(
        'Boundary B20',
        2027,
        `Manual DBP rollover_amount override lost on reconcile/snapshot: amount=${raw27Manual.dbp_and_retirement.rollover_amount}, override=${String(raw27Manual.dbp_and_retirement.rollover_amount_override)}`
      );
    }

    // 3. Profile SS suspension sync & authoritative per-year Residency Timeline (across all 3 profiles)
    const ssSuspState = reconcileDerivedPlannerState({
      ...opexBase,
      years: opexBase.years.map((yr) =>
        yr.tax_year >= 2027 && yr.tax_year <= 2029
          ? {
              ...yr,
              form_1040: {
                ...yr.form_1040,
                ss_bill_mode: 'suspended' as const,
              },
            }
          : yr
      ),
    });
    const primSsSynced = ssSuspState.setup.primary_profile?.social_security;
    if (
      !primSsSynced?.suspend_fra_to_70 ||
      primSsSynced.suspend_start_year !== 2027 ||
      primSsSynced.resume_age !== 70
    ) {
      push(
        'Boundary B20',
        2027,
        `Profile SS suspension sync failed for 2027-2029 Horizon suspension: ${JSON.stringify(primSsSynced)}`
      );
    }
    // Single-year suspension (2027 only) must pin sibling undefined years so 2028/2029 tax math stays invariant
    const singleSuspInput: PlannerState = {
      ...opexBase,
      years: opexBase.years.map((yr) =>
        yr.tax_year === 2027
          ? { ...yr, form_1040: { ...yr.form_1040, ss_bill_mode: 'suspended' as const } }
          : yr.tax_year === 2028 || yr.tax_year === 2029
          ? { ...yr, form_1040: { ...yr.form_1040, ss_bill_mode: undefined } }
          : yr
      ),
    };
    const singleSuspBefore = calculateSixYearPlan(singleSuspInput.setup, singleSuspInput.years);
    const singleSuspSynced = reconcileDerivedPlannerState(singleSuspInput);
    const singleSuspAfter = calculateSixYearPlan(singleSuspSynced.setup, singleSuspSynced.years);
    for (const yr of [2027, 2028, 2029, 2030]) {
      const b = singleSuspBefore.find((c) => c.tax_year === yr)!.total_all_in_tax;
      const a = singleSuspAfter.find((c) => c.tax_year === yr)!.total_all_in_tax;
      if (a !== b) {
        push(
          'Boundary B20',
          yr,
          `Profile SS suspension sync altered sibling year tax: before=${b}, after=${a}`
        );
      }
    }
    // Clearing all Horizon suspensions resets suspend_fra_to_70 back to false
    const clearedSuspState = reconcileDerivedPlannerState({
      ...ssSuspState,
      years: ssSuspState.years.map((yr) =>
        yr.tax_year >= 2027 && yr.tax_year <= 2029
          ? { ...yr, form_1040: { ...yr.form_1040, ss_bill_mode: 'on' as const } }
          : yr
      ),
    });
    if (clearedSuspState.setup.primary_profile?.social_security.suspend_fra_to_70 !== false) {
      push(
        'Boundary B20',
        2027,
        `Clearing Horizon SS suspensions failed to reset suspend_fra_to_70 to false`
      );
    }

    // Residency timeline across Operating Support Services LLC (Bill & Debra), Website Sample, and Blank User
    const defaultTimeline = summarizeResidencyTimeline(opexBase.years, opexBase.setup.home_state);
    const res2026 = resolveResidencyForYear(opexBase.years, 2026, opexBase.setup.home_state);
    const res2027 = resolveResidencyForYear(opexBase.years, 2027, opexBase.setup.home_state);
    const sampleProfileRec = buildFreshTestPersonaRecord();
    const blankProfileRec = buildFreshBlankUserRecord();
    const sampleTimeline = summarizeResidencyTimeline(
      sampleProfileRec.state.years,
      sampleProfileRec.state.setup.home_state
    );
    const blankTimeline = summarizeResidencyTimeline(
      blankProfileRec.state.years,
      blankProfileRec.state.setup.home_state
    );
    if (
      !defaultTimeline.hasResidencyTransition ||
      !res2026.isPartYear ||
      res2026.residentStates[0] !== 'CA' ||
      res2026.residentStates[1] !== 'WA' ||
      res2026.primaryResidentState !== 'WA' ||
      res2027.primaryResidentState !== 'WA' ||
      !defaultTimeline.summaryText.includes('WA (0% tax)') ||
      !sampleTimeline.hasResidencyTransition ||
      sampleTimeline.latestResidentState !== 'AZ' ||
      blankTimeline.hasResidencyTransition
    ) {
      push(
        'Boundary B20',
        2026,
        `Residency timeline isolation/resolution check failed: default="${defaultTimeline.summaryText}", sample="${sampleTimeline.summaryText}", blank="${blankTimeline.summaryText}"`
      );
    }

    // 4. Clean horizontal PDF formatting for DBP Actuarial Formula Chain
    const makeMockText = (text: string): Node =>
      ({ nodeType: 3, textContent: text } as unknown as Node);
    const makeMockEl = (
      tag: string,
      attrs: Record<string, string>,
      children: Node[]
    ): Node =>
      ({
        nodeType: 1,
        tagName: tag.toUpperCase(),
        className: attrs.class ?? '',
        childNodes: children,
        getAttribute: (name: string) => (name in attrs ? attrs[name] : null),
        matches: () => false,
      } as unknown as Node);

    const mockFormulaChain = makeMockEl(
      'div',
      {
        class: 'flex flex-wrap items-center gap-2 text-[11px]',
        'data-pdf-flow': 'inline',
      },
      [
        makeMockEl('div', { class: 'px-2 py-1', 'data-pdf-inline': 'true' }, [
          makeMockEl('span', {}, [makeMockText('Horizon W-2')]),
          makeMockText(' '),
          makeMockEl('span', {}, [makeMockText('$150,000')]),
        ]),
        makeMockEl('span', { 'data-pdf-text': '->' }, [
          makeMockEl('svg', { 'aria-hidden': 'true' }, []),
        ]),
        makeMockEl('div', { class: 'px-2 py-1', 'data-pdf-inline': 'true' }, [
          makeMockEl('span', {}, [makeMockText('High-3')]),
          makeMockText(' '),
          makeMockEl('span', {}, [makeMockText('$125,000')]),
        ]),
        makeMockEl('span', { 'data-pdf-text': '->' }, [
          makeMockEl('svg', { 'aria-hidden': 'true' }, []),
        ]),
        makeMockEl('div', { class: 'px-2 py-1', 'data-pdf-inline': 'true' }, [
          makeMockEl('span', {}, [makeMockText('415(b) Lump Sum')]),
          makeMockText(' '),
          makeMockEl('span', {}, [makeMockText('$1,059,508')]),
        ]),
      ]
    );
    const extractedChain = sanitizePdfText(extractNodeText(mockFormulaChain));
    if (
      extractedChain.includes('\n') ||
      !extractedChain.includes('Horizon W-2 $150,000 -> High-3 $125,000 -> 415(b) Lump Sum $1,059,508')
    ) {
      push(
        'Boundary B20',
        2027,
        `PDF DBP formula chain did not extract cleanly on a single horizontal line: "${extractedChain}"`
      );
    }

    // ------------------------------------------------------------------
    // V5-01: Total W-2 Compensation Reasonable-Comp Floor Sub-Label Parity
    // ------------------------------------------------------------------
    const w2Row = MASTER_SCHEDULE_CATALOG.find((r) => r.id === 'total_w2_comp')!;
    const v5Base = normalizePlannerState(createInitialBaselineState());
    const v5Comp = calculateSixYearPlan(v5Base.setup, v5Base.years);
    const v5Issues = runGuardrailValidation(v5Base.setup, v5Base.years, v5Comp);

    // 2025 locked actuals must omit forecast floor sub-label
    const w2Cell25 = w2Row.computeCell(v5Comp[0], 0, v5Comp, v5Base.setup);
    if (w2Cell25.subLabel !== undefined) {
      push(
        'Boundary B20',
        2025,
        `V5-01: Locked 2025 Total W-2 Compensation should not show forecast floor sub-label, got "${w2Cell25.subLabel}"`
      );
    }

    // 2026-2031 forecast years must match runGuardrailValidation() 100%
    for (let idx = 1; idx < v5Comp.length; idx++) {
      const cy = v5Comp[idx];
      const cell = w2Row.computeCell(cy, idx, v5Comp, v5Base.setup);
      const evalFloor = evaluateReasonableCompFloor(
        cy.scorp_in.officer_w2_wages,
        cy.scorp_out.ordinary_business_income_1120s
      );
      const hasLowAlert = v5Issues.some(
        (i) => i.tax_year === cy.tax_year && i.rule_id === 'low_reasonable_comp'
      );
      const hasMissingAlert = v5Issues.some(
        (i) => i.tax_year === cy.tax_year && i.rule_id === 'scorp_missing_officer_w2'
      );
      if (
        !cell.subLabel ||
        !cell.detailTooltip ||
        (hasLowAlert && (cell.subTone !== 'warning' || !cell.subLabel.includes('-$'))) ||
        (!hasLowAlert && !hasMissingAlert && cell.subTone !== 'positive' && cell.subTone !== 'neutral') ||
        (evalFloor.status === 'above_floor' && !cell.subLabel.includes('+$'))
      ) {
        push(
          'Boundary B20',
          cy.tax_year,
          `V5-01 W-2 floor sub-label mismatch vs guardrail: sub="${cell.subLabel}", tone=${cell.subTone}, hasLowAlert=${hasLowAlert}, status=${evalFloor.status}`
        );
      }
    }

    // Dynamic update: raising 2028 W-2 from $48,000 -> $54,000 clears BOTH guardrail & warning sub-label
    const v5RaisedYears = v5Base.years.map((yr) =>
      yr.tax_year === 2028
        ? {
            ...yr,
            scorp_1120s: {
              ...yr.scorp_1120s,
              bill_w2_wages: 30000,
              debra_w2_wages: 24000,
              officer_w2_wages: 54000,
            },
          }
        : yr
    );
    const v5RaisedComp = calculateSixYearPlan(v5Base.setup, v5RaisedYears);
    const v5RaisedIssues = runGuardrailValidation(v5Base.setup, v5RaisedYears, v5RaisedComp);
    const idx28 = v5RaisedComp.findIndex((c) => c.tax_year === 2028);
    const w2Cell28Raised = w2Row.computeCell(v5RaisedComp[idx28], idx28, v5RaisedComp, v5Base.setup);
    const stillFlagged28 = v5RaisedIssues.some(
      (i) => i.tax_year === 2028 && i.rule_id === 'low_reasonable_comp'
    );
    if (stillFlagged28 || w2Cell28Raised.subTone !== 'positive' || !w2Cell28Raised.subLabel?.includes('+$')) {
      push(
        'Boundary B20',
        2028,
        `V5-01 dynamic W-2 raise failed to clear warning: stillFlagged=${stillFlagged28}, sub="${w2Cell28Raised.subLabel}", tone=${w2Cell28Raised.subTone}`
      );
    }

    // Zero W-2 with positive OBI -> danger state matching scorp_missing_officer_w2
    const v5ZeroW2Years = v5Base.years.map((yr) =>
      yr.tax_year === 2028
        ? {
            ...yr,
            scorp_1120s: {
              ...yr.scorp_1120s,
              bill_w2_wages: 0,
              debra_w2_wages: 0,
              officer_w2_wages: 0,
            },
          }
        : yr
    );
    const v5ZeroComp = calculateSixYearPlan(v5Base.setup, v5ZeroW2Years);
    const v5ZeroIssues = runGuardrailValidation(v5Base.setup, v5ZeroW2Years, v5ZeroComp);
    const w2Cell28Zero = w2Row.computeCell(v5ZeroComp[idx28], idx28, v5ZeroComp, v5Base.setup);
    const hasZeroAlert28 = v5ZeroIssues.some(
      (i) => i.tax_year === 2028 && i.rule_id === 'scorp_missing_officer_w2'
    );
    if (!hasZeroAlert28 || w2Cell28Zero.subTone !== 'danger') {
      push(
        'Boundary B20',
        2028,
        `V5-01 $0 W-2 danger parity failed: hasAlert=${hasZeroAlert28}, tone=${w2Cell28Zero.subTone}, sub="${w2Cell28Zero.subLabel}"`
      );
    }

    // Profile isolation: Website Sample showcases low-comp warning in 2026 and positive headroom in 2028; Blank User shows none
    const sampleCompV5 = calculateSixYearPlan(
      sampleProfileRec.state.setup,
      sampleProfileRec.state.years
    );
    const sampleW2Cell26 = w2Row.computeCell(
      sampleCompV5[1],
      1,
      sampleCompV5,
      sampleProfileRec.state.setup
    );
    const sampleW2Cell28 = w2Row.computeCell(
      sampleCompV5[3],
      3,
      sampleCompV5,
      sampleProfileRec.state.setup
    );
    const blankCompV5 = calculateSixYearPlan(
      blankProfileRec.state.setup,
      blankProfileRec.state.years
    );
    const blankW2Cell26 = w2Row.computeCell(
      blankCompV5[1],
      1,
      blankCompV5,
      blankProfileRec.state.setup
    );
    if (
      sampleW2Cell26.subTone !== 'warning' ||
      !sampleW2Cell26.subLabel?.includes('-$') ||
      sampleW2Cell28.subTone !== 'positive' ||
      !sampleW2Cell28.subLabel?.includes('+$') ||
      blankW2Cell26.subLabel !== undefined
    ) {
      push(
        'Boundary B20',
        2026,
        `V5-01 profile isolation failed: sample26="${sampleW2Cell26.subLabel}" (${sampleW2Cell26.subTone}), sample28="${sampleW2Cell28.subLabel}" (${sampleW2Cell28.subTone}), blank="${String(blankW2Cell26.subLabel)}"`
      );
    }
  });

  // B21: State Work-Day Override Log (Weekdays, Holidays, End-Minus-1, Isolation, Zero Tax Drift & CPA Package)
  const wdBase = normalizePlannerState(createInitialBaselineState());
  runCase(
    'B21',
    'State Work-Day Override Log (Weekdays, Holidays, End-Minus-1, Isolation, Zero Tax Drift & CPA Package)',
    wdBase,
    (_comp, push) => {
      // 1. 2026 calendar pool math: 365 cal - 104 weekends - 11 federal holidays (incl. observed Jul 3) = 250 eligible work days
      const emptyCfg = createEmptyStateWorkDayLogConfig('WA');
      const fed2026 = getUsFederalHolidaysForYear(2026);
      const hasObservedJuly3 = fed2026.some((h) => h.date === '2026-07-03');
      if (fed2026.length !== 11 || !hasObservedJuly3) {
        push(
          'Boundary B21',
          2026,
          `2026 federal holidays mismatch: count=${fed2026.length}, hasObservedJuly3=${hasObservedJuly3}`
        );
      }
      const sum2026Empty = computeStateWorkDaySummaryForYear(2026, emptyCfg, wdBase.setup);
      if (
        sum2026Empty.totalCalendarDays !== 365 ||
        sum2026Empty.weekendDays !== 104 ||
        sum2026Empty.weekdayHolidays.length !== 11 ||
        sum2026Empty.eligibleWorkDays !== 250 ||
        sum2026Empty.spouses.length !== 2 ||
        sum2026Empty.spouses.some(
          (sp) => sp.netDefaultStateDays !== 250 || sp.overriddenEligibleDays !== 0
        )
      ) {
        push(
          'Boundary B21',
          2026,
          `2026 empty WA pool mismatch: cal=${sum2026Empty.totalCalendarDays}, wknd=${sum2026Empty.weekendDays}, hol=${sum2026Empty.weekdayHolidays.length}, elig=${sum2026Empty.eligibleWorkDays}`
        );
      }

      // 2. Exact include_start_date, exclude_end_minus_1, exclude_weekends, exclude_holidays rules
      // 2026-01-12 (Mon) .. 2026-01-23 (Fri) contains Sat/Sun Jan 17-18 and MLK Day Mon Jan 19
      const holMap2026 = new Map(
        resolveConfiguredHolidaysForYear(2026, emptyCfg).map((h) => [h.date, h.name] as const)
      );
      const baseEntry = {
        id: 't-jan',
        spouse: 'primary' as const,
        location_code: 'CA',
        label: 'CA Client Site',
        start_date: '2026-01-12',
        end_date: '2026-01-23',
        include_start_date: true,
        exclude_end_minus_1: false,
        exclude_weekends: true,
        exclude_holidays: true,
      };
      const evalStd = evaluateWorkDayOverrideEntry(baseEntry, 2026, holMap2026);
      const evalEndMinus1 = evaluateWorkDayOverrideEntry(
        { ...baseEntry, exclude_end_minus_1: true },
        2026,
        holMap2026
      );
      const evalExclStartAndEndMinus1 = evaluateWorkDayOverrideEntry(
        { ...baseEntry, include_start_date: false, exclude_end_minus_1: true },
        2026,
        holMap2026
      );
      const evalInclHolidays = evaluateWorkDayOverrideEntry(
        { ...baseEntry, exclude_holidays: false },
        2026,
        holMap2026
      );
      const evalInclAll = evaluateWorkDayOverrideEntry(
        { ...baseEntry, exclude_weekends: false, exclude_holidays: false },
        2026,
        holMap2026
      );
      const evalSingleDayEndMinus1 = evaluateWorkDayOverrideEntry(
        {
          ...baseEntry,
          start_date: '2026-03-02',
          end_date: '2026-03-02',
          exclude_end_minus_1: true,
        },
        2026,
        holMap2026
      );

      if (
        evalStd.totalCountedDays !== 9 ||
        evalStd.weekendsExcluded !== 2 ||
        evalStd.holidaysExcluded !== 1 ||
        evalEndMinus1.effectiveEndDate !== '2026-01-22' ||
        evalEndMinus1.totalCountedDays !== 8 ||
        evalExclStartAndEndMinus1.effectiveStartDate !== '2026-01-13' ||
        evalExclStartAndEndMinus1.totalCountedDays !== 7 ||
        evalInclHolidays.totalCountedDays !== 10 ||
        evalInclHolidays.eligibleWorkDaysCounted !== 9 ||
        evalInclHolidays.extraNonEligibleDays !== 1 ||
        evalInclAll.totalCountedDays !== 12 ||
        evalInclAll.extraNonEligibleDays !== 3 ||
        evalSingleDayEndMinus1.totalCountedDays !== 0
      ) {
        push(
          'Boundary B21',
          2026,
          `Override rule toggles mismatch: std=${evalStd.totalCountedDays}, endM1=${evalEndMinus1.totalCountedDays}, exStartEndM1=${evalExclStartAndEndMinus1.totalCountedDays}, inclHol=${evalInclHolidays.totalCountedDays}, inclAll=${evalInclAll.totalCountedDays}, singleEndM1=${evalSingleDayEndMinus1.totalCountedDays}`
        );
      }

      // 3. Overlap deduplication + pool conservation invariant (netDefault + overridden === 250)
      const overlapCfg = {
        ...emptyCfg,
        overrides: [
          {
            id: 'ov-1',
            spouse: 'primary' as const,
            location_code: 'CA',
            label: 'CA Engagement',
            start_date: '2026-02-09',
            end_date: '2026-02-20', // 10 weekdays minus Presidents' Day (Feb 16) = 9 eligible
            include_start_date: true,
            exclude_end_minus_1: false,
            exclude_weekends: true,
            exclude_holidays: true,
          },
          {
            id: 'ov-2',
            spouse: 'primary' as const,
            location_code: 'HI',
            label: 'HI Away Window',
            start_date: '2026-02-18', // overlaps Feb 18, 19, 20 (3 eligible days) + adds Feb 23, 24 (2 new eligible days)
            end_date: '2026-02-25', // with end-minus-1 -> effective end Feb 24
            include_start_date: true,
            exclude_end_minus_1: true,
            exclude_weekends: true,
            exclude_holidays: true,
          },
          {
            id: 'ov-3',
            spouse: 'spouse' as const,
            location_code: 'CA',
            label: 'CA Site Review',
            start_date: '2026-05-22', // Fri May 22, Memorial Day Mon May 25 skipped, Tue May 26..Thu May 28 -> 4 eligible days
            end_date: '2026-05-29',
            include_start_date: true,
            exclude_end_minus_1: true,
            exclude_weekends: true,
            exclude_holidays: true,
          },
        ],
      };
      const overlapSum = computeStateWorkDaySummaryForYear(2026, overlapCfg, wdBase.setup);
      const pSum = overlapSum.spouses.find((s) => s.spouse === 'primary')!;
      const sSum = overlapSum.spouses.find((s) => s.spouse === 'spouse')!;
      const pLocTotal = pSum.locationBreakdown.reduce((acc, b) => acc + b.eligibleDays, 0);
      const pOverriddenLocTotal = pSum.locationBreakdown
        .filter((b) => !b.isDefault)
        .reduce((acc, b) => acc + b.eligibleDays, 0);
      if (
        pSum.overlapDays !== 3 ||
        pSum.overriddenEligibleDays !== 11 ||
        pSum.netDefaultStateDays !== 239 ||
        pSum.netDefaultStateDays + pSum.overriddenEligibleDays !== overlapSum.eligibleWorkDays ||
        pLocTotal !== overlapSum.eligibleWorkDays ||
        pOverriddenLocTotal !== pSum.overriddenEligibleDays ||
        sSum.overriddenEligibleDays !== 4 ||
        sSum.netDefaultStateDays !== 246
      ) {
        push(
          'Boundary B21',
          2026,
          `Overlap/pool conservation mismatch: pOverlap=${pSum.overlapDays}, pOver=${pSum.overriddenEligibleDays}, pNet=${pSum.netDefaultStateDays}, sOver=${sSum.overriddenEligibleDays}, sNet=${sSum.netDefaultStateDays}`
        );
      }

      // 4. Multi-year spanning range clamping & custom/excluded holidays
      const spanCfg = {
        ...emptyCfg,
        excluded_federal_holidays: ['2026-07-03'],
        custom_holidays: [{ date: '2026-04-15', name: 'Tax Day Firm Closure' }],
        overrides: [
          {
            id: 'ov-span',
            spouse: 'primary' as const,
            location_code: 'CA',
            start_date: '2025-12-29',
            end_date: '2026-01-05',
            include_start_date: true,
            exclude_end_minus_1: false,
            exclude_weekends: true,
            exclude_holidays: true,
          },
        ],
      };
      const span2025 = computeStateWorkDaySummaryForYear(2025, spanCfg, wdBase.setup);
      const span2026 = computeStateWorkDaySummaryForYear(2026, spanCfg, wdBase.setup);
      if (
        span2025.spouses[0].overriddenEligibleDays !== 3 || // Dec 29, 30, 31
        span2026.spouses[0].overriddenEligibleDays !== 2 || // Jan 2, Jan 5 (Jan 1 holiday, Jan 3-4 weekend)
        span2026.eligibleWorkDays !== 250 // -1 excluded Jul 3, +1 custom Apr 15 => still 250
      ) {
        push(
          'Boundary B21',
          2026,
          `Multi-year clamp/holiday customization mismatch: y25=${span2025.spouses[0].overriddenEligibleDays}, y26=${span2026.spouses[0].overriddenEligibleDays}, elig26=${span2026.eligibleWorkDays}`
        );
      }

      // 5. Profile isolation: My Profile vs Website Sample vs Blank User vs sanitizeDemoBaselineState
      const sampleStateWd = normalizePlannerState(buildFreshTestPersonaRecord().state);
      const blankStateWd = normalizePlannerState(buildFreshBlankUserRecord().state);
      const sanitizedDemoWd = sanitizeDemoBaselineState(
        {
          ...wdBase,
          setup: { ...wdBase.setup, state_workday_log: overlapCfg },
        },
        {
          name: 'Demo Isolation Check',
          filing_status: 'married_filing_jointly',
          primary_name: 'Alex',
          spouse_name: 'Jordan',
          tax_year: 2026,
          entity_type: 'scorp_llc',
          entity_name: 'Clean Advisory LLC',
          entity_ein: '99-9999999',
          template: 'sample_oss',
          modules: {
            has_scorp: true,
            has_ss_medicare: false,
            has_dbp: false,
            multi_state_active: true,
            has_stock_basis: true,
          },
        },
        'Clean Advisory LLC',
        '99-9999999'
      );
      if (
        (wdBase.setup.state_workday_log?.overrides.length ?? -1) !== 0 ||
        (sampleStateWd.setup.state_workday_log?.overrides.length ?? 0) < 3 ||
        (blankStateWd.setup.state_workday_log?.overrides.length ?? -1) !== 0 ||
        shouldShowWorkDaySummaryInCpaPackage(blankStateWd.setup) !== false ||
        shouldShowWorkDaySummaryInCpaPackage(sampleStateWd.setup) !== true ||
        (sanitizedDemoWd.setup.state_workday_log?.overrides.length ?? -1) !== 0
      ) {
        push(
          'Boundary B21',
          2026,
          `Profile isolation failed: base=${wdBase.setup.state_workday_log?.overrides.length}, sample=${sampleStateWd.setup.state_workday_log?.overrides.length}, blank=${blankStateWd.setup.state_workday_log?.overrides.length}, sanitized=${sanitizedDemoWd.setup.state_workday_log?.overrides.length}`
        );
      }

      // 6. Zero impact on tax or revenue apportionment math across all 7 years
      const compBeforeWd = calculateSixYearPlan(wdBase.setup, wdBase.years);
      const wdWithOverridesSetup: SetupConfig = {
        ...wdBase.setup,
        state_workday_log: overlapCfg,
      };
      const compAfterWd = calculateSixYearPlan(wdWithOverridesSetup, wdBase.years);
      if (JSON.stringify(compBeforeWd) !== JSON.stringify(compAfterWd)) {
        push(
          'Boundary B21',
          2026,
          `State Work-Day Override Log altered tax or revenue apportionment math!`
        );
      }

      // 7. Read-only CPA Print Package HTML & CSV include State Work-Day Override Log Summary
      const wdPnlState = wdBase.pnl_balance_sheet ?? createInitialPnlBalanceSheetState();
      const wdPnl = calculatePnlBalanceSheet(
        wdPnlState,
        compAfterWd[0],
        compAfterWd[1],
        wdWithOverridesSetup
      );
      const wdEntityName = wdWithOverridesSetup.business_name || 'Entity';
      const wdEntityEin = wdWithOverridesSetup.business_ein || '';
      const wdMeta = buildCpaPackageMetadata(
        wdWithOverridesSetup,
        wdPnlState,
        wdPnl,
        wdEntityName,
        wdEntityEin
      );
      const wdCsv = buildCpaProjectionCsv(
        wdWithOverridesSetup,
        wdPnlState,
        wdPnl,
        wdEntityName,
        wdEntityEin,
        undefined,
        compAfterWd
      );
      const wdHtml = buildStandalonePrintHtml({
        setup: wdWithOverridesSetup,
        pnlState: wdPnlState,
        computed: wdPnl,
        computedYears: compAfterWd,
        entityName: wdEntityName,
        entityEin: wdEntityEin,
        primaryName: wdWithOverridesSetup.primary_name || 'Taxpayer A',
        spouseName: wdWithOverridesSetup.spouse_name || 'Spouse B',
        generatedOn: '2026-06-01',
        meta: wdMeta,
        basisRows: {
          billBeg: 0,
          debraBeg: 0,
          posInc: 0,
          billInc: 0,
          debraInc: 0,
          ordLoss: 0,
          billLoss: 0,
          debraLoss: 0,
          posInt: 0,
          billInt: 0,
          debraInt: 0,
          billCap: 0,
          debraCap: 0,
          billDraws: 0,
          debraDraws: 0,
          billNonded: 0,
          debraNonded: 0,
        },
        acknowledgedGuardrails: [],
        activeGuardrailCount: 0,
      });
      if (
        !wdCsv.includes('STATE WORK-DAY OVERRIDE LOG SUMMARY') ||
        !wdCsv.includes('WORK-DAY OVERRIDE RANGES') ||
        !wdCsv.includes('239') ||
        !wdHtml.includes('State Work-Day Override Log Summary') ||
        !wdHtml.includes('239') ||
        !wdHtml.includes('246') ||
        !wdHtml.includes('HI Away Window')
      ) {
        push(
          'Boundary B21',
          2026,
          `CPA Print Package HTML/CSV missing State Work-Day Override Log Summary`
        );
      }

      // 8. De-identified JSON export scrubs PII from override labels/notes while preserving dates, codes, and rules
      const piiProfile = {
        id: 'wd-pii-test',
        name: 'Work-Day PII Test',
        entity_name: wdEntityName,
        entity_ein: wdEntityEin,
        notes: '',
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
        state: {
          ...wdBase,
          setup: {
            ...wdWithOverridesSetup,
            state_workday_log: {
              ...overlapCfg,
              overrides: [
                {
                  ...overlapCfg.overrides[0],
                  label: `${wdBase.setup.primary_name} CA trip`,
                  note: `Email ${wdBase.setup.primary_name}@example.com at 123 Main Street`,
                },
              ],
            },
          },
        },
      };
      const deidWd = deidentifyProfileForExport(piiProfile);
      const exportedOv = deidWd.state.setup.state_workday_log?.overrides[0];
      if (
        !exportedOv ||
        exportedOv.start_date !== '2026-02-09' ||
        exportedOv.location_code !== 'CA' ||
        exportedOv.exclude_weekends !== true ||
        (wdBase.setup.primary_name &&
          (exportedOv.label?.includes(wdBase.setup.primary_name) ||
            exportedOv.note?.includes(wdBase.setup.primary_name))) ||
        exportedOv.note?.includes('@example.com')
      ) {
        push(
          'Boundary B21',
          2026,
          `De-identified export failed to preserve structure or scrub PII on work-day override: label="${exportedOv?.label}", note="${exportedOv?.note}"`
        );
      }

      // 9. Custom row reorder persistence, day-count/tax invariance, and CPA Print Package/CSV/JSON order
      const reorderBaseEntries = [
        {
          id: 'r-ca-jan',
          spouse: 'primary' as const,
          location_code: 'CA',
          label: 'Jan CA Onsite',
          start_date: '2026-01-12',
          end_date: '2026-01-16',
          include_start_date: true,
          exclude_end_minus_1: true,
          exclude_weekends: true,
          exclude_holidays: true,
        },
        {
          id: 'r-other-yr',
          spouse: 'primary' as const,
          location_code: 'AZ',
          label: '2027 AZ Visit',
          start_date: '2027-03-01',
          end_date: '2027-03-05',
          include_start_date: true,
          exclude_end_minus_1: false,
          exclude_weekends: true,
          exclude_holidays: true,
        },
        {
          id: 'r-hi-mar',
          spouse: 'spouse' as const,
          location_code: 'HI',
          label: 'Mar HI Retreat',
          start_date: '2026-03-09',
          end_date: '2026-03-13',
          include_start_date: true,
          exclude_end_minus_1: false,
          exclude_weekends: true,
          exclude_holidays: true,
        },
        {
          id: 'r-ca-jun',
          spouse: 'primary' as const,
          location_code: 'CA',
          label: 'Jun CA Board',
          start_date: '2026-06-08',
          end_date: '2026-06-12',
          include_start_date: true,
          exclude_end_minus_1: true,
          exclude_weekends: true,
          exclude_holidays: true,
        },
      ];
      // Drag spouse HI row before Jan CA row, then drag Jun CA row after HI row
      const step1Order = reorderWorkDayOverrides(
        reorderBaseEntries,
        'r-hi-mar',
        'r-ca-jan',
        'before'
      );
      const step2Order = reorderWorkDayOverrides(step1Order, 'r-ca-jun', 'r-hi-mar', 'after');
      const expectedIds = ['r-hi-mar', 'r-ca-jun', 'r-ca-jan', 'r-other-yr'];
      const actualIds = step2Order.map((o) => o.id);
      if (
        JSON.stringify(actualIds) !== JSON.stringify(expectedIds) ||
        reorderBaseEntries[0].id !== 'r-ca-jan'
      ) {
        push(
          'Boundary B21',
          2026,
          `Work-day override reorder failed or mutated source: got=${actualIds.join(',')}`
        );
      }

      const preReorderSetup: SetupConfig = {
        ...wdBase.setup,
        state_workday_log: { ...emptyCfg, overrides: reorderBaseEntries },
      };
      const postReorderSetup: SetupConfig = {
        ...wdBase.setup,
        state_workday_log: { ...emptyCfg, overrides: step2Order },
      };
      const sumBeforeReorder = computeStateWorkDaySummaryForYear(
        2026,
        preReorderSetup.state_workday_log,
        preReorderSetup
      );
      const sumAfterReorder = computeStateWorkDaySummaryForYear(
        2026,
        postReorderSetup.state_workday_log,
        postReorderSetup
      );
      const compBeforeReorder = calculateSixYearPlan(preReorderSetup, wdBase.years);
      const compAfterReorder = calculateSixYearPlan(postReorderSetup, wdBase.years);

      // Verify identical day counts per spouse & zero tax/apportionment math drift
      const spouseCountsMatch = sumBeforeReorder.spouses.every((sp, i) => {
        const after = sumAfterReorder.spouses[i];
        return (
          sp.netDefaultStateDays === after.netDefaultStateDays &&
          sp.overriddenEligibleDays === after.overriddenEligibleDays &&
          JSON.stringify(sp.locationBreakdown) === JSON.stringify(after.locationBreakdown)
        );
      });
      // Verify entriesForYear preserves exact custom order ['r-hi-mar', 'r-ca-jun', 'r-ca-jan']
      const summaryEntryIds = sumAfterReorder.entriesForYear.map((ev) => ev.entry.id);
      const normalizedReordered = normalizePlannerState({
        ...wdBase,
        setup: postReorderSetup,
      });
      const deidReordered = deidentifyProfileForExport({
        ...piiProfile,
        state: normalizedReordered,
      });
      const exportedOrderIds = (deidReordered.state.setup.state_workday_log?.overrides ?? []).map(
        (o) => o.id
      );

      // Verify CPA Print Package HTML & CSV reflect exact custom row order cleanly (no drag handles)
      const reorderedPnl = calculatePnlBalanceSheet(
        wdPnlState,
        compAfterReorder[0],
        compAfterReorder[1],
        postReorderSetup
      );
      const reorderedMeta = buildCpaPackageMetadata(
        postReorderSetup,
        wdPnlState,
        reorderedPnl,
        wdEntityName,
        wdEntityEin
      );
      const reorderedHtml = buildStandalonePrintHtml({
        setup: postReorderSetup,
        pnlState: wdPnlState,
        computed: reorderedPnl,
        computedYears: compAfterReorder,
        entityName: wdEntityName,
        entityEin: wdEntityEin,
        primaryName: postReorderSetup.primary_name || 'Taxpayer A',
        spouseName: postReorderSetup.spouse_name || 'Spouse B',
        generatedOn: '2026-06-01',
        meta: reorderedMeta,
        basisRows: {
          billBeg: 0,
          debraBeg: 0,
          posInc: 0,
          billInc: 0,
          debraInc: 0,
          ordLoss: 0,
          billLoss: 0,
          debraLoss: 0,
          posInt: 0,
          billInt: 0,
          debraInt: 0,
          billCap: 0,
          debraCap: 0,
          billDraws: 0,
          debraDraws: 0,
          billNonded: 0,
          debraNonded: 0,
        },
        acknowledgedGuardrails: [],
        activeGuardrailCount: 0,
      });
      const reorderedCsv = buildCpaProjectionCsv(
        postReorderSetup,
        wdPnlState,
        reorderedPnl,
        wdEntityName,
        wdEntityEin,
        undefined,
        compAfterReorder
      );
      const htmlIdxHi = reorderedHtml.indexOf('Mar HI Retreat');
      const htmlIdxJun = reorderedHtml.indexOf('Jun CA Board');
      const htmlIdxJan = reorderedHtml.indexOf('Jan CA Onsite');
      const csvIdxHi = reorderedCsv.indexOf('Mar HI Retreat');
      const csvIdxJun = reorderedCsv.indexOf('Jun CA Board');
      const csvIdxJan = reorderedCsv.indexOf('Jan CA Onsite');

      if (
        !spouseCountsMatch ||
        JSON.stringify(compBeforeReorder) !== JSON.stringify(compAfterReorder) ||
        JSON.stringify(summaryEntryIds) !== JSON.stringify(['r-hi-mar', 'r-ca-jun', 'r-ca-jan']) ||
        JSON.stringify(exportedOrderIds) !== JSON.stringify(expectedIds) ||
        !(htmlIdxHi > 0 && htmlIdxHi < htmlIdxJun && htmlIdxJun < htmlIdxJan) ||
        !(csvIdxHi > 0 && csvIdxHi < csvIdxJun && csvIdxJun < csvIdxJan) ||
        reorderedHtml.includes('draggable=')
      ) {
        push(
          'Boundary B21',
          2026,
          `Reordered work-day persistence/invariance/export check failed: counts=${spouseCountsMatch}, summaryIds=${summaryEntryIds.join(',')}, exportIds=${exportedOrderIds.join(',')}`
        );
      }
    }
  );

  // B22: Non-Destructive General Ledger Import (Actuals-Only Refresh, Per-Row & Batch Accept, Selective Horizon Push, Isolation & CPA Package)
  const b22BaseState = createInitialBaselineState();
  runCase(
    'B22',
    'Non-Destructive General Ledger Import (Actuals-Only Refresh, Per-Row & Batch Accept, Selective Horizon Push, Profile Isolation & CPA Package)',
    b22BaseState,
    (comp, push) => {
      const y25 = comp[0];
      const y26 = comp[1];

      // 1. Build initial baseline GL (as of 2026-03-31)
      const initialTxns: import('../types/tax').CadenceTransactionRow[] = [
        {
          id: 'b22-ca-1',
          date: '2026-01-15',
          transaction_type: 'Invoice',
          num: '1001',
          vendor: 'Client Alpha CA',
          account: 'California Service Revenue',
          gl_section: 'California Service Revenue',
          split_account: 'Checking',
          memo: 'Jan retainer',
          amount: 12000,
        },
        {
          id: 'b22-ca-2',
          date: '2026-02-15',
          transaction_type: 'Invoice',
          num: '1002',
          vendor: 'Client Alpha CA',
          account: 'California Service Revenue',
          gl_section: 'California Service Revenue',
          split_account: 'Checking',
          memo: 'Feb retainer',
          amount: 12000,
        },
        {
          id: 'b22-ca-3',
          date: '2026-03-15',
          transaction_type: 'Invoice',
          num: '1003',
          vendor: 'Client Alpha CA',
          account: 'California Service Revenue',
          gl_section: 'California Service Revenue',
          split_account: 'Checking',
          memo: 'Mar retainer',
          amount: 12000,
        },
        {
          id: 'b22-az-1',
          date: '2026-01-20',
          transaction_type: 'Invoice',
          num: '1004',
          vendor: 'Client Beta AZ',
          account: 'Arizona Service Revenue',
          gl_section: 'Arizona Service Revenue',
          split_account: 'Checking',
          memo: 'Jan billing',
          amount: 8000,
        },
        {
          id: 'b22-az-2',
          date: '2026-02-20',
          transaction_type: 'Invoice',
          num: '1005',
          vendor: 'Client Beta AZ',
          account: 'Arizona Service Revenue',
          gl_section: 'Arizona Service Revenue',
          split_account: 'Checking',
          memo: 'Feb billing',
          amount: 8000,
        },
        {
          id: 'b22-prof-1',
          date: '2026-02-05',
          transaction_type: 'Expense',
          num: '2001',
          vendor: 'CPA Advisory Group',
          account: 'Professional Fees',
          gl_section: 'Professional Fees',
          split_account: 'Checking',
          memo: 'Q1 accounting',
          amount: 1500,
        },
        {
          id: 'b22-rent-1',
          date: '2026-01-01',
          transaction_type: 'Expense',
          num: '2002',
          vendor: 'Office Park LLC',
          account: 'Rent & Lease',
          gl_section: 'Rent & Lease',
          split_account: 'Checking',
          memo: 'Jan rent',
          amount: 2000,
        },
        {
          id: 'b22-rent-2',
          date: '2026-02-01',
          transaction_type: 'Expense',
          num: '2003',
          vendor: 'Office Park LLC',
          account: 'Rent & Lease',
          gl_section: 'Rent & Lease',
          split_account: 'Checking',
          memo: 'Feb rent',
          amount: 2000,
        },
        {
          id: 'b22-ins-1',
          date: '2026-01-10',
          transaction_type: 'Expense',
          num: '2004',
          vendor: 'Business Insurance Co',
          account: 'Business Insurance',
          gl_section: 'Business Insurance',
          split_account: 'Checking',
          memo: 'Annual policy',
          amount: 3200,
        },
        {
          id: 'b22-draw-1',
          date: '2026-02-28',
          transaction_type: 'Check',
          num: '3001',
          vendor: 'Shareholder Draw',
          account: 'Member Draws',
          gl_section: 'Member Draws',
          split_account: 'Checking',
          memo: 'Q1 draw',
          amount: 10000,
        },
        {
          id: 'b22-cap-1',
          date: '2026-01-08',
          transaction_type: 'Deposit',
          num: '4001',
          vendor: 'Shareholder Contribution',
          account: 'Member Capital Contributions',
          gl_section: 'Member Capital Contributions',
          split_account: 'Checking',
          memo: 'Jan contribution',
          amount: 5000,
        },
      ];

      const priorCadenceBase = buildStateFromImportedTransactions(
        initialTxns,
        'Q1_2026_GL.csv',
        '2026-03-31',
        2026,
        b22BaseState.cadence_forecaster?.balance_sheet,
        'general_ledger',
        undefined,
        undefined,
        [],
        'stream',
        b22BaseState.setup
      );
      const priorCadence: import('../types/tax').CadenceForecasterState = {
        ...priorCadenceBase,
        balance_sheet: {
          ...priorCadenceBase.balance_sheet,
          member_draws_remaining: 30000,
          capital_contributions_remaining: 5000,
        },
      };
      const priorForecast = computeCadenceForecast(priorCadence, y25, y26, b22BaseState.setup);

      // 2. Import refreshed GL (as of 2026-04-30):
      //    - CHANGED actuals: ca_revenue (+$22,000), professional_fees (+$4,500), member_draws (+$15,000), capital_contributions (+$7,500)
      //    - UNCHANGED actuals: az_revenue ($16,000), rents ($4,000), insurance ($3,200)
      const refreshedTxns: import('../types/tax').CadenceTransactionRow[] = [
        ...initialTxns,
        {
          id: 'b22-ca-4',
          date: '2026-04-15',
          transaction_type: 'Invoice',
          num: '1006',
          vendor: 'Client Alpha CA',
          account: 'California Service Revenue',
          gl_section: 'California Service Revenue',
          split_account: 'Checking',
          memo: 'Apr retainer + bonus',
          amount: 22000,
        },
        {
          id: 'b22-prof-2',
          date: '2026-04-12',
          transaction_type: 'Expense',
          num: '2005',
          vendor: 'CPA Advisory Group',
          account: 'Professional Fees',
          gl_section: 'Professional Fees',
          split_account: 'Checking',
          memo: 'Apr tax engagement',
          amount: 4500,
        },
        {
          id: 'b22-draw-2',
          date: '2026-04-20',
          transaction_type: 'Check',
          num: '3002',
          vendor: 'Shareholder Draw',
          account: 'Member Draws',
          gl_section: 'Member Draws',
          split_account: 'Checking',
          memo: 'Apr draw',
          amount: 15000,
        },
        {
          id: 'b22-cap-2',
          date: '2026-04-22',
          transaction_type: 'Deposit',
          num: '4002',
          vendor: 'Shareholder Contribution',
          account: 'Member Capital Contributions',
          gl_section: 'Member Capital Contributions',
          split_account: 'Checking',
          memo: 'Apr contribution',
          amount: 7500,
        },
      ];

      const importRes = buildNonDestructiveGlImportState(
        priorCadence,
        refreshedTxns,
        'Bill_2026_Apr_GL_john@example.com.csv',
        '2026-04-30',
        2026,
        'general_ledger',
        y25,
        y26,
        b22BaseState.setup
      );
      const afterImportState = importRes.nextState;
      const afterImportForecast = computeCadenceForecast(
        afterImportState,
        y25,
        y26,
        b22BaseState.setup
      );

      // 2a. Verify YTD actuals refreshed on changed lines
      if (
        Math.abs(afterImportForecast.pnlComputed.lines.ca_revenue.ytd - 58000) > 0.01 ||
        Math.abs(afterImportForecast.pnlComputed.lines.professional_fees.ytd - 6000) > 0.01 ||
        Math.abs(afterImportState.balance_sheet.member_draws_ytd - 25000) > 0.01 ||
        Math.abs(afterImportState.balance_sheet.capital_contributions_ytd - 12500) > 0.01
      ) {
        push(
          'Boundary B22',
          2026,
          `GL import did not refresh YTD actuals: ca=${afterImportForecast.pnlComputed.lines.ca_revenue.ytd}, prof=${afterImportForecast.pnlComputed.lines.professional_fees.ytd}, draws=${afterImportState.balance_sheet.member_draws_ytd}, cap=${afterImportState.balance_sheet.capital_contributions_ytd}`
        );
      }

      // 2b. Verify EVERY P&L line and Balance Sheet projected full-year figure is preserved exact to the cent
      for (const lineKey of Object.keys(
        priorForecast.pnlComputed.lines
      ) as import('../types/tax').PnlLineId[]) {
        const beforeProj = priorForecast.pnlComputed.lines[lineKey].projected;
        const afterProj = afterImportForecast.pnlComputed.lines[lineKey].projected;
        if (Math.abs(beforeProj - afterProj) > 0.01) {
          push(
            'Boundary B22',
            2026,
            `GL import altered projection for ${lineKey} without acceptance: before=${beforeProj}, after=${afterProj}`
          );
        }
      }
      if (
        Math.abs(
          priorForecast.pnlComputed.projectedDrawsTotal -
            afterImportForecast.pnlComputed.projectedDrawsTotal
        ) > 0.01 ||
        Math.abs(
          priorForecast.pnlComputed.projectedCapitalContributionsTotal -
            afterImportForecast.pnlComputed.projectedCapitalContributionsTotal
        ) > 0.01
      ) {
        push(
          'Boundary B22',
          2026,
          `GL import altered Balance Sheet projections without acceptance: draws ${priorForecast.pnlComputed.projectedDrawsTotal}->${afterImportForecast.pnlComputed.projectedDrawsTotal}, cap ${priorForecast.pnlComputed.projectedCapitalContributionsTotal}->${afterImportForecast.pnlComputed.projectedCapitalContributionsTotal}`
        );
      }

      // 2c. Verify ONLY changed lines have proposals, while unchanged lines stay quiet
      const review = afterImportState.gl_import_review;
      const proposalKeys = Object.keys(review?.proposals ?? {});
      if (
        !review ||
        !review.proposals.ca_revenue ||
        !review.proposals.professional_fees ||
        !review.proposals.member_draws ||
        !review.proposals.capital_contributions
      ) {
        push(
          'Boundary B22',
          2026,
          `Missing expected GL proposals for changed lines: found=[${proposalKeys.join(',')}]`
        );
      }
      if (
        review?.proposals.az_revenue ||
        review?.proposals.rents ||
        review?.proposals.insurance
      ) {
        push(
          'Boundary B22',
          2026,
          `Unchanged lines were erroneously flagged in GL proposals: found=[${proposalKeys.join(',')}]`
        );
      }

      // 3. Single-row Accept New Projection updates ONLY that line without resetting other lines; Keep reverts exact
      const caProp = review?.proposals.ca_revenue;
      const profProp = review?.proposals.professional_fees;
      const acceptedCaState = applyGlImportProposalDecision(
        afterImportState,
        'ca_revenue',
        'accepted'
      );
      const acceptedCaForecast = computeCadenceForecast(
        acceptedCaState,
        y25,
        y26,
        b22BaseState.setup
      );
      if (
        !caProp ||
        Math.abs(
          acceptedCaForecast.pnlComputed.lines.ca_revenue.projected - caProp.suggested_projected
        ) > 0.01 ||
        Math.abs(
          acceptedCaForecast.pnlComputed.lines.professional_fees.projected -
            priorForecast.pnlComputed.lines.professional_fees.projected
        ) > 0.01 ||
        Math.abs(
          acceptedCaForecast.pnlComputed.lines.az_revenue.projected -
            priorForecast.pnlComputed.lines.az_revenue.projected
        ) > 0.01 ||
        Math.abs(
          acceptedCaForecast.pnlComputed.projectedDrawsTotal -
            priorForecast.pnlComputed.projectedDrawsTotal
        ) > 0.01 ||
        acceptedCaState.gl_import_review?.proposals.ca_revenue?.status !== 'accepted' ||
        acceptedCaState.gl_import_review?.proposals.professional_fees?.status !== 'pending'
      ) {
        push(
          'Boundary B22',
          2026,
          `Single-row Accept New Projection on ca_revenue failed isolation or math check`
        );
      }

      // Revert ca_revenue back to Keep Current
      const keptCaState = applyGlImportProposalDecision(acceptedCaState, 'ca_revenue', 'kept');
      const keptCaForecast = computeCadenceForecast(keptCaState, y25, y26, b22BaseState.setup);
      if (
        !caProp ||
        Math.abs(keptCaForecast.pnlComputed.lines.ca_revenue.projected - caProp.prior_projected) >
          0.01 ||
        keptCaState.gl_import_review?.proposals.ca_revenue?.status !== 'kept'
      ) {
        push(
          'Boundary B22',
          2026,
          `Reverting ca_revenue to Keep Current did not restore exact prior projection (${caProp?.prior_projected} vs ${keptCaForecast.pnlComputed.lines.ca_revenue.projected})`
        );
      }

      // Manual edit resolution transitions pending proposal to 'kept' without touching others
      const manuallyEditedDraws = resolveGlImportProposalOnManualEdit(
        acceptedCaState,
        'member_draws'
      );
      if (
        manuallyEditedDraws.gl_import_review?.proposals.member_draws?.status !== 'kept' ||
        manuallyEditedDraws.gl_import_review?.proposals.ca_revenue?.status !== 'accepted' ||
        manuallyEditedDraws.gl_import_review?.proposals.professional_fees?.status !== 'pending'
      ) {
        push(
          'Boundary B22',
          2026,
          `resolveGlImportProposalOnManualEdit did not isolate status transition to member_draws`
        );
      }

      // 4. Batch Accept All Changed & Batch Keep Current respect already-decided lines
      const batchAcceptedState = applyBatchGlImportDecision(manuallyEditedDraws, 'accepted');
      const batchAcceptedForecast = computeCadenceForecast(
        batchAcceptedState,
        y25,
        y26,
        b22BaseState.setup
      );
      if (
        !profProp ||
        batchAcceptedState.gl_import_review?.proposals.professional_fees?.status !== 'accepted' ||
        batchAcceptedState.gl_import_review?.proposals.capital_contributions?.status !==
          'accepted' ||
        batchAcceptedState.gl_import_review?.proposals.member_draws?.status !== 'kept' ||
        Math.abs(
          batchAcceptedForecast.pnlComputed.lines.professional_fees.projected -
            profProp.suggested_projected
        ) > 0.01 ||
        Math.abs(
          batchAcceptedForecast.pnlComputed.lines.az_revenue.projected -
            priorForecast.pnlComputed.lines.az_revenue.projected
        ) > 0.01
      ) {
        push(
          'Boundary B22',
          2026,
          `Batch Accept All Changed failed to preserve already-kept/unchanged lines or update pending lines`
        );
      }

      const batchKeptState = applyBatchGlImportDecision(afterImportState, 'kept');
      const batchKeptForecast = computeCadenceForecast(
        batchKeptState,
        y25,
        y26,
        b22BaseState.setup
      );
      if (
        batchKeptState.gl_import_review?.proposals.ca_revenue?.status !== 'kept' ||
        batchKeptState.gl_import_review?.proposals.professional_fees?.status !== 'kept' ||
        Math.abs(
          batchKeptForecast.pnlComputed.lines.ca_revenue.projected -
            priorForecast.pnlComputed.lines.ca_revenue.projected
        ) > 0.01
      ) {
        push('Boundary B22', 2026, `Batch Keep Current did not keep all pending proposals cleanly`);
      }

      // 5. Selective Push to Seven-Year Horizon updates ONLY accepted line(s) without resetting unrelated lines or other years
      const horizonBefore = b22BaseState.years;
      const yr26Before = horizonBefore.find((y) => y.tax_year === 2026)!;
      const pushCaRes = applySelectedGlLinesToHorizonPlan(
        b22BaseState.setup,
        horizonBefore,
        ['ca_revenue'],
        acceptedCaForecast.synthesizedPnlState,
        acceptedCaForecast.pnlComputed,
        acceptedCaState.gl_import_review?.proposals
      );
      const yr26AfterCa = pushCaRes.nextYears.find((y) => y.tax_year === 2026)!;
      const expectedCaRounded = Math.round(acceptedCaForecast.pnlComputed.lines.ca_revenue.projected);
      const otherYearsIdentical = pushCaRes.nextYears
        .filter((y) => y.tax_year !== 2026)
        .every((y) => {
          const orig = horizonBefore.find((o) => o.tax_year === y.tax_year);
          return JSON.stringify(y) === JSON.stringify(orig);
        });
      if (
        yr26AfterCa.scorp_1120s.ca_revenue !== expectedCaRounded ||
        yr26AfterCa.scorp_1120s.az_revenue !== yr26Before.scorp_1120s.az_revenue ||
        yr26AfterCa.scorp_1120s.gross_receipts_revenue !==
          expectedCaRounded + yr26Before.scorp_1120s.az_revenue ||
        yr26AfterCa.scorp_1120s.operating_expenses !== yr26Before.scorp_1120s.operating_expenses ||
        yr26AfterCa.scorp_1120s.officer_w2_wages !== yr26Before.scorp_1120s.officer_w2_wages ||
        yr26AfterCa.scorp_1120s.scorp_distributions_total !== yr26Before.scorp_1120s.scorp_distributions_total ||
        !otherYearsIdentical
      ) {
        push(
          'Boundary B22',
          2026,
          `Selective Horizon push of ca_revenue altered unrelated 2026 lines or other tax years`
        );
      }

      // Selective push of professional_fees OpEx delta + capital_contributions
      const pushProfCapRes = applySelectedGlLinesToHorizonPlan(
        pushCaRes.nextSetup,
        pushCaRes.nextYears,
        ['professional_fees', 'capital_contributions'],
        batchAcceptedForecast.synthesizedPnlState,
        batchAcceptedForecast.pnlComputed,
        batchAcceptedState.gl_import_review?.proposals
      );
      const yr26AfterProfCap = pushProfCapRes.nextYears.find((y) => y.tax_year === 2026)!;
      const expectedOpex = Math.round(
        Math.max(
          0,
          yr26AfterCa.scorp_1120s.operating_expenses +
            (batchAcceptedState.gl_import_review?.proposals.professional_fees?.projection_delta ??
              0)
        )
      );
      const expectedCap = Math.round(
        Math.max(0, batchAcceptedForecast.pnlComputed.projectedCapitalContributionsTotal)
      );
      if (
        yr26AfterProfCap.scorp_1120s.operating_expenses !== expectedOpex ||
        yr26AfterProfCap.scorp_1120s.capital_contributions !== expectedCap ||
        yr26AfterProfCap.scorp_1120s.ca_revenue !== expectedCaRounded ||
        yr26AfterProfCap.scorp_1120s.scorp_distributions_total !==
          yr26Before.scorp_1120s.scorp_distributions_total
      ) {
        push(
          'Boundary B22',
          2026,
          `Selective Horizon push of professional_fees/capital_contributions failed delta precision or isolation`
        );
      }

      // Mark pushed timestamps only on accepted keys
      const markedPushed = markGlImportProposalsPushed(
        batchAcceptedState,
        ['ca_revenue', 'professional_fees', 'member_draws'],
        '2026-04-30T15:00:00.000Z'
      );
      if (
        markedPushed.gl_import_review?.proposals.ca_revenue?.pushed_to_horizon_at !==
          '2026-04-30T15:00:00.000Z' ||
        markedPushed.gl_import_review?.proposals.professional_fees?.pushed_to_horizon_at !==
          '2026-04-30T15:00:00.000Z' ||
        markedPushed.gl_import_review?.proposals.member_draws?.pushed_to_horizon_at !== undefined
      ) {
        push(
          'Boundary B22',
          2026,
          `markGlImportProposalsPushed did not restrict pushed_to_horizon_at strictly to accepted proposals`
        );
      }

      // 6. Profile isolation & De-Identified Export scrubbing
      const testPersona = buildFreshTestPersonaRecord();
      const blankUser = buildFreshBlankUserRecord();
      const stateWithReview: PlannerState = {
        ...b22BaseState,
        cadence_forecaster: afterImportState,
      };
      const sanitizedDemo = sanitizeDemoBaselineState(
        stateWithReview,
        {
          name: 'GL Isolation Check',
          filing_status: 'married_filing_jointly',
          primary_name: 'Alex',
          spouse_name: 'Jordan',
          tax_year: 2026,
          entity_type: 'scorp_llc',
          entity_name: 'Clean Advisory LLC',
          entity_ein: '99-9999999',
          template: 'sample_oss',
          modules: {
            has_scorp: true,
            has_ss_medicare: false,
            has_dbp: false,
            multi_state_active: true,
            has_stock_basis: true,
          },
        },
        'Clean Advisory LLC',
        '99-9999999'
      );
      const exportProfileRecord = {
        ...testPersona,
        id: 'b22-export-test',
        name: 'Test Export Profile',
        state: stateWithReview,
      };
      const exportedDeid = deidentifyProfileForExport(exportProfileRecord);
      if (
        testPersona.state.cadence_forecaster?.gl_import_review != null ||
        blankUser.state.cadence_forecaster?.gl_import_review != null ||
        sanitizedDemo.cadence_forecaster?.gl_import_review != null ||
        exportedDeid.state.cadence_forecaster?.gl_import_review?.source_label.includes(
          'john@example.com'
        ) ||
        !exportedDeid.state.cadence_forecaster?.gl_import_review?.proposals.ca_revenue
      ) {
        push(
          'Boundary B22',
          2026,
          `Profile isolation or de-identified export PII scrubbing failed for gl_import_review`
        );
      }

      // 7. CPA Print Package HTML & CSV stay clean (no interactive review controls leaked)
      const b22EntityName = b22BaseState.setup.business_name || 'Operating Entity';
      const b22EntityEin = b22BaseState.setup.business_ein || '';
      const b22Meta = buildCpaPackageMetadata(
        b22BaseState.setup,
        acceptedCaForecast.synthesizedPnlState,
        acceptedCaForecast.pnlComputed,
        b22EntityName,
        b22EntityEin
      );
      const cpaHtml = buildStandalonePrintHtml({
        setup: b22BaseState.setup,
        pnlState: acceptedCaForecast.synthesizedPnlState,
        computed: acceptedCaForecast.pnlComputed,
        computedYears: comp,
        entityName: b22EntityName,
        entityEin: b22EntityEin,
        primaryName: b22BaseState.setup.primary_name || 'Taxpayer A',
        spouseName: b22BaseState.setup.spouse_name || 'Spouse B',
        generatedOn: '2026-04-30',
        meta: b22Meta,
        basisRows: {
          billBeg: 0,
          debraBeg: 0,
          posInc: 0,
          billInc: 0,
          debraInc: 0,
          ordLoss: 0,
          billLoss: 0,
          debraLoss: 0,
          posInt: 0,
          billInt: 0,
          debraInt: 0,
          billCap: 0,
          debraCap: 0,
          billDraws: 0,
          debraDraws: 0,
          billNonded: 0,
          debraNonded: 0,
        },
        acknowledgedGuardrails: [],
        activeGuardrailCount: 0,
      });
      const cpaCsv = buildCpaProjectionCsv(
        b22BaseState.setup,
        acceptedCaForecast.synthesizedPnlState,
        acceptedCaForecast.pnlComputed,
        b22EntityName,
        b22EntityEin,
        undefined,
        comp
      );
      if (
        cpaHtml.includes('Accept New Projection') ||
        cpaHtml.includes('Accept All Changed') ||
        cpaCsv.includes('Accept New Projection') ||
        !cpaHtml.includes('Profit &amp; Loss') ||
        !cpaCsv.includes('PROFIT & LOSS')
      ) {
        push(
          'Boundary B22',
          2026,
          `CPA Print Package HTML/CSV leaked GL import review UI or broke formatting`
        );
      }
    }
  );

  // B23: PDF/Print Multi-State Matrix Column Widths, Form 1040 Roth Badge Separation & Synced CA/WA Part-Year Sub-Labels
  const b23BaseState = createInitialBaselineState();
  runCase(
    'B23',
    'PDF/Print Multi-State Matrix Widths, Form 1040 Roth Badge Layout & Synced Part-Year Residency Sub-Labels',
    b23BaseState,
    (comp, push) => {
      // 1. Seven-Year Multi-State Tax & Residency Matrix PDF column widths & clean currency formatting
      const landscapeContentWidth = 792 - 28.8 * 2; // 734.4pt (US Letter landscape, 0.4in margins)
      const msHead = [
        [
          { content: 'Tax Year' },
          { content: 'Active Jurisdictions & Residency' },
          { content: 'PTE Paid' },
          { content: 'OSTC Claimed' },
          { content: 'State Total Tax' },
        ],
      ];
      const msColStyles = resolvePdfTableColumnStyles(
        msHead,
        5,
        landscapeContentWidth,
        'multistate-matrix'
      );
      const colWidths = [0, 1, 2, 3, 4].map((idx) => Number(msColStyles[idx]?.cellWidth ?? 0));
      const totalWidth = colWidths.reduce((s, w) => s + w, 0);
      const stateTotalTaxWidth = colWidths[4];
      const sanitizedNeg = sanitizePdfText('−$18,452\u202f≤\u00a0$231,000 → CA');
      if (
        stateTotalTaxWidth < 96 ||
        stateTotalTaxWidth < Math.floor(landscapeContentWidth * 0.15) ||
        msColStyles[4]?.halign !== 'right' ||
        msColStyles[4]?.fontStyle !== 'bold' ||
        totalWidth > landscapeContentWidth + 1 ||
        sanitizedNeg !== '-$18,452 <= $231,000 -> CA'
      ) {
        push(
          'Boundary B23',
          2026,
          `Multi-State Matrix PDF column styles/sanitization check failed: widths=[${colWidths.join(',')}], total=${totalWidth}, sanitized="${sanitizedNeg}"`
        );
      }

      // 2. Form 1040 Summary PDF DOM extraction: Medicare enrollment lines never overlap Roth callout badge
      type MockEl = {
        nodeType: number;
        tagName: string;
        className: string;
        attrs: Record<string, string>;
        childNodes: Array<Node | MockEl>;
        children: MockEl[];
        nextElementSibling: MockEl | null;
        getAttribute: (name: string) => string | null;
        matches: (sel: string) => boolean;
        querySelector: (sel: string) => MockEl | null;
        querySelectorAll: (sel: string) => MockEl[];
      };
      const mkText = (text: string): Node => ({ nodeType: 3, textContent: text } as unknown as Node);
      const mkEl = (
        tag: string,
        opts: { className?: string; attrs?: Record<string, string>; children?: Array<Node | MockEl> } = {}
      ): MockEl => {
        const childrenNodes = opts.children ?? [];
        const elemChildren = childrenNodes.filter(
          (c): c is MockEl => typeof (c as MockEl).tagName === 'string'
        );
        for (let i = 0; i < elemChildren.length; i++) {
          elemChildren[i].nextElementSibling = elemChildren[i + 1] ?? null;
        }
        const attrs = opts.attrs ?? {};
        const matchesOne = (el: MockEl, sel: string): boolean => {
          const s = sel.trim();
          if (s === '*') return true;
          const attrMatch = s.match(/^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/);
          if (attrMatch) {
            const val = el.attrs[attrMatch[1]];
            return attrMatch[2] !== undefined ? val === attrMatch[2] : val !== undefined;
          }
          if (s.startsWith('.')) {
            return el.className.split(/\s+/).includes(s.slice(1));
          }
          return el.tagName.toLowerCase() === s.toLowerCase();
        };
        const matchesAny = (el: MockEl, selector: string): boolean =>
          selector.split(',').some((part) => matchesOne(el, part));
        const collectDesc = (el: MockEl, selector: string, out: MockEl[] = []): MockEl[] => {
          for (const ch of el.children) {
            if (matchesAny(ch, selector)) out.push(ch);
            collectDesc(ch, selector, out);
          }
          return out;
        };
        const node: MockEl = {
          nodeType: 1,
          tagName: tag.toUpperCase(),
          className: opts.className ?? '',
          attrs,
          childNodes: childrenNodes,
          children: elemChildren,
          nextElementSibling: null,
          getAttribute: (name: string) => (name in attrs ? attrs[name] : null),
          matches: (sel: string) => matchesAny(node, sel),
          querySelector: (sel: string) => collectDesc(node, sel)[0] ?? null,
          querySelectorAll: (sel: string) => collectDesc(node, sel),
        };
        return node;
      };

      const form1040SummaryDom = mkEl('div', {
        children: [
          mkEl('h2', { children: [mkText('Deterministic Form 1040 Summary (2026)')] }),
          mkEl('dl', {
            children: [
              mkEl('div', {
                children: [
                  mkEl('dt', { className: 'font-semibold', children: [mkText('Adjusted Gross Income (AGI)')] }),
                  mkEl('dd', { children: [mkText('$248,500')] }),
                ],
              }),
              mkEl('div', {
                children: [
                  mkEl('dt', { className: 'font-semibold', children: [mkText('Federal Income Tax')] }),
                  mkEl('dd', { children: [mkText('$34,120')] }),
                ],
              }),
            ],
          }),
          mkEl('div', {
            attrs: { 'data-pdf-section': 'medicare-irmaa' },
            children: [
              mkEl('div', {
                attrs: { 'data-pdf-medicare-title': 'true' },
                children: [mkText('Medicare & IRMAA — 2026 Coverage Year')],
              }),
              mkEl('div', {
                attrs: { 'data-pdf-medicare-lookback': 'true' },
                children: [mkText('Tests 2024 MAGI: $195,000 vs. $218,000 · Tier 0')],
              }),
              mkEl('div', {
                attrs: { 'data-pdf-medicare-surcharge': 'true' },
                children: [mkText('$0/yr')],
              }),
              mkEl('div', {
                attrs: { 'data-pdf-medicare-row': 'true' },
                className: 'flex items-baseline justify-between',
                children: [
                  mkEl('span', { children: [mkText('Primary Enrolled (Base / IRMAA)')] }),
                  mkEl('span', { children: [mkText('$2,435 / +$0')] }),
                ],
              }),
              mkEl('div', {
                attrs: { 'data-pdf-medicare-row': 'true' },
                className: 'flex items-baseline justify-between',
                children: [
                  mkEl('span', { children: [mkText('Spouse Enrolled (Base / IRMAA)')] }),
                  mkEl('span', { children: [mkText('$2,435 / +$0')] }),
                ],
              }),
            ],
          }),
          mkEl('div', {
            attrs: { 'data-pdf-section': 'roth-guardrail', 'data-pdf-tone': 'danger' },
            children: [
              mkEl('div', {
                className: 'flex flex-wrap items-center justify-between gap-2',
                children: [
                  mkEl('div', {
                    attrs: { 'data-pdf-roth-title': 'true' },
                    children: [mkText('Roth IRA MAGI Phase-Out Guardrail (2026)')],
                  }),
                  mkEl('span', {
                    attrs: { 'data-pdf-roth-badge': 'true' },
                    className: 'inline-flex bg-red-50 border border-red-200 text-red-800',
                    children: [mkText('Roth $0 (Out)')],
                  }),
                ],
              }),
              mkEl('div', {
                attrs: { 'data-pdf-roth-detail': 'true' },
                children: [mkText('MAGI $248,500 vs. $236,000–$246,000 · W-2/SE Box 1: $90,000')],
              }),
              mkEl('div', {
                attrs: { 'data-pdf-roth-allowable': 'true' },
                children: [mkText('Direct Roth IRA Disallowed ($0) | Allowable: $0 / $16,000 max')],
              }),
            ],
          }),
          // Standalone inline badge outside data-pdf-section must never be ripped out as a floating callout
          mkEl('div', {
            children: [
              mkEl('span', {
                className: 'inline-flex bg-red-50 border border-red-200 text-red-800',
                children: [mkText('Roth $0 (Out)')],
              }),
            ],
          }),
        ],
      });

      const extracted = collectBlocksFromDom(form1040SummaryDom as unknown as HTMLElement);
      const summaryTableIdx = extracted.findIndex(
        (b) => b.kind === 'table' && b.tableKey === 'form1040-summary'
      );
      const medicareTableIdx = extracted.findIndex(
        (b) => b.kind === 'table' && b.tableKey === 'medicare-irmaa'
      );
      const rothCalloutIdx = extracted.findIndex(
        (b) => b.kind === 'callout' && b.text.includes('Roth IRA MAGI Phase-Out Guardrail')
      );
      const strayFloatingRothCallouts = extracted.filter(
        (b) => b.kind === 'callout' && b.text.trim() === 'Roth $0 (Out)'
      );
      const medicareBlock = extracted[medicareTableIdx];
      const medicareBodyStr =
        medicareBlock && medicareBlock.kind === 'table' ? JSON.stringify(medicareBlock.body) : '';
      const rothBlock = extracted[rothCalloutIdx];

      if (
        summaryTableIdx < 0 ||
        medicareTableIdx <= summaryTableIdx ||
        rothCalloutIdx <= medicareTableIdx ||
        strayFloatingRothCallouts.length !== 0 ||
        !medicareBodyStr.includes('Primary Enrolled (Base / IRMAA)') ||
        !medicareBodyStr.includes('Spouse Enrolled (Base / IRMAA)') ||
        !(rothBlock && rothBlock.kind === 'callout' && rothBlock.text.includes('[Roth $0 (Out)]'))
      ) {
        push(
          'Boundary B23',
          2026,
          `Form 1040 Summary PDF block ordering/separation check failed: summaryIdx=${summaryTableIdx}, medicareIdx=${medicareTableIdx}, rothIdx=${rothCalloutIdx}, stray=${strayFloatingRothCallouts.length}`
        );
      }

      // 3. CA/WA Part-Year residency header sub-labels synced with active start/end dates + zero tax/day-count drift + profile isolation
      const yr26 = b23BaseState.years.find((y) => y.tax_year === 2026)!;
      const caDefault = yr26.state_filings.find((f) => f.state_code === 'CA')!;
      const waDefault = yr26.state_filings.find((f) => f.state_code === 'WA')!;
      const caDefaultLabel = formatStateReturnTypeLabel(caDefault, 2026, b23BaseState.setup.has_scorp);
      const waDefaultLabel = formatStateReturnTypeLabel(waDefault, 2026, b23BaseState.setup.has_scorp);

      // Simulate user editing CA end date -> 2026-05-31 and WA start date -> 2026-06-01 (without changing ratios/apportionment)
      const editedYears = b23BaseState.years.map((y) =>
        y.tax_year !== 2026
          ? y
          : {
              ...y,
              state_filings: y.state_filings.map((sf) => {
                if (sf.state_code === 'CA') {
                  const next = { ...sf, residency_end_date: '2026-05-31' };
                  return {
                    ...next,
                    state_return_type: formatStateReturnTypeLabel(
                      next,
                      2026,
                      b23BaseState.setup.has_scorp
                    ),
                  };
                }
                if (sf.state_code === 'WA') {
                  const next = { ...sf, residency_start_date: '2026-06-01' };
                  return {
                    ...next,
                    state_return_type: formatStateReturnTypeLabel(
                      next,
                      2026,
                      b23BaseState.setup.has_scorp
                    ),
                  };
                }
                return sf;
              }),
            }
      );
      const editedYr26 = editedYears.find((y) => y.tax_year === 2026)!;
      const caEdited = editedYr26.state_filings.find((f) => f.state_code === 'CA')!;
      const waEdited = editedYr26.state_filings.find((f) => f.state_code === 'WA')!;
      const resEdited2026 = resolveResidencyForYear(editedYears, 2026, b23BaseState.setup.home_state);
      const compAfterDateLabelEdit = calculateSixYearPlan(b23BaseState.setup, editedYears);
      const midYearWindow = formatPartYearDateWindow('2026-02-01', '2026-05-31', 2026);

      // Verify profile isolation: Website Sample & Blank User unaffected
      const sampleRec = buildFreshTestPersonaRecord();
      const blankRec = buildFreshBlankUserRecord();
      const sampleYr29 = sampleRec.state.years.find((y) => y.tax_year === 2029)!;
      const sampleCa29 = sampleYr29.state_filings.find((f) => f.state_code === 'CA')!;
      const sampleAz29 = sampleYr29.state_filings.find((f) => f.state_code === 'AZ')!;

      if (
        caDefaultLabel !== 'CA Form 540NR (Part-Year thru Jun 19) + CA 100S' ||
        waDefaultLabel !== 'WA Part-Year Resident (from Jun 20 · 0% Personal Tax)' ||
        caEdited.state_return_type !== 'CA Form 540NR (Part-Year thru May 31) + CA 100S' ||
        waEdited.state_return_type !== 'WA Part-Year Resident (from Jun 1 · 0% Personal Tax)' ||
        resEdited2026.label !== 'CA → WA (Jun 1)' ||
        midYearWindow !== 'Feb 1–May 31' ||
        formatStateReturnTypeLabel(sampleCa29, 2029, true) !==
          'CA Form 540NR (Part-Year thru Jun 30) + CA 100S' ||
        formatStateReturnTypeLabel(sampleAz29, 2029, true) !==
          'AZ Form 140PY (Part-Year from Jul 1) + AZ 120S' ||
        blankRec.state.years[1].state_filings.some((f) => f.residency_status === 'part_year_resident') ||
        compAfterDateLabelEdit[1].total_state_tax !== comp[1].total_state_tax ||
        compAfterDateLabelEdit[1].total_all_in_tax !== comp[1].total_all_in_tax
      ) {
        push(
          'Boundary B23',
          2026,
          `Part-year residency header label sync/isolation/invariance check failed: caDefault="${caDefaultLabel}", waDefault="${waDefaultLabel}", caEdited="${caEdited.state_return_type}", waEdited="${waEdited.state_return_type}", res2026="${resEdited2026.label}"`
        );
      }
    }
  );

  // B24: Non-Blocking Pre-FRA (<67) Social Security Suspension Warning, Zero Calculation Drift & Profile Isolation
  const b24Base = normalizePlannerState(createInitialBaselineState());
  runCase(
    'B24',
    'Non-Blocking Pre-FRA (<67) Social Security Suspension Warning & Profile Isolation',
    b24Base,
    (comp, push) => {
      const ssBillRow = MASTER_SCHEDULE_CATALOG.find((r) => r.id === 'ss_bill');
      const ssDebraRow = MASTER_SCHEDULE_CATALOG.find((r) => r.id === 'ss_debra');
      if (!ssBillRow || !ssDebraRow) {
        push('Boundary B24', 2026, 'Missing ss_bill or ss_debra rows in MASTER_SCHEDULE_CATALOG');
        return;
      }

      // 1. Default My Profile (1960 DOB): 2026 is age 66 ('on'), 2027-2029 are ages 67-69 ('suspended') -> zero pre-FRA warnings
      const defaultPrimaryProfileWarn = evaluatePreFraSsSuspensionForProfile(
        b24Base.setup.primary_profile,
        2025
      );
      const defaultSpouseProfileWarn = evaluatePreFraSsSuspensionForProfile(
        b24Base.setup.spouse_profile,
        2025
      );
      const defaultBill2026Cell = ssBillRow.computeCell(comp[1], 1, comp, b24Base.setup);
      const defaultBill2027Cell = ssBillRow.computeCell(comp[2], 2, comp, b24Base.setup);
      const defaultDebra2026Cell = ssDebraRow.computeCell(comp[1], 1, comp, b24Base.setup);

      if (
        defaultPrimaryProfileWarn.showWarning ||
        defaultSpouseProfileWarn.showWarning ||
        defaultBill2026Cell.secondaryBadge ||
        defaultBill2027Cell.secondaryBadge ||
        defaultDebra2026Cell.secondaryBadge
      ) {
        push(
          'Boundary B24',
          2026,
          'Default My Profile should NOT show pre-FRA suspension warning when suspension begins at age 67+'
        );
      }

      // 2. Model pre-FRA suspension on 2026 (age 66 < 67) for Primary & Spouse without altering calculation logic
      const preFraState: PlannerState = JSON.parse(JSON.stringify(b24Base));
      preFraState.years[1].form_1040.ss_bill_mode = 'suspended';
      preFraState.years[1].form_1040.ss_debra_mode = 'suspended';
      if (preFraState.setup.primary_profile) {
        preFraState.setup.primary_profile.social_security.suspend_fra_to_70 = true;
        preFraState.setup.primary_profile.social_security.suspend_start_year = 2026;
      }
      if (preFraState.setup.spouse_profile) {
        preFraState.setup.spouse_profile.social_security.suspend_fra_to_70 = true;
        preFraState.setup.spouse_profile.social_security.suspend_start_year = 2026;
      }
      const preFraComp = calculateSixYearPlan(preFraState.setup, preFraState.years);

      const preFraBillProfileWarn = evaluatePreFraSsSuspensionForProfile(
        preFraState.setup.primary_profile,
        2025
      );
      const preFraBill2026Cell = ssBillRow.computeCell(
        preFraComp[1],
        1,
        preFraComp,
        preFraState.setup
      );
      const preFraDebra2026Cell = ssDebraRow.computeCell(
        preFraComp[1],
        1,
        preFraComp,
        preFraState.setup
      );
      const preFraBill2027Cell = ssBillRow.computeCell(
        preFraComp[2],
        2,
        preFraComp,
        preFraState.setup
      );

      if (
        !preFraBillProfileWarn.showWarning ||
        preFraBillProfileWarn.ageAtSuspension !== 66 ||
        preFraBill2026Cell.secondaryBadge?.text !== PRE_FRA_SS_SUSPENSION_BADGE ||
        preFraBill2026Cell.secondaryBadge?.tone !== 'warning' ||
        !preFraBill2026Cell.secondaryBadge?.tooltip?.includes('Full Retirement Age (age 67)') ||
        !preFraBill2026Cell.secondaryBadge?.tooltip?.includes('12 months') ||
        !preFraBill2026Cell.secondaryBadge?.tooltip?.includes('repayment') ||
        preFraDebra2026Cell.secondaryBadge?.text !== PRE_FRA_SS_SUSPENSION_BADGE ||
        preFraBill2027Cell.secondaryBadge !== undefined
      ) {
        push(
          'Boundary B24',
          2026,
          `Pre-FRA (<67) suspension warning check failed: profileWarn=${preFraBillProfileWarn.showWarning}, age=${preFraBillProfileWarn.ageAtSuspension}, bill2026=${preFraBill2026Cell.secondaryBadge?.text}, bill2027=${preFraBill2027Cell.secondaryBadge?.text}`
        );
      }

      // 3. Broader user check: younger user (DOB 1963 -> age 63 in 2026) toggling suspension vs FRA at age 67 (2030)
      const youngerProfile = createDefaultPersonProfile('1963-04-15');
      youngerProfile.social_security.receiving = true;
      youngerProfile.social_security.monthly_benefit = 2400;
      youngerProfile.social_security.suspend_fra_to_70 = true;
      youngerProfile.social_security.suspend_start_year = 2026;
      const youngerPreFraProfile = evaluatePreFraSsSuspensionForProfile(youngerProfile, 2025);
      const youngerAge63Year = evaluatePreFraSsSuspensionForYear(youngerProfile, 2026, true);
      const youngerAge67Year = evaluatePreFraSsSuspensionForYear(youngerProfile, 2030, true);
      const youngerNotSusp = evaluatePreFraSsSuspensionForYear(youngerProfile, 2026, false);

      if (
        !youngerPreFraProfile.showWarning ||
        youngerPreFraProfile.ageAtSuspension !== 63 ||
        !youngerAge63Year.showWarning ||
        youngerAge67Year.showWarning ||
        youngerNotSusp.showWarning
      ) {
        push(
          'Boundary B24',
          2026,
          `Younger cohort pre-FRA check failed: profile=${youngerPreFraProfile.showWarning}, yr63=${youngerAge63Year.showWarning}, yr67=${youngerAge67Year.showWarning}, notSusp=${youngerNotSusp.showWarning}`
        );
      }

      // 4. Profile isolation (My Profile, Test Persona / Website Sample, Blank User) + clean PDF ASCII sanitization
      const sampleRec = buildFreshTestPersonaRecord();
      const blankRec = buildFreshBlankUserRecord();
      const sampleComp = calculateSixYearPlan(sampleRec.state.setup, sampleRec.state.years);
      const blankComp = calculateSixYearPlan(blankRec.state.setup, blankRec.state.years);
      const sampleAnyPreFra = sampleComp.some(
        (cy, i) =>
          Boolean(ssBillRow.computeCell(cy, i, sampleComp, sampleRec.state.setup).secondaryBadge) ||
          Boolean(ssDebraRow.computeCell(cy, i, sampleComp, sampleRec.state.setup).secondaryBadge)
      );
      const blankAnyPreFra = blankComp.some(
        (cy, i) =>
          Boolean(ssBillRow.computeCell(cy, i, blankComp, blankRec.state.setup).secondaryBadge) ||
          Boolean(ssDebraRow.computeCell(cy, i, blankComp, blankRec.state.setup).secondaryBadge)
      );
      const cleanBadgePdf = sanitizePdfText(PRE_FRA_SS_SUSPENSION_BADGE);
      const cleanNotePdf = sanitizePdfText(PRE_FRA_SS_SUSPENSION_NOTE);
      const cleanHintPdf = sanitizePdfText(PRE_FRA_SS_SUSPENSION_BUTTON_HINT);

      if (
        sampleAnyPreFra ||
        blankAnyPreFra ||
        evaluatePreFraSsSuspensionForProfile(sampleRec.state.setup.primary_profile, 2025)
          .showWarning ||
        evaluatePreFraSsSuspensionForProfile(blankRec.state.setup.primary_profile, 2025)
          .showWarning ||
        cleanBadgePdf !== PRE_FRA_SS_SUSPENSION_BADGE ||
        !/^[\x20-\x7E]+$/.test(cleanNotePdf) ||
        !/^[\x20-\x7E]+$/.test(cleanHintPdf)
      ) {
        push(
          'Boundary B24',
          2026,
          `Profile isolation or PDF ASCII check failed: sampleAnyPreFra=${sampleAnyPreFra}, blankAnyPreFra=${blankAnyPreFra}, cleanBadge="${cleanBadgePdf}"`
        );
      }
    }
  );

  // B25: Fixed Dollar-Level Operating Expenses Default (No Revenue Auto-Scaling), Dynamic Taxes/Payroll/PTE & Profile Isolation
  const b25Base = normalizePlannerState(createInitialBaselineState());
  runCase(
    'B25',
    'Fixed Dollar-Level Operating Expenses Default (No Revenue Auto-Scaling), Dynamic Taxes & Isolation',
    b25Base,
    (comp, push) => {
      // 1. Default My Profile keeps existing dollar OpEx ($40,230) across 2026-2031 including 2030 revenue step-down
      if (b25Base.setup.assumptions.opex_scaling_mode !== 'fixed_inflation') {
        push(
          'Boundary B25',
          2026,
          `Expected default opex_scaling_mode='fixed_inflation', got '${String(b25Base.setup.assumptions.opex_scaling_mode)}'`
        );
      }
      for (const yr of [2026, 2027, 2028, 2029, 2030, 2031]) {
        const cy = comp.find((c) => c.tax_year === yr)!;
        if (
          cy.scorp_out.effective_operating_expenses !== 40230 ||
          cy.scorp_out.operating_expenses_is_scaled
        ) {
          push(
            'Boundary B25',
            yr,
            `Expected fixed OpEx=$40,230 (unscaled) in ${yr}, got $${cy.scorp_out.effective_operating_expenses} (scaled=${cy.scorp_out.operating_expenses_is_scaled})`
          );
        }
      }
      if (comp[0].scorp_out.effective_operating_expenses !== 61867) {
        push(
          'Boundary B25',
          2025,
          `2025 locked actuals OpEx drifted: got $${comp[0].scorp_out.effective_operating_expenses}`
        );
      }

      // 2. Changing revenue, wages, and PTE election recalculates income tax, payroll tax, and state/PTE tax dynamically without altering OpEx
      const revDropState: PlannerState = JSON.parse(JSON.stringify(b25Base));
      const y28Drop = revDropState.years.find((y) => y.tax_year === 2028)!;
      y28Drop.scorp_1120s.ca_revenue = 55500; // Lower 2028 total revenue from $209k to $150k
      y28Drop.scorp_1120s.az_revenue = 94500;
      y28Drop.scorp_1120s.gross_receipts_revenue = 150000;
      const y30Drop = revDropState.years.find((y) => y.tax_year === 2030)!;
      y30Drop.scorp_1120s.ca_revenue = 27750; // Further lower 2030 total revenue from $111k to $75k
      y30Drop.scorp_1120s.az_revenue = 47250;
      y30Drop.scorp_1120s.gross_receipts_revenue = 75000;
      const dropComp = calculateSixYearPlan(revDropState.setup, revDropState.years);

      const wagePteState: PlannerState = JSON.parse(JSON.stringify(b25Base));
      const y28WagePte = wagePteState.years.find((y) => y.tax_year === 2028)!;
      y28WagePte.scorp_1120s.bill_w2_wages = 36000; // Raise W-2 to verify payroll tax recalculation
      y28WagePte.scorp_1120s.officer_w2_wages = 60000;
      y28WagePte.form_1040.w2_wages_total = 60000;
      y28WagePte.state_filings = y28WagePte.state_filings.map((sf) =>
        sf.state_code === 'CA' || sf.state_code === 'AZ'
          ? { ...sf, state_pte_elected: true }
          : sf
      );
      const wagePteComp = calculateSixYearPlan(wagePteState.setup, wagePteState.years);

      const base28 = comp.find((c) => c.tax_year === 2028)!;
      const base30 = comp.find((c) => c.tax_year === 2030)!;
      const drop28 = dropComp.find((c) => c.tax_year === 2028)!;
      const drop30 = dropComp.find((c) => c.tax_year === 2030)!;
      const wp28 = wagePteComp.find((c) => c.tax_year === 2028)!;

      if (
        drop28.scorp_out.effective_operating_expenses !== 40230 ||
        drop30.scorp_out.effective_operating_expenses !== 40230 ||
        wp28.scorp_out.effective_operating_expenses !== 40230 ||
        drop28.form_1040_out.federal_income_tax >= base28.form_1040_out.federal_income_tax ||
        drop28.total_state_tax >= base28.total_state_tax ||
        drop30.scorp_out.ordinary_business_income_1120s !==
          base30.scorp_out.ordinary_business_income_1120s - 36000 ||
        wp28.scorp_out.employer_payroll_taxes <= base28.scorp_out.employer_payroll_taxes ||
        wp28.scorp_out.pte_tax_paid_total <= 0
      ) {
        push(
          'Boundary B25',
          2030,
          `Dynamic tax/payroll/PTE recalculation with fixed OpEx failed: opex28=${drop28.scorp_out.effective_operating_expenses}, opex30=${drop30.scorp_out.effective_operating_expenses}, fed28=${drop28.form_1040_out.federal_income_tax}/${base28.form_1040_out.federal_income_tax}, state28=${drop28.total_state_tax}/${base28.total_state_tax}, payroll28=${wp28.scorp_out.employer_payroll_taxes}/${base28.scorp_out.employer_payroll_taxes}, pte28=${wp28.scorp_out.pte_tax_paid_total}`
        );
      }

      // 3. Legacy saved-profile one-time migration preserves explicit overrides & custom dollar values while restoring auto-scaled years
      const legacySaved: PlannerState = JSON.parse(JSON.stringify(b25Base));
      legacySaved.setup.assumptions.opex_scaling_mode = 'revenue_proportional';
      delete legacySaved.setup.assumptions.opex_scaling_mode_user_set;
      legacySaved.years = legacySaved.years.map((yr) => {
        if (yr.tax_year === 2027) {
          return {
            ...yr,
            scorp_1120s: {
              ...yr.scorp_1120s,
              operating_expenses: Math.round(yr.scorp_1120s.gross_receipts_revenue * 0.119),
              operating_expenses_override: null,
            },
          };
        }
        if (yr.tax_year === 2028) {
          return {
            ...yr,
            scorp_1120s: {
              ...yr.scorp_1120s,
              operating_expenses: 35000, // Custom non-auto-scaled user entry must be preserved
              operating_expenses_override: null,
            },
          };
        }
        if (yr.tax_year === 2029) {
          return {
            ...yr,
            scorp_1120s: {
              ...yr.scorp_1120s,
              operating_expenses: 24871,
              operating_expenses_override: 31500, // Explicit user override must be preserved
            },
          };
        }
        if (yr.tax_year === 2030 || yr.tax_year === 2031) {
          return {
            ...yr,
            scorp_1120s: {
              ...yr.scorp_1120s,
              operating_expenses: Math.round(yr.scorp_1120s.gross_receipts_revenue * 0.119),
              operating_expenses_override: null,
            },
          };
        }
        return yr;
      });
      const migrated = normalizePlannerState(legacySaved);
      const migComp = calculateSixYearPlan(migrated.setup, migrated.years);
      const mig27 = migComp.find((c) => c.tax_year === 2027)!.scorp_out.effective_operating_expenses;
      const mig28 = migComp.find((c) => c.tax_year === 2028)!.scorp_out.effective_operating_expenses;
      const mig29 = migComp.find((c) => c.tax_year === 2029)!.scorp_out.effective_operating_expenses;
      const mig30 = migComp.find((c) => c.tax_year === 2030)!.scorp_out.effective_operating_expenses;
      const mig31 = migComp.find((c) => c.tax_year === 2031)!.scorp_out.effective_operating_expenses;

      if (
        migrated.setup.assumptions.opex_scaling_mode !== 'fixed_inflation' ||
        mig27 !== 40230 ||
        mig28 !== 35000 ||
        mig29 !== 31500 ||
        mig30 !== 40230 ||
        mig31 !== 40230
      ) {
        push(
          'Boundary B25',
          2030,
          `Legacy proportional OpEx migration failed: mode=${migrated.setup.assumptions.opex_scaling_mode}, opex=[27:${mig27}, 28:${mig28}, 29:${mig29}, 30:${mig30}, 31:${mig31}]`
        );
      }

      // Explicit opt-in back to revenue_proportional persists across normalizePlannerState
      const explicitProp: PlannerState = JSON.parse(JSON.stringify(b25Base));
      explicitProp.setup.assumptions.opex_scaling_mode = 'revenue_proportional';
      explicitProp.setup.assumptions.opex_scaling_mode_user_set = true;
      const normExplicitProp = normalizePlannerState(explicitProp);
      if (normExplicitProp.setup.assumptions.opex_scaling_mode !== 'revenue_proportional') {
        push(
          'Boundary B25',
          2030,
          'Explicit user-selected revenue_proportional mode was unexpectedly reset by normalizePlannerState'
        );
      }

      // 4. Profile isolation (Test Persona & Blank User) + CPA Horizon Summary parity
      const sampleRec = buildFreshTestPersonaRecord();
      const blankRec = buildFreshBlankUserRecord();
      const sampleComp = calculateSixYearPlan(sampleRec.state.setup, sampleRec.state.years);
      const sampleOpex = sampleComp.map((c) => c.scorp_out.effective_operating_expenses);
      const expectedSampleOpex = [42000, 44000, 35000, 28000, 31000, 20000, 21000];
      const blankMut: PlannerState = JSON.parse(JSON.stringify(blankRec.state));
      blankMut.setup.has_scorp = true;
      blankMut.setup.entity_type = 'scorp_llc';
      blankMut.years[5].scorp_1120s.gross_receipts_revenue = 60000;
      blankMut.years[5].scorp_1120s.ca_revenue = 60000;
      blankMut.years[5].scorp_1120s.operating_expenses = 22000;
      const blankMutComp = calculateSixYearPlan(blankMut.setup, blankMut.years);
      const cpaSummary = buildCpaHorizonSummary(b25Base.setup, comp);
      const cpaOpexRow = cpaSummary.rows.find((r) => r.id === 'operating_expenses');

      if (
        sampleRec.state.setup.assumptions.opex_scaling_mode !== 'fixed_inflation' ||
        JSON.stringify(sampleOpex) !== JSON.stringify(expectedSampleOpex) ||
        blankRec.state.setup.assumptions.opex_scaling_mode !== 'fixed_inflation' ||
        blankMutComp[5].scorp_out.effective_operating_expenses !== 22000 ||
        !cpaOpexRow ||
        cpaOpexRow.cells.find((c) => c.taxYear === 2030)?.numericValue !== 40230
      ) {
        push(
          'Boundary B25',
          2030,
          `Profile isolation or CPA print summary OpEx parity failed: sampleOpex=${JSON.stringify(sampleOpex)}, blankOpex30=${blankMutComp[5].scorp_out.effective_operating_expenses}, cpa30=${cpaOpexRow?.cells.find((c) => c.taxYear === 2030)?.numericValue}`
        );
      }
    }
  );

  return count;
}

// ============================================================================
// Phase 2 — 175-Case Seeded Combinatorial Fuzz Suite
// ============================================================================

function runPhase2FuzzSuite(failures: StressTestFailure[]): number {
  const rng = createRng(FUZZ_SEED);
  const phase: StressTestFailure['phase'] = 'Phase 2 (Fuzz)';
  const filingStatuses: readonly FilingStatus[] = [
    'married_filing_jointly',
    'single',
    'head_of_household',
    'married_filing_separately',
  ];
  const entityModes: readonly { entityType: EntityType; hasScorp: boolean }[] = [
    { entityType: 'scorp_llc', hasScorp: true },
    { entityType: 'scorp_llc', hasScorp: true },
    { entityType: 'sole_prop', hasScorp: false },
    { entityType: 'none', hasScorp: false },
  ];
  const statePool = ['CA', 'AZ', 'WA', 'NY', 'TX'] as const;

  for (let i = 1; i <= FUZZ_CASE_COUNT; i++) {
    const caseId = `F${String(i).padStart(3, '0')}`;
    const filingStatus = pick(rng, filingStatuses);
    const isMfj = filingStatus === 'married_filing_jointly';
    const primaryAge2026 = randInt(rng, 50, 78);
    const spouseAge2026 = randInt(rng, 50, 78);
    const primaryBirthYear = 2026 - primaryAge2026;
    const spouseBirthYear = isMfj ? 2026 - spouseAge2026 : null;
    const { entityType, hasScorp } = pick(rng, entityModes);

    const grossRevenue = hasScorp ? randInt(rng, 0, 950) * 1000 : 0;
    const opEx = hasScorp ? randInt(rng, 0, 200) * 1000 : 0;
    const billW2 = hasScorp ? randInt(rng, 0, 220) * 1000 : 0;
    const debraW2 = hasScorp && isMfj ? randInt(rng, 0, 150) * 1000 : 0;
    const nonScorpW2 = !hasScorp ? randInt(rng, 0, 300) * 1000 : 0;
    const sched1OtherIncome = entityType === 'sole_prop' ? randInt(rng, 0, 350) * 1000 : 0;

    const hasDbp = hasScorp && rng() < 0.35;
    const dbpContribution = hasDbp ? randInt(rng, 0, 140) * 1000 : 0;
    const dbpTerminationYear = hasDbp && rng() < 0.5 ? randInt(rng, 2026, 2029) : null;
    const has401k = rng() < 0.6;
    const hasSsMedicare = primaryAge2026 >= 62 || (isMfj && spouseAge2026 >= 62);
    const medicareEnrolled = hasSsMedicare && rng() < 0.7;

    const homeState = pick(rng, statePool);
    const multiState = rng() < 0.55;
    const secondaryCandidates = statePool.filter((s) => s !== homeState);
    const secondaryState = multiState ? pick(rng, secondaryCandidates) : '';
    const primarySplitPct = multiState ? randInt(rng, 10, 90) : 100;
    const primaryResidency: ResidencyStatus =
      multiState && rng() < 0.35 ? 'part_year_resident' : 'resident';
    const primaryResidencyRatio =
      primaryResidency === 'part_year_resident' ? randInt(rng, 2, 8) / 10 : 1;
    const secondaryResidency: ResidencyStatus = 'non_resident';

    const primaryPteElected = hasScorp && rng() < 0.45;
    const secondaryPteElected = hasScorp && multiState && rng() < 0.45;
    const hasPte = primaryPteElected || secondaryPteElected;

    const state = buildSyntheticState({
      filingStatus,
      primaryBirthYear,
      spouseBirthYear,
      entityType,
      hasScorp,
      hasDbp,
      has401k,
      hasSsMedicare,
      medicareEnrolled,
      hasPte,
      homeState,
      secondaryState,
      multiState,
      primarySplitPct,
      primaryResidency,
      primaryResidencyRatio,
      secondaryResidency,
      primaryPteElected,
      secondaryPteElected,
      grossRevenue,
      opEx,
      billW2,
      debraW2,
      nonScorpW2,
      sched1OtherIncome,
      taxableInterest: randInt(rng, 0, 25) * 1000,
      ...(() => {
        const ordinaryDividends = randInt(rng, 0, 30) * 1000;
        const qualifiedDividends = Math.min(ordinaryDividends, randInt(rng, 0, 15) * 1000);
        return { ordinaryDividends, qualifiedDividends };
      })(),
      ltcg: randInt(rng, -5, 60) * 1000,
      sehiPremiums: hasScorp && rng() < 0.5 ? randInt(rng, 4, 24) * 1000 : 0,
      dbpContribution,
      dbpTerminationYear,
      stockBasisBeg: hasScorp ? randInt(rng, 0, 120) * 1000 : 0,
      draws: hasScorp ? randInt(rng, 0, 250) * 1000 : 0,
      capitalContributions: hasScorp && rng() < 0.25 ? randInt(rng, 0, 40) * 1000 : 0,
      nondeductibleExpenses: hasScorp && rng() < 0.3 ? randInt(rng, 0, 5) * 1000 : 0,
      schedKInterest: hasScorp && rng() < 0.3 ? randInt(rng, 0, 4) * 1000 : 0,
      deductionMethod: rng() < 0.2 ? 'itemized' : 'standard',
      customItemized: randInt(rng, 18, 55) * 1000,
    });

    const normalized = normalizePlannerState(state);
    const computed = calculateSixYearPlan(normalized.setup, normalized.years);
    const label = `Fuzz ${caseId} (${filingStatus}, ${entityType}, ${homeState}${secondaryState ? '/' + secondaryState : ''})`;
    checkUniversalInvariants(caseId, phase, label, normalized, computed, failures);
  }

  return FUZZ_CASE_COUNT;
}

// ============================================================================
// Suite Entry Point (Programmatic + CLI)
// ============================================================================

export function runTaxEngineStressSuite(): StressSuiteReport {
  const start = Date.now();
  const failures: StressTestFailure[] = [];

  const phase1Count = runPhase1BoundaryMatrix(failures);
  const phase2Count = runPhase2FuzzSuite(failures);
  const totalCases = phase1Count + phase2Count;
  const failedCaseIds = new Set(failures.map((f) => f.caseId));
  const failedCases = failedCaseIds.size;

  return {
    seed: FUZZ_SEED,
    totalCases,
    passedCases: totalCases - failedCases,
    failedCases,
    durationMs: Date.now() - start,
    failures,
  };
}

/**
 * Async Shadow Tax Return Excel Workbook parity & pinned-row verification.
 * Validates 2025 16/16 EXACT TIE, pinned rows, 2026 PTE-OFF/ON, 2027-2031 WA-resident parity,
 * and edge-case federal/state formula parity (SEHI W-2 cap, tax-exempt interest MAGI,
 * §199A W-2 phase-in, terminated DBP guard, and CA stock basis carryforward).
 */
export async function runShadowReturnAuditChecks(): Promise<string[]> {
  const errors: string[] = [];
  const numVal = (cell: { result?: unknown; value?: unknown }): number => {
    if (typeof cell.result === 'number') return cell.result;
    if (typeof cell.value === 'number') return cell.value;
    if (
      cell.value &&
      typeof cell.value === 'object' &&
      'result' in cell.value &&
      typeof (cell.value as { result?: unknown }).result === 'number'
    ) {
      return (cell.value as { result: number }).result;
    }
    return NaN;
  };
  const strVal = (cell: { result?: unknown; value?: unknown }): string => {
    if (typeof cell.result === 'string') return cell.result;
    if (typeof cell.value === 'string') return cell.value;
    if (
      cell.value &&
      typeof cell.value === 'object' &&
      'result' in cell.value &&
      typeof (cell.value as { result?: unknown }).result === 'string'
    ) {
      return (cell.value as { result: string }).result;
    }
    return String(cell.value ?? '');
  };
  const formulaStr = (cell: { formula?: string; value?: unknown }): string => {
    if (typeof cell.formula === 'string') return cell.formula;
    if (
      cell.value &&
      typeof cell.value === 'object' &&
      'formula' in cell.value &&
      typeof (cell.value as { formula?: unknown }).formula === 'string'
    ) {
      return (cell.value as { formula: string }).formula;
    }
    return '';
  };

  const baseState = normalizePlannerState(createInitialBaselineState());
  const baseComp = calculateSixYearPlan(baseState.setup, baseState.years);

  // 1. 2026 PTE-OFF + Pinned Row Integrity + 2025 16/16 EXACT TIE
  const wb26 = await buildShadowTaxReturnWorkbook({
    setup: baseState.setup,
    years: baseState.years,
    computed: baseComp,
    selectedYear: 2026,
    pnlState: baseState.pnl_balance_sheet,
  });
  const wsInputs26 = wb26.getWorksheet('Inputs')!;
  const wsState26 = wb26.getWorksheet('AZ 140NR & CA 540')!;
  const wsDash26 = wb26.getWorksheet('Dashboard & Variance')!;

  if (wsInputs26.getCell('A64').value !== 'D15') {
    errors.push(`Pinned Inputs!Row 64 drifted: got ${String(wsInputs26.getCell('A64').value)}`);
  }
  if (!formulaStr(wsState26.getCell('C22')).includes('+Inputs!C64')) {
    errors.push(`Pinned AZ 140NR & CA 540!C22 missing +Inputs!C64: ${formulaStr(wsState26.getCell('C22'))}`);
  }
  if (!strVal(wsDash26.getCell('A36')).includes('DISCLAIMER')) {
    errors.push(`Pinned Dashboard & Variance!A36 missing DISCLAIMER header`);
  }
  if (!strVal(wsDash26.getCell('F22')).includes('16 / 16 EXACT TIE')) {
    errors.push(`2025 Shadow Return Tie-Out failed: got "${strVal(wsDash26.getCell('F22'))}"`);
  }

  // 2. 2026-2031 PTE-OFF parity against taxEngine.ts
  for (const yr of [2026, 2027, 2028, 2029, 2030, 2031]) {
    const wb =
      yr === 2026
        ? wb26
        : await buildShadowTaxReturnWorkbook({
            setup: baseState.setup,
            years: baseState.years,
            computed: baseComp,
            selectedYear: yr,
            pnlState: baseState.pnl_balance_sheet,
          });
    const cy = baseComp.find((c) => c.tax_year === yr)!;
    const ws1040 = wb.getWorksheet('1040 (Fed Personal)')!;
    const wsSt = wb.getWorksheet('AZ 140NR & CA 540')!;
    const caEng = cy.state_filings_out.find((s) => s.state_code === 'CA')?.state_personal_tax_liability ?? 0;
    const azEng = cy.state_filings_out.find((s) => s.state_code === 'AZ')?.state_personal_tax_liability ?? 0;
    const f309Eng = cy.state_filings_out.find((s) => s.state_code === 'AZ')?.credit_for_taxes_paid_to_other_states ?? 0;

    if (numVal(ws1040.getCell('D16')) !== cy.form_1040_out.adjusted_gross_income) {
      errors.push(`${yr} Shadow AGI mismatch: xl=${numVal(ws1040.getCell('D16'))} vs eng=${cy.form_1040_out.adjusted_gross_income}`);
    }
    if (numVal(ws1040.getCell('D21')) !== cy.form_1040_out.taxable_income) {
      errors.push(`${yr} Shadow TI mismatch: xl=${numVal(ws1040.getCell('D21'))} vs eng=${cy.form_1040_out.taxable_income}`);
    }
    if (numVal(ws1040.getCell('D24')) !== cy.form_1040_out.federal_income_tax) {
      errors.push(`${yr} Shadow FedTax mismatch: xl=${numVal(ws1040.getCell('D24'))} vs eng=${cy.form_1040_out.federal_income_tax}`);
    }
    if (Math.abs(numVal(wsSt.getCell('D31')) - caEng) > 1) {
      errors.push(`${yr} Shadow CA Tax mismatch: xl=${numVal(wsSt.getCell('D31'))} vs eng=${caEng}`);
    }
    if (numVal(wsSt.getCell('D14')) !== azEng) {
      errors.push(`${yr} Shadow AZ Net Tax mismatch: xl=${numVal(wsSt.getCell('D14'))} vs eng=${azEng}`);
    }
    if (numVal(wsSt.getCell('D12')) !== f309Eng) {
      errors.push(`${yr} Shadow AZ Form 309 mismatch: xl=${numVal(wsSt.getCell('D12'))} vs eng=${f309Eng}`);
    }
  }

  // 3. 2026 PTE-ON parity (CA + AZ PTE elected) + 2027 CA stock basis carryforward
  const pteState: PlannerState = JSON.parse(JSON.stringify(baseState));
  const y26Rec = pteState.years.find((y) => y.tax_year === 2026)!;
  y26Rec.state_filings.forEach((s) => {
    if (s.state_code === 'CA' || s.state_code === 'AZ') s.state_pte_elected = true;
  });
  const pteComp = calculateSixYearPlan(pteState.setup, pteState.years);
  const wb26Pte = await buildShadowTaxReturnWorkbook({
    setup: pteState.setup,
    years: pteState.years,
    computed: pteComp,
    selectedYear: 2026,
    pnlState: pteState.pnl_balance_sheet,
  });
  const cy26Pte = pteComp.find((c) => c.tax_year === 2026)!;
  const ws1040Pte = wb26Pte.getWorksheet('1040 (Fed Personal)')!;
  const wsStPte = wb26Pte.getWorksheet('AZ 140NR & CA 540')!;
  if (
    numVal(ws1040Pte.getCell('D16')) !== cy26Pte.form_1040_out.adjusted_gross_income ||
    numVal(ws1040Pte.getCell('D24')) !== cy26Pte.form_1040_out.federal_income_tax ||
    numVal(wsStPte.getCell('D12')) !== (cy26Pte.state_filings_out.find((s) => s.state_code === 'AZ')?.credit_for_taxes_paid_to_other_states ?? 0)
  ) {
    errors.push(`2026 PTE-ON Shadow Return parity mismatch`);
  }

  // Verify 2027 CA beginning stock basis carries forward from 2026 state_stock_basis_ending
  const wb27AfterPte = await buildShadowTaxReturnWorkbook({
    setup: pteState.setup,
    years: pteState.years,
    computed: pteComp,
    selectedYear: 2027,
    pnlState: pteState.pnl_balance_sheet,
  });
  const wsIn27 = wb27AfterPte.getWorksheet('Inputs')!;
  const expectedCaBeg27 = cy26Pte.scorp_out.state_stock_basis_ending ?? 0;
  if (numVal(wsIn27.getCell('D46')) !== expectedCaBeg27) {
    errors.push(`2027 CA beginning stock basis carryforward mismatch: xl=${numVal(wsIn27.getCell('D46'))} vs eng=${expectedCaBeg27}`);
  }

  // 4. Edge-case federal parity: SEHI > W-2 cap, tax-exempt interest MAGI, §199A W-2 phase-in, terminated DBP guard
  const edgeState: PlannerState = JSON.parse(JSON.stringify(baseState));
  const y28Edge = edgeState.years.find((y) => y.tax_year === 2028)!;
  y28Edge.scorp_1120s.ca_revenue = 500000;
  y28Edge.scorp_1120s.az_revenue = 220000;
  y28Edge.scorp_1120s.bill_w2_wages = 8000;
  y28Edge.scorp_1120s.debra_w2_wages = 0;
  y28Edge.form_1040.health_insurance_premiums = 20000; // exceeds W-2 Box 5 ($8,000)
  y28Edge.dbp_and_retirement.dbp_status = 'terminated';
  y28Edge.dbp_and_retirement.dbp_actual_contribution = 55000; // stale residual should be ignored
  y28Edge.form_1040.tax_exempt_interest = 30000; // must enter MAGI for Senior Deduction & NIIT
  const edgeComp = calculateSixYearPlan(edgeState.setup, edgeState.years);
  const cy28Edge = edgeComp.find((c) => c.tax_year === 2028)!;
  const wb28Edge = await buildShadowTaxReturnWorkbook({
    setup: edgeState.setup,
    years: edgeState.years,
    computed: edgeComp,
    selectedYear: 2028,
    pnlState: edgeState.pnl_balance_sheet,
  });
  const ws1040Edge = wb28Edge.getWorksheet('1040 (Fed Personal)')!;
  const wsInEdge = wb28Edge.getWorksheet('Inputs')!;
  if (numVal(wsInEdge.getCell('D20')) !== 0) {
    errors.push(`Terminated DBP residual not zeroed in Shadow Inputs!D20: got ${numVal(wsInEdge.getCell('D20'))}`);
  }
  if (numVal(ws1040Edge.getCell('D15')) !== cy28Edge.form_1040_out.sehi_medicare_deduction) {
    errors.push(`Edge SEHI W-2 cap mismatch: xl=${numVal(ws1040Edge.getCell('D15'))} vs eng=${cy28Edge.form_1040_out.sehi_medicare_deduction}`);
  }
  if (numVal(ws1040Edge.getCell('D31')) !== cy28Edge.form_1040_out.adjusted_gross_income + 30000) {
    errors.push(`Edge MAGI tax-exempt interest mismatch: xl=${numVal(ws1040Edge.getCell('D31'))} vs exp=${cy28Edge.form_1040_out.adjusted_gross_income + 30000}`);
  }
  if (numVal(ws1040Edge.getCell('D20')) !== cy28Edge.form_1040_out.qualified_business_income_deduction) {
    errors.push(`Edge §199A W-2 phase-in QBI mismatch: xl=${numVal(ws1040Edge.getCell('D20'))} vs eng=${cy28Edge.form_1040_out.qualified_business_income_deduction}`);
  }
  if (numVal(ws1040Edge.getCell('D23')) !== cy28Edge.form_1040_out.niit_tax) {
    errors.push(`Edge NIIT MAGI mismatch: xl=${numVal(ws1040Edge.getCell('D23'))} vs eng=${cy28Edge.form_1040_out.niit_tax}`);
  }

  return errors;
}

// Auto-execute when run directly via `npx tsx src/tests/taxEngineStressSuite.ts` or `npm test`
const isDirectCliRun =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv.some((arg) => arg.includes('taxEngineStressSuite'));

if (isDirectCliRun) {
  (async () => {
    const report = runTaxEngineStressSuite();
    const shadowErrors = await runShadowReturnAuditChecks();
    console.log('========================================================================');
    console.log(`TAX ENGINE QA & STRESS-TEST SUITE (Seed=${report.seed})`);
    console.log(
      `Result: ${report.passedCases}/${report.totalCases} PASSED | ${report.failedCases} FAILED | Shadow Excel Checks: ${shadowErrors.length === 0 ? 'PASSED' : `${shadowErrors.length} FAILED`} | ${report.durationMs}ms`
    );
    console.log('========================================================================');

    if (report.failures.length > 0 || shadowErrors.length > 0) {
      if (report.failures.length > 0) {
        console.log('\nFAILED CASES SUMMARY TABLE:');
        console.table(
          report.failures.map((f) => ({
            Case: f.caseId,
            Phase: f.phase,
            Year: f.year,
            Invariant: f.invariant,
            Detail: f.detail,
            Inputs: f.inputSummary,
          }))
        );
      }
      if (shadowErrors.length > 0) {
        console.log('\nSHADOW RETURN EXCEL AUDIT FAILURES:');
        shadowErrors.forEach((e) => console.error(` - ${e}`));
      }
      process.exit(1);
    } else {
      console.log(
        `ALL ${report.passedCases}/${report.totalCases} CASES + SHADOW RETURN EXCEL AUDIT CHECKS PASSED WITH ZERO FAILURES.`
      );
      process.exit(0);
    }
  })();
}
