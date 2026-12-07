import type {
  FilingStatus,
  Form1040Outputs,
  PersonMedicareConfig,
  PersonProfile,
  PersonSocialSecurityConfig,
  SetupConfig,
} from '../types/tax';
import { formatCompactCurrency, formatCurrency } from './format';

export const DEFAULT_SS_COLA_2027_RATE = 0.036; // 3.6% confirmed statutory 2027 SSA COLA
export const DEFAULT_SS_COLA_FORWARD_RATE = 0.026; // 2.6% forward SSA COLA for 2028–2031+

export interface ParsedDob {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
}

export interface FraInfo {
  years: number;
  months: number;
  fraDate: string; // YYYY-MM-DD
  fraYear: number;
  label: string; // e.g., "67 yrs" or "66 yrs 10 mos"
}

export const MONTH_SHORT_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

export const MONTH_LONG_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

export function getPersonBirthMonth(
  profile: PersonProfile | undefined,
  fallbackMonth = 1
): number {
  if (
    typeof profile?.birth_month === 'number' &&
    Number.isFinite(profile.birth_month) &&
    profile.birth_month >= 1 &&
    profile.birth_month <= 12
  ) {
    return Math.round(profile.birth_month);
  }
  const parsed = parseBirthDate(profile?.birth_date);
  if (parsed) {
    return parsed.month;
  }
  return Math.min(12, Math.max(1, Math.round(fallbackMonth)));
}

export function updateProfileBirthMonth(
  profile: PersonProfile,
  birthMonth: number,
  fallbackYear = 1970
): PersonProfile {
  const safeMonth = Math.min(12, Math.max(1, Math.round(birthMonth)));
  const parsed = parseBirthDate(profile.birth_date);
  const year = parsed?.year ?? fallbackYear;
  const maxDay = new Date(Date.UTC(year, safeMonth, 0)).getUTCDate();
  const day = Math.min(parsed?.day ?? 1, maxDay);
  const nextBirthDate = `${year}-${String(safeMonth).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return {
    ...profile,
    birth_date: nextBirthDate,
    birth_month: safeMonth,
  };
}

export function formatDrcPercent(suspendedMonths: number): string {
  const pct = (Math.max(0, suspendedMonths) * 2) / 3;
  if (Math.abs(pct - Math.round(pct)) < 0.05) {
    return String(Math.round(pct));
  }
  return pct.toFixed(1);
}

export function formatColaRatePct(rate: number): string {
  const pct = Math.max(0, rate) * 100;
  return `${Number(pct.toFixed(2))}%`;
}

export function getSsCola2027Rate(setup?: SetupConfig): number {
  const raw = setup?.assumptions?.ss_cola_2027_rate;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    return raw;
  }
  return DEFAULT_SS_COLA_2027_RATE;
}

export function getSsColaForwardRate(setup?: SetupConfig): number {
  const raw = setup?.assumptions?.ss_cola_rate;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    return raw;
  }
  return DEFAULT_SS_COLA_FORWARD_RATE;
}

export function getSsColaRateForYear(
  taxYear: number,
  setup?: SetupConfig,
  overrideForwardRate?: number,
  override2027Rate?: number
): number {
  if (taxYear === 2027) {
    if (typeof override2027Rate === 'number' && Number.isFinite(override2027Rate) && override2027Rate >= 0) {
      return override2027Rate;
    }
    return getSsCola2027Rate(setup);
  }
  if (typeof overrideForwardRate === 'number' && Number.isFinite(overrideForwardRate) && overrideForwardRate >= 0) {
    return overrideForwardRate;
  }
  return getSsColaForwardRate(setup);
}

export interface CumulativeSsColaResult {
  factor: number;
  annualRate: number;
  annualPctLabel: string;
  steps: Array<{ year: number; rate: number }>;
  shortDescription: string;
}

/**
 * Compounds annual SSA COLA from setupBaseYear (e.g. 2026) through taxYear,
 * applying the confirmed statutory 2027 COLA (default 3.6%) for 2027 and the
 * forward COLA rate (default 2.6%) for 2028+. COLAs apply during voluntary
 * suspension as well as active claiming per SSA rules.
 */
export function computeCumulativeSsCola(
  setupBaseYear: number,
  taxYear: number,
  setup?: SetupConfig,
  overrideForwardRate?: number,
  override2027Rate?: number
): CumulativeSsColaResult {
  if (taxYear <= setupBaseYear) {
    return {
      factor: 1,
      annualRate: 0,
      annualPctLabel: '0%',
      steps: [],
      shortDescription: 'Base yr (0% COLA)',
    };
  }

  let factor = 1;
  const steps: Array<{ year: number; rate: number }> = [];
  for (let y = setupBaseYear + 1; y <= taxYear; y++) {
    const rate = getSsColaRateForYear(y, setup, overrideForwardRate, override2027Rate);
    factor *= 1 + rate;
    steps.push({ year: y, rate });
  }

  const annualRate = steps[steps.length - 1]?.rate ?? 0;
  const annualPctLabel = formatColaRatePct(annualRate);

  const has2027 = steps.some((s) => s.year === 2027);
  const non2027Steps = steps.filter((s) => s.year !== 2027);
  const parts: string[] = [];
  if (has2027) {
    const r27 = steps.find((s) => s.year === 2027)!.rate;
    parts.push(`+${formatColaRatePct(r27)} '27`);
  }
  if (non2027Steps.length === 1) {
    const s = non2027Steps[0];
    parts.push(`+${formatColaRatePct(s.rate)} '${String(s.year).slice(-2)}`);
  } else if (non2027Steps.length > 1) {
    const first = non2027Steps[0];
    const last = non2027Steps[non2027Steps.length - 1];
    parts.push(
      `+${formatColaRatePct(first.rate)} '${String(first.year).slice(-2)}–'${String(last.year).slice(-2)}`
    );
  }

  return {
    factor,
    annualRate,
    annualPctLabel,
    steps,
    shortDescription: parts.join(', '),
  };
}

