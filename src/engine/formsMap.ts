import type {
  ComputedTaxYear,
  FilingFormRequirement,
  FormsCheckItem,
  SetupConfig,
} from '../types/tax';
import { STATE_TAX_RULES } from './taxEngine';

/**
 * Generates the Module 1 §4 / Module 3 §1.4 Filing & Planning Map
 * driven strictly by active setup toggles and six-year computed outputs.
 */
export function buildFilingFormsMap(
  setup: SetupConfig,
  computed: ComputedTaxYear[]
): FilingFormRequirement[] {
  const allYears = computed.map((c) => c.tax_year);
  const forms: FilingFormRequirement[] = [];

  // Core Form 1040
  forms.push({
    form_code: 'Form 1040',
    jurisdiction: 'Federal',
    title: 'U.S. Individual Income Tax Return',
    category: 'Individual',
    due_date: 'April 15 (Oct 15 w/ Form 4868)',
    driven_by: `Filing Status: ${setup.filing_status.replace(/_/g, ' ')}`,
    active_years: allYears,
    notes: 'Core household return aggregating W-2 wages, investment income, Social Security, retirement distributions, and K-1 pass-through items.',
    prepared_by_role: 'cpa',
    prepared_by_label: 'CPA Prepared',
    cpa_scope_note: 'Prepared and filed by CPA as the primary household federal income tax return.',
  });

  // Schedule 1 / Schedule B / Schedule D
  const hasInv = computed.some(
    (c) =>
      c.form_1040_in.taxable_interest > 1500 ||
      c.form_1040_in.ordinary_dividends > 1500
  );
  if (hasInv) {
    forms.push({
      form_code: 'Schedule B',
      jurisdiction: 'Federal',
      title: 'Interest and Ordinary Dividends',
      category: 'Individual',
      due_date: 'Filed with Form 1040',
      driven_by: 'Interest / Dividends > $1,500',
      active_years: allYears,
      notes: 'Required when taxable interest or ordinary dividends exceed $1,500.',
      prepared_by_role: 'cpa',
      prepared_by_label: 'CPA Prepared',
      cpa_scope_note: 'Prepared by CPA and attached to Form 1040 from brokerage 1099-INT/DIV statements.',
    });
  }

  const hasCapGains = computed.some(
    (c) =>
      c.form_1040_in.long_term_capital_gain_loss !== 0 ||
      c.form_1040_in.short_term_capital_gain_loss !== 0 ||
      c.scorp_out.excess_distribution_capital_gain > 0
  );
  if (hasCapGains) {
    forms.push({
      form_code: 'Schedule D / Form 8949',
      jurisdiction: 'Federal',
      title: 'Capital Gains and Losses',
      category: 'Individual',
      due_date: 'Filed with Form 1040',
      driven_by: 'Capital gain/loss or excess S-Corp distribution',
      active_years: allYears,
      notes: 'Tracks short-term and long-term capital gains and preferential 0%/15%/20% rate stacks.',
      prepared_by_role: 'cpa',
      prepared_by_label: 'CPA Prepared',
      cpa_scope_note: 'Prepared by CPA and attached to Form 1040 from 1099-B statements and Form 7203 basis schedules.',
    });
  }

  const hasSchedule1 = computed.some(
    (c) =>
      c.form_1040_out.adjustments_to_income > 0 ||
      c.form_1040_in.schedule_1_other_income !== 0
  );
  if (hasSchedule1) {
    forms.push({
      form_code: 'Schedule 1',
      jurisdiction: 'Federal',
      title: 'Additional Income and Adjustments to Income',
      category: 'Individual',
      due_date: 'Filed with Form 1040',
      driven_by: 'Self-employed / >2% S-Corp health insurance or Schedule 1 adjustments',
      active_years: allYears,
      notes: 'Reports above-the-line adjustments to compute Adjusted Gross Income (AGI).',
      prepared_by_role: 'cpa',
      prepared_by_label: 'CPA Prepared',
      cpa_scope_note: 'Prepared by CPA and attached to Form 1040 (including >2% S-Corp shareholder SEHI adjustment).',
    });
  }

  // S-Corporation Branch
  if (setup.has_scorp) {
    forms.push(
      {
        form_code: 'Form 1120-S',
        jurisdiction: 'Federal',
        title: 'U.S. Income Tax Return for an S Corporation',
        category: 'Entity',
        due_date: 'March 15 (Sept 15 w/ Form 7004)',
        driven_by: 'Entity Type: LLC with S-Corp Designation',
        active_years: allYears,
        notes: 'Reports entity revenue, officer W-2 compensation, payroll taxes, DBP/retirement deductions, PTE tax deductions, and AAA balance.',
        prepared_by_role: 'cpa',
        prepared_by_label: 'CPA Prepared',
        cpa_scope_note: 'Prepared and filed by CPA for the S-Corporation entity return (incorporates TPA-confirmed retirement contribution deduction on Line 17).',
      },
      {
        form_code: 'Schedule K-1 (1120-S) & Schedule E',
        jurisdiction: 'Federal',
        title: "Shareholder's Share of Income, Deductions & Credits",
        category: 'Entity',
        due_date: 'March 15 (K-1) / April 15 (Sch E)',
        driven_by: 'S-Corporation pass-through income',
        active_years: allYears,
        notes: 'Passes ordinary business income and QBI information through to Form 1040 Schedule E.',
        prepared_by_role: 'cpa',
        prepared_by_label: 'CPA Prepared',
        cpa_scope_note: 'Prepared by CPA as part of Form 1120-S and reported on Form 1040 Schedule E.',
      },
      {
        form_code: 'Form 7203',
        jurisdiction: 'Federal',
        title: 'S Corporation Shareholder Stock and Debt Basis Limitations',
        category: 'Entity',
        due_date: 'Filed with Form 1040',
        driven_by: 'Shareholder distributions / basis tracking',
        active_years: allYears,
        notes: 'Mandatory basis rollforward verifying distributions do not exceed stock_basis_ending.',
        prepared_by_role: 'cpa',
        prepared_by_label: 'CPA Prepared',
        cpa_scope_note: 'Prepared by CPA and filed with Form 1040 to document shareholder stock basis rollforward.',
      },
      {
        form_code: 'Form 8995 / 8995-A',
        jurisdiction: 'Federal',
        title: 'Qualified Business Income (Section 199A) Deduction',
        category: 'Entity',
        due_date: 'Filed with Form 1040',
        driven_by: 'S-Corp K-1 Qualified Business Income',
        active_years: allYears,
        notes: 'Calculates 20% QBI deduction subject to taxable income and W-2 wage limitations.',
        prepared_by_role: 'cpa',
        prepared_by_label: 'CPA Prepared',
        cpa_scope_note: 'Prepared by CPA and filed with Form 1040 based on Schedule K-1 Box 17 QBI data.',
      }
    );
  }

  // Defined Benefit Plan Branch
  if (setup.has_dbp) {
    const dbpActiveYears = computed
      .filter((c) => c.dbp_in.dbp_status !== 'terminated')
      .map((c) => c.tax_year);
    const termYears = computed
      .filter((c) => c.dbp_in.dbp_status === 'terminating')
      .map((c) => c.tax_year);

    forms.push({
      form_code: 'Form 5500-EZ / Schedule SB',
      jurisdiction: 'Federal',
      title: 'Annual Return of One-Participant Retirement Plan + Actuarial Certification',
      category: 'Retirement',
      due_date: 'July 31 (Oct 15 w/ Form 5558)',
      driven_by: 'Active Defined Benefit Plan (DBP)',
      active_years: dbpActiveYears.length > 0 ? dbpActiveYears : allYears.slice(0, 1),
      notes: 'Required annually when plan assets exceed $250,000 and in the final termination year regardless of balance. Requires enrolled actuary signature on Schedule SB.',
      prepared_by_role: 'plan_admin_tpa',
      prepared_by_label: 'Plan Administrator / Actuary (TPA)',
      cpa_scope_note:
        'Not CPA Prepared — The TPA and enrolled actuary prepare/file Form 5500-EZ and Schedule SB; CPA does not prepare (uses confirmed contribution deduction for Form 1120-S Line 17).',
    });

    if (termYears.length > 0) {
      const termYearLabel = termYears.join(', ');
      forms.push({
        form_code: 'Form 1099-R (Direct Rollover)',
        jurisdiction: 'Federal',
        title: 'DBP Plan Termination & Direct IRA Rollover Reporting',
        category: 'Retirement',
        due_date: 'January 31 following termination year',
        driven_by: `DBP Target Termination Year (${termYearLabel})`,
        active_years: termYears,
        notes: 'Documents non-taxable direct rollover (Distribution Code G) from terminated DBP into Traditional IRA; requires zero unpaid loan balance.',
        prepared_by_role: 'plan_admin_custodian',
        prepared_by_label: 'Plan Administrator / Custodian',
        cpa_scope_note: `Not CPA Prepared — Plan administrator/custodian issues Form 1099-R (Code G) upon ${termYearLabel} plan termination; CPA only reports the received copy on Form 1040.`,
      });
    }
  }

  // Qualified Plans / Annuities
  if (setup.has_401k_or_ira || setup.has_annuity) {
    forms.push({
      form_code: 'Form 5498 / Form 1099-R',
      jurisdiction: 'Federal',
      title: 'IRA / Qualified Plan Contributions & Distributions',
      category: 'Retirement',
      due_date: 'May 31 (5498) / Jan 31 (1099-R)',
      driven_by: [
        setup.has_401k_or_ira ? '401(k) / IRA active' : '',
        setup.has_annuity ? 'Annuity contract active' : '',
      ]
        .filter(Boolean)
        .join(' · '),
      active_years: allYears,
      notes: 'Tracks qualified deferrals, IRA rollover receipts, and taxable pension/annuity distributions.',
      prepared_by_role: 'custodian_plan_admin',
      prepared_by_label: 'Custodian / Plan Administrator',
      cpa_scope_note:
        'Not CPA Prepared — Custodian/plan administrator issues informational copies to taxpayer and IRS; CPA does not prepare or file.',
    });
  }

  // Multi-State & PTE Filings
  const uniqueStates = new Map<string, { years: number[]; pteYears: number[]; statuses: Set<string> }>();
  for (const c of computed) {
    for (const sf of c.state_filings_out) {
      const existing = uniqueStates.get(sf.state_code) ?? {
        years: [],
        pteYears: [],
        statuses: new Set<string>(),
      };
      existing.years.push(c.tax_year);
      existing.statuses.add(sf.residency_status.replace(/_/g, ' '));
      if (sf.state_pte_elected && sf.state_pte_payment_amount > 0) {
        existing.pteYears.push(c.tax_year);
      }
      uniqueStates.set(sf.state_code, existing);
    }
  }

  for (const [code, info] of uniqueStates.entries()) {
    const rule = STATE_TAX_RULES[code];
    const stateName = rule?.name ?? code;
    if (rule?.mode !== 'none') {
      forms.push({
        form_code: `${code} Personal & ${setup.has_scorp ? 'S-Corp Return' : 'Income Return'}`,
        jurisdiction: stateName,
        title: `${stateName} State Individual (${Array.from(info.statuses).join(' / ')})${
          setup.has_scorp ? ' & S-Corp Return' : ''
        }`,
        category: 'State & PTE',
        due_date: setup.has_scorp ? 'March 15 (Entity) / April 15 (Personal)' : 'April 15',
        driven_by: `State Footprint: ${code}`,
        active_years: info.years,
        notes:
          code === 'CA'
            ? 'Includes California 1.5% S-Corp franchise tax ($800 minimum) and Form 540NR part-year/non-resident sourcing.'
            : code === 'AZ'
            ? 'Includes Arizona 2.5% flat personal income tax and AZ Form 120S entity apportionment.'
            : `State income tax return and multi-state apportionment for ${stateName}.`,
        prepared_by_role: 'cpa',
        prepared_by_label: 'CPA Prepared',
        cpa_scope_note: `Prepared and filed by CPA for ${stateName} state personal${
          setup.has_scorp ? ' and S-Corp entity' : ''
        } returns.`,
      });
    }

    if (info.pteYears.length > 0 && rule?.pteAvailable) {
      forms.push({
        form_code: `${code} PTE Election`,
        jurisdiction: stateName,
        title: `${stateName} Pass-Through Entity Elective Tax`,
        category: 'State & PTE',
        due_date: code === 'CA' ? 'June 15 (Prepayment) / March 15' : 'March 15',
        driven_by: `State PTE Election active (${code})`,
        active_years: info.pteYears,
        notes: `Entity-level tax payment at ${(rule.pteRate * 100).toFixed(2)}% deductible on federal Form 1120-S with corresponding state personal tax credit.`,
        prepared_by_role: 'cpa',
        prepared_by_label: 'CPA Prepared',
        cpa_scope_note: `Prepared and filed by CPA with ${stateName} S-Corp return and corresponding personal PTE credit schedule.`,
      });
    }
  }

  return forms;
}

