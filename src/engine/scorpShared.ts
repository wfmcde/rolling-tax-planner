import type { StateFilingInputs } from '../types/tax';

function round0(n: number): number {
  return Math.round(n);
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export interface PteStateRuleLike {
  pteAvailable?: boolean;
  pteRate: number;
}

export interface ScorpEntityPteTaxInput {
  prePteOrdinaryIncome: number;
  stateFilings: StateFilingInputs[];
  multiStateActive: boolean;
  allowYearPte: boolean;
  getEffectiveApportionment: (stateCode: string, fallback: number) => number;
  stateTaxRules: Record<string, PteStateRuleLike>;
  roundResult?: 'whole' | 'cents';
}

export interface ScorpEntityPteTaxResult {
  pteTaxPaidByState: Record<string, number>;
  pteTaxPaidTotal: number;
  postPteOrdinaryIncome: number;
}

/**
 * Single shared entity-level State Pass-Through Entity (PTE) tax deduction formula
 * used by both Six-Year Horizon (`taxEngine.ts`) and Transaction Cadence / Working P&L
 * (`pnlBalanceSheet.ts`) so Form 1120-S Line 22 / Schedule K-1 Box 1 match identically.
 */
export function computeScorpEntityPteTax(
  input: ScorpEntityPteTaxInput
): ScorpEntityPteTaxResult {
  const {
    prePteOrdinaryIncome,
    stateFilings,
    multiStateActive,
    allowYearPte,
    getEffectiveApportionment,
    stateTaxRules,
    roundResult = 'whole',
  } = input;

  const safeFilings = Array.isArray(stateFilings) ? stateFilings : [];
  const activeStateFilings = multiStateActive ? safeFilings : safeFilings.slice(0, 1);
  const pteTaxPaidByState: Record<string, number> = {};
  let pteTaxPaidTotal = 0;

  if (allowYearPte && prePteOrdinaryIncome > 0) {
    for (const sf of activeStateFilings) {
      const rule = stateTaxRules[sf.state_code];
      if (sf.state_pte_elected && rule?.pteAvailable) {
        const effApp = Math.max(
          0,
          Math.min(1, getEffectiveApportionment(sf.state_code, sf.state_apportionment_factor))
        );
        const apportioned = prePteOrdinaryIncome * effApp;
        const pteAmt = round0(Math.max(0, apportioned * rule.pteRate));
        pteTaxPaidByState[sf.state_code] = pteAmt;
        pteTaxPaidTotal += pteAmt;
      }
    }
  }

  const postPteOrdinaryIncome =
    roundResult === 'cents'
      ? round2(prePteOrdinaryIncome - pteTaxPaidTotal)
      : round0(prePteOrdinaryIncome - pteTaxPaidTotal);

  return {
    pteTaxPaidByState,
    pteTaxPaidTotal,
    postPteOrdinaryIncome,
  };
}

export interface Form7203StockBasisInput {
  beginningBasis: number;
  k1OrdinaryIncome: number;
  schedKInterest: number;
  capitalContributions: number;
  distributions: number;
  nondeductibleExpenses: number;
  roundResult?: 'whole' | 'cents';
}

export interface Form7203StockBasisResult {
  positiveIncome: number;
  positiveSchKInterest: number;
  ordinaryLoss: number;
  stockBasisAdditions: number;
  basisAvailableBeforeDraws: number;
  excessDistributionCapitalGain: number;
  basisAfterDraws: number;
  stockBasisReductions: number;
  endingStockBasis: number;
}

/**
 * Single shared IRC §1367(a) / Form 7203 Shareholder Stock Basis ordering formula
 * used by both Six-Year Horizon (`taxEngine.ts`) and Transaction Cadence / Working P&L
 * (`pnlBalanceSheet.ts`) so ending stock basis and excess distribution capital gain
 * match identically across screens.
 *
 * Ordering:
 * 1. Beginning Basis + Positive K-1 Ordinary Income + Schedule K Interest + Capital Contributions
 * 2. Minus Distributions (excess over available basis = Form 8949 Long-Term Capital Gain)
 * 3. Minus Nondeductible Expenses & Ordinary Losses (floored at $0)
 */
export function computeForm7203StockBasis(
  input: Form7203StockBasisInput
): Form7203StockBasisResult {
  const fmt = input.roundResult === 'cents' ? round2 : round0;

  const beg = Math.max(0, input.beginningBasis || 0);
  const positiveIncome = Math.max(0, input.k1OrdinaryIncome || 0);
  const ordinaryLoss = input.k1OrdinaryIncome < 0 ? Math.abs(input.k1OrdinaryIncome) : 0;
  const positiveSchKInterest = Math.max(0, input.schedKInterest || 0);
  const capContrib = Math.max(0, input.capitalContributions || 0);
  const distributions = Math.max(0, input.distributions || 0);
  const nondeductible = Math.max(0, input.nondeductibleExpenses || 0);

  const stockBasisAdditions = fmt(positiveIncome + positiveSchKInterest + capContrib);
  const basisAvailableBeforeDraws = fmt(beg + stockBasisAdditions);
  const excessDistributionCapitalGain = fmt(
    Math.max(0, distributions - Math.max(0, basisAvailableBeforeDraws))
  );
  const basisAfterDraws = fmt(Math.max(0, basisAvailableBeforeDraws - distributions));
  const stockBasisReductions = fmt(distributions + nondeductible + ordinaryLoss);
  const endingStockBasis = fmt(Math.max(0, basisAfterDraws - nondeductible - ordinaryLoss));

  return {
    positiveIncome: fmt(positiveIncome),
    positiveSchKInterest: fmt(positiveSchKInterest),
    ordinaryLoss: fmt(ordinaryLoss),
    stockBasisAdditions,
    basisAvailableBeforeDraws,
    excessDistributionCapitalGain,
    basisAfterDraws,
    stockBasisReductions,
    endingStockBasis,
  };
}

/**
 * Shared statutory S-Corp employer payroll tax formula (Employer FICA per officer
 * up to the inflation-indexed Social Security wage base + $420 FUTA per paid officer),
 * matching `taxEngine.ts` identically when syncing JSON scenarios into Cadence P&L.
 */
export function computeStatutoryEmployerPayrollTaxes(
  primaryW2: number,
  spouseW2: number,
  taxYear: number,
  inflationRate = 0.025,
  isJoint = true
): number {
  const scale = Math.pow(1 + inflationRate, Math.max(0, taxYear - 2025));
  const ssWageBase = round0(176100 * scale);
  const pW2 = Math.max(0, primaryW2 || 0);
  const sW2 = isJoint ? Math.max(0, spouseW2 || 0) : 0;

  const personFica = (wages: number) => {
    if (wages <= 0) return 0;
    return round0(Math.min(wages, ssWageBase) * 0.062 + wages * 0.0145);
  };
  const futaCount = (pW2 > 0 ? 1 : 0) + (sW2 > 0 ? 1 : 0);
  return round0(personFica(pW2) + personFica(sW2) + futaCount * 420);
}