export function parseBirthDate(dob: string | null | undefined): ParsedDob | null {
  if (!dob || typeof dob !== 'string') return null;
  const trimmed = dob.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  return { year, month, day };
}

/**
 * IRS tax-year age: age attained by December 31 of the tax year.
 */
export function getAgeInTaxYear(
  dob: string | null | undefined,
  taxYear: number,
  fallbackBirthYear?: number | null
): number | null {
  const parsed = parseBirthDate(dob);
  if (parsed) {
    return taxYear - parsed.year;
  }
  if (typeof fallbackBirthYear === 'number' && Number.isFinite(fallbackBirthYear)) {
    return taxYear - fallbackBirthYear;
  }
  return null;
}

/**
 * Official SSA Full Retirement Age (FRA) calculation from Date of Birth.
 */
export function calculateFraInfo(dob: string | null | undefined): FraInfo | null {
  const parsed = parseBirthDate(dob);
  if (!parsed) return null;

  let years = 67;
  let months = 0;

  if (parsed.year <= 1937) {
    years = 65;
    months = 0;
  } else if (parsed.year <= 1942) {
    years = 65;
    months = (parsed.year - 1937) * 2;
  } else if (parsed.year <= 1954) {
    years = 66;
    months = 0;
  } else if (parsed.year <= 1959) {
    years = 66;
    months = (parsed.year - 1954) * 2;
  } else {
    years = 67;
    months = 0;
  }

  const totalMonths = parsed.month - 1 + months;
  const fraYear = parsed.year + years + Math.floor(totalMonths / 12);
  const fraMonth = (totalMonths % 12) + 1;
  const maxDayInMonth = new Date(Date.UTC(fraYear, fraMonth, 0)).getUTCDate();
  const fraDay = Math.min(parsed.day, maxDayInMonth);

  const mm = String(fraMonth).padStart(2, '0');
  const dd = String(fraDay).padStart(2, '0');
  const fraDate = `${fraYear}-${mm}-${dd}`;
  const label = months > 0 ? `${years} yrs ${months} mos` : `${years} yrs`;

  return { years, months, fraDate, fraYear, label };
}

export function formatReadableDate(isoDate: string): string {
  const parsed = parseBirthDate(isoDate);
  if (!parsed) return isoDate;
  const dt = new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day));
  return dt.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export interface IndividualSocialSecurityYearResult {
  annualGross: number;
  status: string;
  drcMultiplier: number;
}