function formatYearRangeLabel(years: number[]): string {
  if (years.length === 0) return 'All Active Years';
  const sorted = Array.from(new Set(years)).sort((a, b) => a - b);
  if (sorted.length === 1) return String(sorted[0]);
  const isContiguous = sorted.every((yr, idx) => idx === 0 || yr === sorted[idx - 1] + 1);
  return isContiguous ? `${sorted[0]}–${sorted[sorted.length - 1]}` : sorted.join(', ');
}

/**
 * Generates deterministic "Check These Things" verification & acknowledgment items
 * for the IRS Forms Map screen based on active profile setup & six-year projections.
 * Items start unacknowledged (unchecked) until explicitly reviewed by the user.
 */
export function buildFormsVerificationChecklist(
  setup: SetupConfig,
  computed: ComputedTaxYear[]
): FormsCheckItem[] {
  const items: FormsCheckItem[] = [];
  const allYears = computed.map((c) => c.tax_year);
  const windowLabel = formatYearRangeLabel(allYears);

  // Collect active state footprint across setup & computed six-year filings
  const activeStateSet = new Set<string>();
  const azPteYears: number[] = [];
  const partYearTransitions: Array<{ year: number; code: string }> = [];

  if (setup.home_state?.trim()) activeStateSet.add(setup.home_state.trim().toUpperCase());
  if (setup.secondary_state?.trim()) activeStateSet.add(setup.secondary_state.trim().toUpperCase());
  for (const st of setup.state_revenue_apportionment?.states ?? []) {
    if (st?.trim()) activeStateSet.add(st.trim().toUpperCase());
  }
  for (const c of computed) {
    for (const sf of c.state_filings_out) {
      const code = sf.state_code.trim().toUpperCase();
      if (!code) continue;
      activeStateSet.add(code);
      if (code === 'AZ' && sf.state_pte_elected) {
        azPteYears.push(c.tax_year);
      }
      if (sf.residency_status === 'part_year_resident') {
        partYearTransitions.push({ year: c.tax_year, code });
      }
    }
  }
  const activeStates = Array.from(activeStateSet);

  // 1. AZ PTE Rate Verification (2.98% statutory entity rate vs. 2.5% personal flat rate)
  const hasAzFootprint = activeStateSet.has('AZ');
  if (setup.has_scorp && hasAzFootprint) {
    const azTargetYears =
      azPteYears.length > 0 ? formatYearRangeLabel(azPteYears) : windowLabel;
    items.push({
      id: 'az_pte_rate_verify',
      title: 'Arizona PTE Election Rate (2.98% Entity Tax vs. 2.50% Individual Rate)',
      category: 'State & PTE',
      severity: 'warning',
      form_ref: 'AZ Form 120S-PTE / Form 140NR',
      target_years: azTargetYears,
      details:
        'Arizona Pass-Through Entity elective tax is statutorily 2.98% of AZ-sourced S-Corp K-1 income, whereas the Arizona flat individual income tax rate is 2.50% (+0.48% spread). Confirm AZ Form 120S PTE election timing, quarterly estimated payment safe-harbor vouchers (Form 120ES), and AZ personal tax credit utilization/carryforward (up to 5 years; non-refundable) with your CPA.',
      action_hint:
        'Verify AZ PTE election box on Form 120S, confirm 2.98% payment funding before year-end, and confirm 0.48% excess AZ credit handling.',
    });
  }

  // 2. Form 5500-EZ / Form 5558 Extension & DBP Termination Timing
  if (setup.has_dbp) {
    const dbpActiveYears = computed
      .filter((c) => c.dbp_in.dbp_status !== 'terminated')
      .map((c) => c.tax_year);
    const termYear =
      setup.dbp_planned_termination_year ??
      computed.find((c) => c.dbp_in.dbp_status === 'terminating')?.tax_year ??
      null;
    const termLabel = termYear ? String(termYear) : 'planned exit year';
    items.push({
      id: 'form_5500ez_dbp_termination',
      title: termYear
        ? `Form 5500-EZ / Form 5558 Extension & ${termYear} DBP Termination Timing`
        : 'Form 5500-EZ / Form 5558 Extension & DBP Actuarial Certification',
      category: 'Retirement',
      severity: 'warning',
      form_ref: 'Form 5500-EZ / Form 5558 / Schedule SB',
      target_years: formatYearRangeLabel(dbpActiveYears.length > 0 ? dbpActiveYears : allYears),
      details: termYear
        ? `Annual Form 5500-EZ + Enrolled Actuary Schedule SB is due July 31 (Oct 15 with Form 5558 extension) whenever trust assets exceed $250,000. For the ${termLabel} plan termination year, a FINAL Form 5500-EZ is mandatory regardless of ending asset balance (due 7 months after final asset distribution) and requires a formal board resolution, notice to participants, and final actuarial valuation before trust liquidation.`
        : 'Annual Form 5500-EZ + Enrolled Actuary Schedule SB is due July 31 (Oct 15 with Form 5558 extension) whenever plan assets exceed $250,000. Confirm timely actuary sign-off and contribution funding by the extended Form 1120-S deadline (IRC §404(a)(6)).',
      action_hint: termYear
        ? `Confirm actuary Schedule SB engagement, Form 5558 extension filing if needed, and ${termYear} termination resolution / distribution timeline.`
        : 'Confirm annual actuary Schedule SB sign-off and Form 5558 extension filing prior to July 31.',
    });
  }

  // 3. Multi-State Residency & Revenue Sourcing Alignment (e.g., CA / AZ / WA)
  if (activeStates.length > 1 || setup.multi_state_active) {
    const statesSlash = activeStates.join(' / ');
    const transitionYears = Array.from(new Set(partYearTransitions.map((t) => t.year))).sort(
      (a, b) => a - b
    );
    const hasCaAzWa =
      activeStateSet.has('CA') && activeStateSet.has('AZ') && activeStateSet.has('WA');
    const transitionClause =
      transitionYears.length > 0
        ? ` Part-year residency transition detected in ${transitionYears.join(', ')}—verify exact move date, day-count logs, and pre- vs. post-move income cutoffs.`
        : '';

    items.push({
      id: 'state_residency_sourcing',
      title: `${statesSlash} State Residency & S-Corp Revenue Sourcing Alignment`,
      category: 'State & PTE',
      severity: 'warning',
      form_ref: hasCaAzWa
        ? 'CA 540NR / AZ 140NR / WA Domicile'
        : `${statesSlash} State Returns & K-1 Apportionment`,
      target_years: windowLabel,
      details: hasCaAzWa
        ? `Verify CA, AZ, and WA residency status boundaries align with S-Corp market-based revenue sourcing (CA Form 100S / 540NR, AZ Form 120S / 140NR, and WA 0% personal income tax domicile records).${transitionClause} Confirm state K-1 apportionment splits match actual client delivery locations and that CA FTB non-resident sourcing rules are documented.`
        : `Verify ${statesSlash} residency classifications, part-year return dates, and S-Corp revenue apportionment splits match actual client delivery locations, state K-1 schedules, and domicile documentation.${transitionClause}`,
      action_hint:
        'Reconcile residency dates, domicile proofs (driver license, voter registration, day counts), and state-by-state S-Corp revenue sourcing before filing.',
    });
  }

  // 4. DBP Termination Rollover — Form 1099-R & Form 5498 Checks
  if (setup.has_dbp || setup.has_401k_or_ira) {
    const termYear =
      setup.has_dbp
        ? setup.dbp_planned_termination_year ??
          computed.find((c) => c.dbp_in.dbp_status === 'terminating')?.tax_year ??
          null
        : null;
    if (setup.has_dbp) {
      const yearText = termYear ? String(termYear) : 'Termination Year';
      const nextYearText = termYear ? String(termYear + 1) : 'following year';
      items.push({
        id: 'rollover_1099r_5498',
        title: `${yearText} Form 1099-R & Form 5498 Direct Rollover Verification`,
        category: 'Retirement',
        severity: 'warning',
        form_ref: 'Form 1099-R (Code G) / Form 5498',
        target_years: termYear ? `${termYear} (${termYear + 1} filing)` : windowLabel,
        details: `Upon ${yearText} DBP plan termination, verify assets transfer via direct trustee-to-trustee rollover into a Traditional IRA with zero unpaid plan loans. Confirm the DBP custodian issues Form 1099-R (due Jan 31, ${nextYearText}) reporting Distribution Code G in Box 7 and $0 taxable amount in Box 2a, and the receiving IRA custodian issues matching Form 5498 (due May 31, ${nextYearText}, Box 2 Rollover Contributions).`,
        action_hint:
          'Verify Box 7 = Code G, Box 2a = $0 on Form 1099-R, and match Box 2 rollover receipt on Form 5498 so IRS automated matching does not flag a taxable distribution.',
      });
    } else {
      items.push({
        id: 'rollover_1099r_5498',
        title: 'Form 1099-R & Form 5498 Qualified Plan / IRA Reporting Check',
        category: 'Retirement',
        severity: 'warning',
        form_ref: 'Form 1099-R / Form 5498',
        target_years: windowLabel,
        details:
          'Verify all 401(k)/IRA contributions, Roth conversions, RMDs, or direct rollovers are accurately reflected on custodian Form 1099-R (due Jan 31) and Form 5498 (due May 31) with accurate distribution codes and taxable amounts.',
        action_hint:
          'Cross-check custodian 1099-R Box 7 codes and Form 5498 Box 1/2 totals against Form 1040 lines 4a–5b.',
      });
    }
  }

  // Fallback for minimal / Blank User / 1040-only profiles so screen never appears 100% auto-complete
  if (items.length === 0) {
    items.push({
      id: 'core_1040_filing_check',
      title: 'Form 1040 Filing Status, Withholding & Estimated Tax Safe Harbor Check',
      category: 'Individual',
      severity: 'warning',
      form_ref: 'Form 1040 / Form 2210',
      target_years: windowLabel,
      details:
        'Confirm filing status, W-2/1099 income statements, federal/state withholding totals, and quarterly estimated tax payments meet prior-year safe harbor thresholds (100% or 110% of prior-year tax) before finalizing returns.',
      action_hint:
        'Reconcile all W-2, 1099-INT/DIV/B, and estimated payment receipts against Form 1040 totals.',
    });
  }

  return items;
}