/**
 * Computes one individual's annual gross Social Security benefit for a given taxYear,
 * respecting independent claiming, voluntary suspension (FRA to age 70), and +8%/yr DRC credits.
 */
export function computeIndividualSocialSecurityForYear(
  profile: PersonProfile,
  taxYear: number,
  anchorYear: number,
  inflationRate: number,
  cola2027Rate: number = DEFAULT_SS_COLA_2027_RATE
): IndividualSocialSecurityYearResult {
  const ss: PersonSocialSecurityConfig = profile.social_security;
  if (!ss.receiving) {
    return { annualGross: 0, status: 'Not receiving', drcMultiplier: 1 };
  }

  const monthly = ss.monthly_benefit;
  if (monthly === null || !Number.isFinite(monthly) || monthly <= 0) {
    return { annualGross: 0, status: 'Benefit amount pending', drcMultiplier: 1 };
  }

  const baseAnnual = monthly * 12;
  const colaFactor = computeCumulativeSsCola(
    anchorYear,
    taxYear,
    undefined,
    inflationRate,
    cola2027Rate
  ).factor;

  if (!ss.suspend_fra_to_70) {
    return {
      annualGross: Math.round(baseAnnual * colaFactor),
      status: 'Active claiming',
      drcMultiplier: 1,
    };
  }

  const parsedDob = parseBirthDate(profile.birth_date);
  const fra = calculateFraInfo(profile.birth_date);
  const birthMonth = getPersonBirthMonth(profile, 5);
  const birthMonthShort = MONTH_SHORT_NAMES[birthMonth - 1];
  const resumeAge = Math.min(70, Math.max(68, ss.resume_age || 70));

  const effectiveSuspendStart =
    ss.suspend_start_year ?? (fra ? fra.fraYear : anchorYear + 1);
  const effectiveResumeYear = parsedDob
    ? parsedDob.year + resumeAge
    : effectiveSuspendStart + Math.max(1, resumeAge - 67);

  if (taxYear < effectiveSuspendStart) {
    return {
      annualGross: Math.round(baseAnnual * colaFactor),
      status: 'Active (pre-suspension)',
      drcMultiplier: 1,
    };
  }

  if (taxYear === effectiveSuspendStart && fra && taxYear === fra.fraYear) {
    const paidMonths = birthMonth - 1;
    return {
      annualGross: paidMonths > 0 ? Math.round(baseAnnual * colaFactor * (paidMonths / 12)) : 0,
      status:
        paidMonths > 0
          ? `${paidMonths} mos (Susp ${birthMonthShort})`
          : `Suspended (Susp ${birthMonthShort} · +8%/yr)`,
      drcMultiplier: 1,
    };
  }

  if (taxYear < effectiveResumeYear) {
    return {
      annualGross: 0,
      status: 'Suspended (+8%/yr DRC)',
      drcMultiplier: 1,
    };
  }

  const fullYearsBetween = Math.max(0, effectiveResumeYear - effectiveSuspendStart);
  const suspendedMonths = Math.min(36, fullYearsBetween * 12);
  const drcMultiplier = 1 + suspendedMonths * (0.08 / 12);
  const drcPctStr = formatDrcPercent(suspendedMonths);

  if (taxYear === effectiveResumeYear && resumeAge === 70) {
    const paidMonths = 13 - birthMonth;
    return {
      annualGross: Math.round(baseAnnual * colaFactor * drcMultiplier * (paidMonths / 12)),
      status: `${paidMonths} mos (+${drcPctStr}% DRC · Age 70)`,
      drcMultiplier,
    };
  }

  return {
    annualGross: Math.round(baseAnnual * colaFactor * drcMultiplier),
    status: `Resumed (+${drcPctStr}% DRC)`,
    drcMultiplier,
  };
}

export function sumEnteredMedicareMonthly(med: PersonMedicareConfig): number {
  if (!med.enrolled) return 0;
  return (
    (med.part_a_monthly ?? 0) +
    (med.part_b_monthly ?? 0) +
    (med.part_d_monthly ?? 0) +
    (med.medigap_plan_g_monthly ?? 0)
  );
}

export function createDefaultPersonProfile(birthDate: string): PersonProfile {
  const parsed = parseBirthDate(birthDate);
  return {
    birth_date: birthDate,
    birth_month: parsed?.month,
    social_security: {
      receiving: false,
      monthly_benefit: null,
      suspend_fra_to_70: false,
      suspend_start_year: null,
      resume_age: 70,
    },
    medicare: {
      enrolled: false,
      part_a_monthly: null,
      part_b_monthly: null,
      part_d_monthly: null,
      medigap_plan_g_monthly: null,
    },
  };
}

export interface MarginalBracketDisplaySummary {
  badgeText: string;
  badgeTone: 'neutral' | 'warning';
  detailTooltip: string;
  form1040SubLabel: string;
}

/**
 * Shared marginal federal ordinary bracket formatter used across HorizonView,
 * Form1040View, hover tooltips, and CPA / Screen PDF exports so every view
 * displays the identical active marginal rate and exact dollar slice sitting
 * inside that ordinary tax bracket.
 */
export function formatMarginalBracketSummary(
  taxYear: number,
  filingStatus: FilingStatus,
  out: Pick<
    Form1040Outputs,
    | 'taxable_income'
    | 'ordinary_taxable_income'
    | 'preferential_income'
    | 'marginal_tax_rate'
    | 'marginal_bracket_floor'
    | 'marginal_bracket_ceiling'
    | 'marginal_bracket_income_in_band'
    | 'next_bracket_headroom'
    | 'next_bracket_rate'
  >
): MarginalBracketDisplaySummary {
  const statusShort =
    filingStatus === 'married_filing_jointly'
      ? 'MFJ'
      : filingStatus === 'head_of_household'
      ? 'HOH'
      : filingStatus === 'married_filing_separately'
      ? 'MFS'
      : 'Single';

  if (out.taxable_income <= 0) {
    const room10 =
      out.marginal_bracket_ceiling !== null
        ? ` (${formatCurrency(out.marginal_bracket_ceiling)} room in 10% bracket)`
        : '';
    return {
      badgeText: '0% ($0 tax)',
      badgeTone: 'neutral',
      detailTooltip: `${taxYear} ${statusShort}: $0 taxable income · 0% marginal rate${room10}.`,
      form1040SubLabel: `0% ($0 taxable)`,
    };
  }

  if (out.ordinary_taxable_income <= 0) {
    return {
      badgeText: '0% ord · Pref',
      badgeTone: 'neutral',
      detailTooltip: `${taxYear} ${statusShort}: $0 ordinary taxable income · ${formatCurrency(out.preferential_income)} preferential LTCG / Qualified Dividends taxed on capital gains schedule.`,
      form1040SubLabel: `0% ordinary · ${formatCompactCurrency(out.preferential_income)} pref LTCG/QDiv`,
    };
  }

  const rate = out.marginal_tax_rate;
  const inBand = out.marginal_bracket_income_in_band;
  const floor = out.marginal_bracket_floor;
  const ceiling = out.marginal_bracket_ceiling;
  const headroom = out.next_bracket_headroom;
  const nextRate = out.next_bracket_rate;
  const isTopBracket = ceiling === null || nextRate === null;

  const badgeText = `${formatCompactCurrency(inBand)} in ${rate}%`;
  const badgeTone: 'neutral' | 'warning' =
    rate >= 32 ||
    (headroom !== null &&
      headroom < 15000 &&
      nextRate !== null &&
      nextRate - rate >= 10)
      ? 'warning'
      : 'neutral';

  const bandRange =
    ceiling !== null
      ? `${formatCurrency(floor)}–${formatCurrency(ceiling)}`
      : `${formatCurrency(floor)}+`;
  const headroomNote =
    !isTopBracket && headroom !== null && nextRate !== null
      ? ` · ${formatCurrency(headroom)} headroom to ${nextRate}%`
      : ' · Top ordinary bracket';
  const prefNote =
    out.preferential_income > 0
      ? ` · +${formatCurrency(out.preferential_income)} pref LTCG/QDiv`
      : '';

  const detailTooltip = `${taxYear} ${statusShort} ${rate}% ordinary bracket (${bandRange}): ${formatCurrency(inBand)} of ${formatCurrency(out.ordinary_taxable_income)} ordinary taxable income sits in ${rate}%${headroomNote}${prefNote}.`;
  const form1040SubLabel = `${formatCurrency(inBand)} in ${rate}% (${bandRange})${
    !isTopBracket && headroom !== null && nextRate !== null
      ? ` · ${formatCurrency(headroom)} to ${nextRate}%`
      : ''
  }`;

  return {
    badgeText,
    badgeTone,
    detailTooltip,
    form1040SubLabel,
  };
}

export interface RothIraGuardrailDisplaySummary {
  badgeText: string;
  badgeTone: 'positive' | 'warning' | 'danger';
  detailTooltip: string;
  statusHeading: string;
}

/**
 * Shared Roth IRA MAGI phase-out guardrail formatter used across HorizonView,
 * Form1040View, hover breakdowns, and CPA / Screen PDF exports so every view
 * stays 100% synced on phase-out thresholds, W-2 earned income caps, and exact
 * allowable contribution dollars.
 */
export function formatRothIraGuardrailSummary(
  taxYear: number,
  filingStatus: FilingStatus,
  out: Pick<
    Form1040Outputs,
    | 'adjusted_gross_income'
    | 'roth_ira_phaseout_start'
    | 'roth_ira_phaseout_end'
    | 'roth_ira_statutory_max_primary'
    | 'roth_ira_statutory_max_spouse'
    | 'roth_ira_statutory_max_total'
    | 'roth_ira_magi_allowed_total'
    | 'roth_ira_earned_income'
    | 'roth_ira_allowable_total'
    | 'roth_ira_phaseout_cushion'
    | 'roth_ira_status'
  >,
  taxExemptInterest = 0,
  hasScorp = true
): RothIraGuardrailDisplaySummary {
  const isMfj = filingStatus === 'married_filing_jointly';
  const statusPhrase = isMfj
    ? 'married filing jointly'
    : filingStatus === 'head_of_household'
    ? 'head of household'
    : filingStatus === 'married_filing_separately'
    ? 'married filing separately'
    : 'single';

  const magi = out.adjusted_gross_income + Math.max(0, taxExemptInterest);
  const start = out.roth_ira_phaseout_start;
  const end = out.roth_ira_phaseout_end;
  const band = `${formatCurrency(start)}–${formatCurrency(end)}`;
  const fullMax = out.roth_ira_statutory_max_total;
  const allowable = out.roth_ira_allowable_total;
  const magiAllowed = out.roth_ira_magi_allowed_total;
  const earned = out.roth_ira_earned_income;
  const cushion = Math.max(0, out.roth_ira_phaseout_cushion);
  const overStart = Math.max(0, magi - start);
  const overEnd = Math.max(0, magi - end);

  const fullAmountLabel =
    isMfj && out.roth_ira_statutory_max_spouse > 0
      ? out.roth_ira_statutory_max_primary === out.roth_ira_statutory_max_spouse
        ? `${formatCurrency(fullMax)} combined (${formatCurrency(out.roth_ira_statutory_max_primary)} each)`
        : `${formatCurrency(fullMax)} combined (${formatCurrency(out.roth_ira_statutory_max_primary)} + ${formatCurrency(out.roth_ira_statutory_max_spouse)})`
      : formatCurrency(fullMax);

  const nonEarnedClarifier = hasScorp
    ? "S-Corp business profit (K-1 income) doesn't count as earned income for IRA contributions."
    : "Investment income, Social Security, and passive business profits don't count as earned income for IRA contributions.";

  const deadlineLine = `Deadline: ${taxYear} Roth IRA contributions can be made up to April 15, ${
    taxYear + 1
  } (prior-year tax-filing deadline).`;

  const isMagiReduced = magi > start;
  const isEarnedCapped = earned < magiAllowed;

  let leadLine: string;
  let whyLine: string;

  if (out.roth_ira_status === 'no_earned_income') {
    leadLine = `No Roth IRA contribution allowed ($0 of ${fullAmountLabel}).`;
    whyLine = `Why: Qualifying earned income (W-2 paycheck wages / net self-employment pay) is $0 for ${taxYear}. The IRS requires earned paycheck wages to contribute — ${nonEarnedClarifier}`;
  } else if (out.roth_ira_status === 'phased_out') {
    leadLine = `No direct Roth IRA contribution allowed ($0 of ${fullAmountLabel}).`;
    whyLine = `Why: Your ${taxYear} income (${formatCurrency(magi)}) is ${formatCurrency(overEnd)} above the ${formatCurrency(end)} ${statusPhrase} phase-out ceiling (${band}). Lowering MAGI or using a Backdoor Roth would be required to contribute.`;
  } else if (allowable >= fullMax && fullMax > 0) {
    leadLine = `Full contribution allowed: up to ${fullAmountLabel}.`;
    const watchNote =
      out.roth_ira_status === 'near_phaseout'
        ? ' (within $15,000 watch buffer)'
        : '';
    whyLine = `Why: Your ${taxYear} income (${formatCurrency(magi)}) is ${formatCurrency(cushion)} below the ${formatCurrency(start)} ${statusPhrase} phase-out start${watchNote}, and your qualifying paycheck wages (${formatCurrency(earned)}) cover the full limit.`;
  } else {
    leadLine = `Not the full ${formatCurrency(fullMax)} — capped at ${formatCurrency(allowable)}${
      isMfj ? ' combined' : ''
    }.`;
    if (isMagiReduced && isEarnedCapped) {
      whyLine = `Why: Two limits apply. First, your ${taxYear} income (${formatCurrency(magi)}) is ${formatCurrency(overStart)} above the ${formatCurrency(start)} ${statusPhrase} phase-out start (${band}), trimming the income cap from ${formatCurrency(fullMax)} to ${formatCurrency(magiAllowed)}. Second, qualifying paycheck wages (${formatCurrency(earned)} W-2 Box 1) are lower than that — ${nonEarnedClarifier}`;
    } else if (isMagiReduced) {
      whyLine = `Why: Your ${taxYear} income (${formatCurrency(magi)}) is ${formatCurrency(overStart)} above the ${formatCurrency(start)} ${statusPhrase} phase-out start (${band}), reducing your limit from ${formatCurrency(fullMax)} to ${formatCurrency(allowable)}. Your qualifying paycheck wages (${formatCurrency(earned)}) are enough to cover this reduced amount.`;
    } else {
      whyLine = `Why: Your ${taxYear} income (${formatCurrency(magi)}) is ${formatCurrency(cushion)} below the ${formatCurrency(start)} ${statusPhrase} phase-out start, so income phase-out is not reducing it. Instead, qualifying paycheck wages (${formatCurrency(earned)} W-2 Box 1) are below the ${formatCurrency(fullMax)} limit — ${nonEarnedClarifier}`;
    }
  }

  const detailTooltip = `${leadLine}\n${whyLine}\n${deadlineLine}`;

  switch (out.roth_ira_status) {
    case 'no_earned_income': {
      return {
        badgeText: 'Roth $0 W-2',
        badgeTone: 'warning',
        statusHeading: 'No Earned Income ($0 Allowable)',
        detailTooltip,
      };
    }
    case 'phased_out': {
      return {
        badgeText: 'Roth $0 (Out)',
        badgeTone: 'danger',
        statusHeading: 'Fully Phased Out ($0 Direct)',
        detailTooltip,
      };
    }
    case 'reduced_contribution': {
      return {
        badgeText: `Roth Cut ${formatCompactCurrency(allowable)}`,
        badgeTone: 'danger',
        statusHeading: `Phase-Out Cutting Contribution (${formatCurrency(allowable)} Allowable)`,
        detailTooltip,
      };
    }
    case 'partial_phaseout': {
      return {
        badgeText: `Roth Part ${formatCompactCurrency(allowable)}`,
        badgeTone: 'warning',
        statusHeading: `Inside Partial Phase-Out (${formatCurrency(allowable)} Allowable)`,
        detailTooltip,
      };
    }
    case 'near_phaseout': {
      return {
        badgeText: `Roth +${formatCompactCurrency(cushion)}`,
        badgeTone: 'warning',
        statusHeading: `Near Phase-Out (${formatCurrency(cushion)} Cushion)`,
        detailTooltip,
      };
    }
    case 'eligible':
    default: {
      return {
        badgeText: `Roth +${formatCompactCurrency(cushion)}`,
        badgeTone: 'positive',
        statusHeading:
          allowable >= fullMax
            ? `Full Contribution Allowed (${formatCurrency(cushion)} Cushion)`
            : `Capped by Paycheck Wages (${formatCurrency(allowable)} Allowable)`,
        detailTooltip,
      };
    }
  }
}

export interface SsYearModeSnapshot {
  tax_year: number;
  is_locked_actuals: boolean;
  explicitMode?: 'on' | 'suspended' | 'off';
  computedMode: 'on' | 'suspended' | 'off';
}

export interface SyncedPersonSsProfileResult {
  profile: PersonProfile;
  changed: boolean;
  /** Years whose undefined explicit mode should be pinned to their current computed mode so flipping suspend_fra_to_70 never alters sibling years */
  pinUndefinedYears: Record<number, 'on' | 'suspended' | 'off'>;
}

/**
 * Synchronizes a taxpayer's profile-level Social Security suspension metadata
 * (`suspend_fra_to_70`, `suspend_start_year`, `resume_age`) with the effective
 * per-year Horizon `ss_*_mode` states so Setup, Horizon, and exported JSON
 * never drift out of sync while leaving tax calculations 100% invariant.
 */
export function syncPersonSsProfileFromYears(
  profile: PersonProfile | undefined,
  fallbackBirthYear: number | null,
  yearSnapshots: SsYearModeSnapshot[],
  currentTaxYear: number
): SyncedPersonSsProfileResult | null {
  if (!profile) return null;
  const ss = profile.social_security;
  const parsedDob = parseBirthDate(profile.birth_date);
  const birthYear = parsedDob?.year ?? fallbackBirthYear;
  if (birthYear === null || !Number.isFinite(birthYear)) {
    return { profile, changed: false, pinUndefinedYears: {} };
  }

  const age70Year = birthYear + 70;
  const unlockedFuture = yearSnapshots
    .filter((y) => !y.is_locked_actuals && y.tax_year >= currentTaxYear)
    .sort((a, b) => a.tax_year - b.tax_year);

  const pre70Suspended = unlockedFuture.filter(
    (y) => y.tax_year < age70Year && y.computedMode === 'suspended'
  );

  let nextSuspendFlag = ss.suspend_fra_to_70;
  let nextSuspendStart = ss.suspend_start_year;
  let nextResumeAge = ss.resume_age || 70;
  const pinUndefinedYears: Record<number, 'on' | 'suspended' | 'off'> = {};

  if (pre70Suspended.length > 0) {
    const firstSuspYear = pre70Suspended[0].tax_year;
    const resumeRow = unlockedFuture.find(
      (y) => y.tax_year > firstSuspYear && y.computedMode === 'on'
    );
    const derivedResumeAge =
      resumeRow && resumeRow.tax_year < age70Year
        ? Math.min(70, Math.max(68, resumeRow.tax_year - birthYear))
        : 70;

    nextSuspendFlag = true;
    nextSuspendStart = firstSuspYear;
    nextResumeAge = derivedResumeAge;

    // If flipping suspend_fra_to_70 from false -> true (or widening the window), pin any
    // non-suspended year in [firstSuspYear, resumeYear) whose explicit mode was undefined
    // so re-running the tax engine never unintentionally suspends that sibling year.
    const nextResumeYear = birthYear + nextResumeAge;
    for (const row of unlockedFuture) {
      if (
        row.tax_year >= firstSuspYear &&
        row.tax_year < nextResumeYear &&
        row.explicitMode === undefined &&
        row.computedMode !== 'suspended'
      ) {
        pinUndefinedYears[row.tax_year] = row.computedMode;
      }
    }
  } else {
    // No pre-Age-70 years are actually suspended; clear stale suspend_fra_to_70 flag if
    // the forecast window covers FRA..Age-69 years and none of them are suspended.
    const fraInfo = calculateFraInfo(profile.birth_date);
    const fraYear = fraInfo ? fraInfo.fraYear : birthYear + 67;
    const hasPre70Window = unlockedFuture.some(
      (y) => y.tax_year >= fraYear && y.tax_year < age70Year
    );
    if (hasPre70Window && ss.suspend_fra_to_70) {
      nextSuspendFlag = false;
      nextSuspendStart = null;
    }
  }

  const changed =
    nextSuspendFlag !== ss.suspend_fra_to_70 ||
    nextSuspendStart !== ss.suspend_start_year ||
    nextResumeAge !== ss.resume_age;

  if (!changed) {
    return { profile, changed: false, pinUndefinedYears: {} };
  }

  return {
    profile: {
      ...profile,
      social_security: {
        ...ss,
        suspend_fra_to_70: nextSuspendFlag,
        suspend_start_year: nextSuspendStart,
        resume_age: nextResumeAge,
      },
    },
    changed: true,
    pinUndefinedYears,
  };
}

export const PRE_FRA_SS_SUSPENSION_FRA_AGE = 67;
export const PRE_FRA_SS_SUSPENSION_BADGE = 'Pre-FRA (<67)';
export const PRE_FRA_SS_SUSPENSION_BUTTON_HINT =
  'Voluntary Social Security suspension is only available starting at Full Retirement Age (age 67). Undoing an earlier claim within 12 months requires a formal withdrawal and full repayment.';
export const PRE_FRA_SS_SUSPENSION_NOTE =
  'Voluntary Social Security suspension is only available starting at Full Retirement Age (age 67). Undoing an earlier claim within 12 months requires a formal SSA withdrawal (Form SSA-521) and full repayment of benefits received. Projection math is unchanged.';

export interface PreFraSsSuspensionWarning {
  showWarning: boolean;
  ageAtSuspension: number | null;
  fraAge: number;
  badgeText: string;
  tooltipText: string;
  noteText: string;
}

/**
 * Pure informational check for whether Social Security suspension is modeled
 * on a tax year before Full Retirement Age (age 67). Never alters calculations.
 */
export function evaluatePreFraSsSuspensionForYear(
  profile: PersonProfile | undefined,
  taxYear: number,
  isSuspended: boolean,
  fallbackBirthYear?: number | null
): PreFraSsSuspensionWarning {
  const dob = profile ? profile.birth_date : undefined;
  const fallback = profile ? null : (fallbackBirthYear ?? null);
  const ageAtSuspension = getAgeInTaxYear(dob, taxYear, fallback);
  const showWarning = Boolean(
    isSuspended &&
      ageAtSuspension !== null &&
      ageAtSuspension < PRE_FRA_SS_SUSPENSION_FRA_AGE
  );

  return {
    showWarning,
    ageAtSuspension,
    fraAge: PRE_FRA_SS_SUSPENSION_FRA_AGE,
    badgeText: PRE_FRA_SS_SUSPENSION_BADGE,
    tooltipText: PRE_FRA_SS_SUSPENSION_NOTE,
    noteText: PRE_FRA_SS_SUSPENSION_NOTE,
  };
}

/**
 * Pure informational check for whether a PersonProfile's voluntary suspension
 * start year is set before Full Retirement Age (age 67). Never alters calculations.
 */
export function evaluatePreFraSsSuspensionForProfile(
  profile: PersonProfile | undefined,
  anchorYear: number,
  fallbackBirthYear?: number | null
): PreFraSsSuspensionWarning {
  const ss = profile?.social_security;
  if (!profile || !ss?.receiving || !ss?.suspend_fra_to_70) {
    return {
      showWarning: false,
      ageAtSuspension: null,
      fraAge: PRE_FRA_SS_SUSPENSION_FRA_AGE,
      badgeText: PRE_FRA_SS_SUSPENSION_BADGE,
      tooltipText: PRE_FRA_SS_SUSPENSION_NOTE,
      noteText: PRE_FRA_SS_SUSPENSION_NOTE,
    };
  }

  const fra = calculateFraInfo(profile.birth_date);
  const effectiveSuspendStart =
    ss.suspend_start_year ?? (fra ? fra.fraYear : anchorYear + 1);
  const ageAtSuspension = getAgeInTaxYear(
    profile.birth_date,
    effectiveSuspendStart,
    profile.birth_date.trim() === '' ? null : (fallbackBirthYear ?? null)
  );
  const showWarning = Boolean(
    ageAtSuspension !== null &&
      ageAtSuspension < PRE_FRA_SS_SUSPENSION_FRA_AGE
  );

  return {
    showWarning,
    ageAtSuspension,
    fraAge: PRE_FRA_SS_SUSPENSION_FRA_AGE,
    badgeText: PRE_FRA_SS_SUSPENSION_BADGE,
    tooltipText: PRE_FRA_SS_SUSPENSION_NOTE,
    noteText: PRE_FRA_SS_SUSPENSION_NOTE,
  };
}
