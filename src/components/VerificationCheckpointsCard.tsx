import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FlaskConical,
} from 'lucide-react';
import type { ComputedTaxYear, SetupConfig } from '../types/tax';
import { getPersonNames } from '../engine/scheduleCatalog';
import { DEFAULT_PROFILE_SEED, isDefaultSeedSetup } from '../data/profiles';
import { formatCurrency } from '../utils/format';
import { usePrintExport } from '../context/PrintExportContext';

interface VerificationCheckpointsCardProps {
  setup: SetupConfig;
  anchorYear: ComputedTaxYear;
  onSetAnchorYearSs: (person: 'debra' | 'bill', amount: number) => void;
}

export interface CheckpointRow {
  id: string;
  label: string;
  formRef: string;
  computed: number;
  target: number;
  note: string;
}

export interface AnchorYearVerificationModel {
  taxYear: number;
  isOss2025Golden: boolean;
  checkpoints: CheckpointRow[];
  primarySsToggleAmount: number;
  spouseSsToggleAmount: number;
  primarySsFiledBaseline: number;
  spouseSsFiledBaseline: number;
  scheduleDNetFiled: number;
}

function formatSignedVariance(diff: number): string {
  if (diff === 0) return '$0';
  const sign = diff > 0 ? '+' : '-';
  return `${sign}${formatCurrency(Math.abs(diff))}`;
}

function formatCompactSsToggle(amount: number): string {
  if (amount <= 0) return '$0';
  const k = amount / 1000;
  return `$${Number.isInteger(k) ? k.toFixed(1) : k.toFixed(1)}k`;
}

/**
 * Resolves the active anchor year's deterministic verification checkpoints against either:
 * - 2025 OSS filed golden benchmarks (when anchorYear === 2025 on the default seed entity), OR
 * - The rolled-forward anchor year's locked/filed targets (`anchorYear.locked_actuals`), with
 *   clean fallback to the anchor year's current locked outputs for older saved snapshots.
 */
export function resolveAnchorYearVerificationTargets(
  setup: SetupConfig,
  anchorYear: ComputedTaxYear
): AnchorYearVerificationModel {
  const taxYear = anchorYear.tax_year;
  const isOss2025Golden = taxYear === 2025 && isDefaultSeedSetup(setup);
  const locked = anchorYear.locked_actuals;

  const billSs = anchorYear.form_1040_out.primary_ss_gross;
  const debraSs = anchorYear.form_1040_out.spouse_ss_gross;

  const k1 = anchorYear.scorp_out.ordinary_business_income_1120s;
  const qbi = anchorYear.form_1040_out.qualified_business_income_deduction;
  const agi = anchorYear.form_1040_out.adjusted_gross_income;
  const taxable = anchorYear.form_1040_out.taxable_income;
  const fedTax = anchorYear.form_1040_out.federal_income_tax;
  const stdDed = anchorYear.form_1040_out.deduction_amount;
  const seniorDed = anchorYear.form_1040_out.enhanced_senior_deduction_allowed;
  const defaultTestSs = DEFAULT_PROFILE_SEED.verification_benchmarks_2025.ss_annual_test_amount;

  if (isOss2025Golden) {
    const bench = DEFAULT_PROFILE_SEED.verification_benchmarks_2025;
    const caFiling = anchorYear.state_filings_out.find((s) => s.state_code === 'CA');
    const azFiling = anchorYear.state_filings_out.find((s) => s.state_code === 'AZ');
    const ca540 = caFiling?.state_personal_tax_liability ?? 0;
    const ca100s = caFiling?.state_entity_tax_liability ?? 0;
    const az140nr = azFiling?.state_personal_tax_liability ?? 0;
    const ssActive = billSs > 0 || debraSs > 0;
    const k1Diff = k1 - bench.k1_ordinary_income;

    return {
      taxYear,
      isOss2025Golden: true,
      primarySsToggleAmount: bench.ss_annual_test_amount,
      spouseSsToggleAmount: bench.ss_annual_test_amount,
      primarySsFiledBaseline: 0,
      spouseSsFiledBaseline: 0,
      scheduleDNetFiled: bench.schedule_d_net_filed,
      checkpoints: [
        {
          id: 'k1',
          label: 'S-Corp Ordinary Business Income',
          formRef: 'Form 1120-S, Line 22',
          computed: k1,
          target: bench.k1_ordinary_income,
          note:
            k1Diff === 0
              ? 'Exact match to filed Form 1120-S.'
              : `Gross receipts minus 1120-S deductions differs by ${formatSignedVariance(k1Diff)}.`,
        },
        {
          id: 'qbi',
          label: 'Form 8995 QBI Deduction',
          formRef: 'Form 1040, Line 13a',
          computed: qbi,
          target: bench.qbi_deduction,
          note: ssActive
            ? `Includes $${(billSs + debraSs).toLocaleString()} gross SS baseline; 20% K-1 cap applies.`
            : qbi === bench.qbi_deduction
            ? 'Exact match: 20% × (Taxable before QBI − Net Cap Gain − Qualified Div).'
            : `Differs from filed reference target by ${formatSignedVariance(qbi - bench.qbi_deduction)}.`,
        },
        {
          id: 'agi',
          label: 'Form 1040 AGI',
          formRef: 'Form 1040, Line 11',
          computed: agi,
          target: bench.agi,
          note: ssActive
            ? `Reflects +${formatCurrency(anchorYear.form_1040_out.social_security_taxable)} taxable SS (Line 6b).`
            : agi === bench.agi
            ? 'Exact match to filed Form 1040 Line 11.'
            : `Differs from filed reference target by ${formatSignedVariance(agi - bench.agi)}.`,
        },
        {
          id: 'taxable',
          label: 'Form 1040 Taxable Income',
          formRef: 'Form 1040, Line 15',
          computed: taxable,
          target: bench.taxable_income,
          note: ssActive
            ? `Std Ded ${formatCurrency(stdDed)} · Sch 1-A Senior Ded ${formatCurrency(seniorDed)}.`
            : taxable === bench.taxable_income
            ? `Exact match (Std Ded ${formatCurrency(stdDed)} · Sch 1-A Senior Ded ${formatCurrency(seniorDed)}).`
            : `Std Ded ${formatCurrency(stdDed)} · Sch 1-A Senior Ded ${formatCurrency(seniorDed)}.`,
        },
        {
          id: 'fedTax',
          label: 'Form 1040 Total Tax',
          formRef: 'Form 1040, Line 24',
          computed: fedTax,
          target: bench.federal_tax,
          note: ssActive
            ? `Effective ${anchorYear.form_1040_out.effective_tax_rate.toFixed(2)}% · Marginal ${anchorYear.form_1040_out.marginal_tax_rate}% with SS active.`
            : fedTax === bench.federal_tax
            ? 'Exact match using QDCG Worksheet + IRS $50 Tax Table midpoint.'
            : `Differs from filed reference target by ${formatSignedVariance(fedTax - bench.federal_tax)}.`,
        },
        {
          id: 'ca540',
          label: 'CA Form 540 Tax (Before Penalties/Interest)',
          formRef: 'CA Form 540',
          computed: ca540,
          target: bench.primary_state_personal_tax,
          note:
            ca540 === bench.primary_state_personal_tax
              ? `Exact match: CA AGI ${formatCurrency(caFiling?.state_apportioned_income ?? 0)}; CA 100S ${formatCurrency(ca100s)} tracked separately.`
              : `CA AGI ${formatCurrency(caFiling?.state_apportioned_income ?? 0)} · CA 100S ${formatCurrency(ca100s)} tracked separately; SS exempt in CA.`,
        },
        {
          id: 'az140nr',
          label: 'AZ Form 140NR Net Tax (After Credit)',
          formRef: 'AZ Form 140NR / Form 309',
          computed: az140nr,
          target: bench.secondary_state_personal_tax,
          note:
            az140nr === bench.secondary_state_personal_tax
              ? 'Exact match: statutory CA/AZ reverse credit (AZ Form 309) offsets 100% of AZ non-resident tax.'
              : 'Review CA resident / AZ non-resident reverse credit configuration.',
        },
      ],
    };
  }

  // Dynamic rolled-forward anchor year targets (e.g., 2026+)
  const primaryStateCode =
    locked?.primary_state_code ||
    setup.home_state ||
    anchorYear.state_filings_out[0]?.state_code ||
    '';
  const secondaryStateCode =
    locked?.secondary_state_code ||
    setup.secondary_state ||
    anchorYear.state_filings_out.find((s) => s.state_code !== primaryStateCode)?.state_code ||
    '';
  const primaryFiling = primaryStateCode
    ? anchorYear.state_filings_out.find((s) => s.state_code === primaryStateCode)
    : undefined;
  const secondaryFiling = secondaryStateCode
    ? anchorYear.state_filings_out.find((s) => s.state_code === secondaryStateCode)
    : undefined;

  const targetK1 = locked?.k1_ordinary_income ?? k1;
  const targetQbi = locked?.qbi_deduction ?? qbi;
  const targetAgi = locked?.adjusted_gross_income ?? agi;
  const targetTaxable = locked?.taxable_income ?? taxable;
  const targetFedTax = locked?.federal_income_tax ?? fedTax;
  const primaryPersonalTax = primaryFiling?.state_personal_tax_liability ?? 0;
  const primaryEntityTax = primaryFiling?.state_entity_tax_liability ?? 0;
  const secondaryPersonalTax = secondaryFiling?.state_personal_tax_liability ?? 0;
  const targetPrimaryState =
    locked?.primary_state_personal_tax ??
    (primaryStateCode === 'CA' ? locked?.ca_state_tax : undefined) ??
    primaryPersonalTax;
  const targetSecondaryState =
    locked?.secondary_state_personal_tax ??
    (secondaryStateCode === 'AZ' ? locked?.az_state_tax : undefined) ??
    secondaryPersonalTax;

  const primarySsFiledBaseline = locked?.primary_ss_filed ?? billSs;
  const spouseSsFiledBaseline = locked?.spouse_ss_filed ?? debraSs;
  const ssDeviatesFromBaseline =
    billSs !== primarySsFiledBaseline || debraSs !== spouseSsFiledBaseline;

  const checkpoints: CheckpointRow[] = [];

  if (setup.has_scorp) {
    const k1Diff = k1 - targetK1;
    checkpoints.push({
      id: 'k1',
      label: 'S-Corp Ordinary Business Income',
      formRef: 'Form 1120-S, Line 22',
      computed: k1,
      target: targetK1,
      note:
        k1Diff === 0
          ? `Exact match to locked ${taxYear} Form 1120-S target.`
          : `Differs from locked ${taxYear} filed K-1 target by ${formatSignedVariance(k1Diff)}.`,
    });
  }

  if (setup.has_scorp || qbi > 0 || targetQbi > 0) {
    checkpoints.push({
      id: 'qbi',
      label: 'Form 8995 QBI Deduction',
      formRef: 'Form 1040, Line 13a',
      computed: qbi,
      target: targetQbi,
      note: ssDeviatesFromBaseline
        ? `Includes ${formatCurrency(billSs + debraSs)} gross SS test override (locked baseline ${formatCurrency(primarySsFiledBaseline + spouseSsFiledBaseline)}).`
        : qbi === targetQbi
        ? `Exact match to locked ${taxYear} Form 8995 QBI target.`
        : `Differs from locked ${taxYear} target by ${formatSignedVariance(qbi - targetQbi)}.`,
    });
  }

  checkpoints.push(
    {
      id: 'agi',
      label: 'Form 1040 AGI',
      formRef: 'Form 1040, Line 11',
      computed: agi,
      target: targetAgi,
      note: ssDeviatesFromBaseline
        ? `Reflects ${formatCurrency(anchorYear.form_1040_out.social_security_taxable)} taxable SS (Line 6b) under active test toggle.`
        : agi === targetAgi
        ? `Exact match to locked ${taxYear} Form 1040 Line 11 target.`
        : `Differs from locked ${taxYear} target by ${formatSignedVariance(agi - targetAgi)}.`,
    },
    {
      id: 'taxable',
      label: 'Form 1040 Taxable Income',
      formRef: 'Form 1040, Line 15',
      computed: taxable,
      target: targetTaxable,
      note:
        taxable === targetTaxable
          ? `Exact match (Std Ded ${formatCurrency(stdDed)} · Sch 1-A Senior Ded ${formatCurrency(seniorDed)}).`
          : `Differs from locked ${taxYear} filed Taxable Income by ${formatSignedVariance(taxable - targetTaxable)} (Std Ded ${formatCurrency(stdDed)} · Senior Ded ${formatCurrency(seniorDed)}).`,
    },
    {
      id: 'fedTax',
      label: 'Form 1040 Total Tax',
      formRef: 'Form 1040, Line 24',
      computed: fedTax,
      target: targetFedTax,
      note: ssDeviatesFromBaseline
        ? `Effective ${anchorYear.form_1040_out.effective_tax_rate.toFixed(2)}% · Marginal ${anchorYear.form_1040_out.marginal_tax_rate}% with SS test override.`
        : fedTax === targetFedTax
        ? `Exact match to locked ${taxYear} Form 1040 Total Tax target.`
        : `Differs from locked ${taxYear} target by ${formatSignedVariance(fedTax - targetFedTax)}.`,
    }
  );

  if (primaryStateCode) {
    const isCa = primaryStateCode === 'CA';
    checkpoints.push({
      id: `primary_state_${primaryStateCode.toLowerCase()}`,
      label: isCa
        ? 'CA Form 540 Tax (Before Penalties/Interest)'
        : `${primaryStateCode} Personal State Tax`,
      formRef: isCa ? 'CA Form 540' : `${primaryStateCode} Individual Return`,
      computed: primaryPersonalTax,
      target: targetPrimaryState,
      note:
        primaryPersonalTax === targetPrimaryState
          ? `Exact match: ${primaryStateCode} AGI ${formatCurrency(primaryFiling?.state_apportioned_income ?? 0)}${
              primaryEntityTax > 0
                ? `; entity tax ${formatCurrency(primaryEntityTax)} tracked separately.`
                : '.'
            }`
          : `Differs from locked ${taxYear} ${primaryStateCode} target by ${formatSignedVariance(
              primaryPersonalTax - targetPrimaryState
            )}.`,
    });
  }

  if (secondaryStateCode) {
    const isAz = secondaryStateCode === 'AZ';
    checkpoints.push({
      id: `secondary_state_${secondaryStateCode.toLowerCase()}`,
      label: isAz
        ? 'AZ Form 140NR Net Tax (After Credit)'
        : `${secondaryStateCode} Non-Resident State Tax`,
      formRef: isAz ? 'AZ Form 140NR / Form 309' : `${secondaryStateCode} State Return`,
      computed: secondaryPersonalTax,
      target: targetSecondaryState,
      note:
        secondaryPersonalTax === targetSecondaryState
          ? `Exact match to locked ${taxYear} ${secondaryStateCode} net state tax target.`
          : `Differs from locked ${taxYear} ${secondaryStateCode} target by ${formatSignedVariance(
              secondaryPersonalTax - targetSecondaryState
            )}.`,
    });
  }

  const scheduleDNetFiled =
    locked?.schedule_d_net_filed ??
    anchorYear.scorp_out.excess_distribution_capital_gain +
      anchorYear.form_1040_in.long_term_capital_gain_loss;

  return {
    taxYear,
    isOss2025Golden: false,
    checkpoints,
    primarySsToggleAmount: primarySsFiledBaseline > 0 ? primarySsFiledBaseline : defaultTestSs,
    spouseSsToggleAmount: spouseSsFiledBaseline > 0 ? spouseSsFiledBaseline : defaultTestSs,
    primarySsFiledBaseline,
    spouseSsFiledBaseline,
    scheduleDNetFiled,
  };
}

export const VerificationCheckpointsCard: React.FC<VerificationCheckpointsCardProps> = ({
  setup,
  anchorYear,
  onSetAnchorYearSs,
}) => {
  const { primaryName, spouseName } = getPersonNames(setup);
  const isMfj = setup.filing_status === 'married_filing_jointly';

  const model = resolveAnchorYearVerificationTargets(setup, anchorYear);
  const { checkpoints, taxYear } = model;

  const billSs = anchorYear.form_1040_out.primary_ss_gross;
  const debraSs = anchorYear.form_1040_out.spouse_ss_gross;
  const ssActive = billSs > 0 || debraSs > 0;
  const ssTestOverridden =
    billSs !== model.primarySsFiledBaseline || debraSs !== model.spouseSsFiledBaseline;

  const k1 = anchorYear.scorp_out.ordinary_business_income_1120s;
  const primaryOwnPct = anchorYear.scorp_in.bill_ownership_pct ?? 50;
  const spouseOwnPct = anchorYear.scorp_in.debra_ownership_pct ?? 50;

  const exactCount = checkpoints.filter((c) => c.computed === c.target).length;
  const mismatchCount = checkpoints.length - exactCount;

  const { isPrintingScreen } = usePrintExport();
  // Default to collapsed whenever all checkpoints pass; auto-expand whenever any checkpoint fails
  const [expanded, setExpanded] = useState<boolean>(() => mismatchCount > 0);
  const effectiveExpanded = isPrintingScreen || expanded;
  const prevMismatchCountRef = useRef<number>(mismatchCount);

  useEffect(() => {
    if (mismatchCount > 0 && prevMismatchCountRef.current === 0) {
      setExpanded(true);
    }
    prevMismatchCountRef.current = mismatchCount;
  }, [mismatchCount]);

  return (
    <div className="bg-white border border-slate-200 rounded-lg">
      <div
        className={`px-5 py-3.5 ${
          effectiveExpanded ? 'border-b border-slate-200' : ''
        } flex flex-col lg:flex-row lg:items-center justify-between gap-3`}
      >
        <div className="flex items-start gap-2.5">
          <FlaskConical className="w-4 h-4 text-teal-700 mt-0.5 shrink-0" />
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-slate-900">
                {taxYear} Deterministic Engine Verification Checkpoints
              </h2>
              <span
                className={`text-[11px] font-medium px-2 py-0.5 rounded border ${
                  mismatchCount === 0
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                    : 'bg-amber-50 text-amber-800 border-amber-200'
                }`}
              >
                {exactCount}/{checkpoints.length} Exact Match
                {ssTestOverridden
                  ? ssActive
                    ? ` ($${((billSs + debraSs) / 1000).toFixed(0)}k SS Test)`
                    : ' ($0 SS Test)'
                  : ssActive && model.isOss2025Golden
                  ? ` ($${((billSs + debraSs) / 1000).toFixed(0)}k SS On)`
                  : ''}
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              All {taxYear} outputs computed strictly from filed constant inputs (zero hardcoded overrides). Discrepancies against locked {taxYear} filed targets are flagged transparently below.
            </p>
          </div>
        </div>

        {/* Independent Active Anchor-Year Primary & Spouse SS Test Controls + Collapse Toggle */}
        <div className="no-print-screen flex flex-wrap items-center gap-3 shrink-0">
          <div className="flex items-center gap-1.5 text-xs">
            <span className="text-slate-500 font-medium">
              {taxYear} {primaryName} SS:
            </span>
            <div
              className="inline-flex rounded border border-slate-200 bg-slate-50 p-0.5"
              role="group"
              aria-label={`${taxYear} ${primaryName} Social Security test value`}
            >
              {[0, model.primarySsToggleAmount].map((val) => {
                const active = billSs === val;
                return (
                  <button
                    key={val}
                    type="button"
                    onClick={() => onSetAnchorYearSs('bill', val)}
                    className={`px-2 py-0.5 text-[11px] font-mono tabular-nums rounded-sm transition-colors ${
                      active
                        ? 'bg-teal-800 text-white font-medium'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {formatCompactSsToggle(val)}
                  </button>
                );
              })}
            </div>
          </div>

          {isMfj && (
            <div className="flex items-center gap-1.5 text-xs">
              <span className="text-slate-500 font-medium">
                {taxYear} {spouseName} SS:
              </span>
              <div
                className="inline-flex rounded border border-slate-200 bg-slate-50 p-0.5"
                role="group"
                aria-label={`${taxYear} ${spouseName} Social Security test value`}
              >
                {[0, model.spouseSsToggleAmount].map((val) => {
                  const active = debraSs === val;
                  return (
                    <button
                      key={val}
                      type="button"
                      onClick={() => onSetAnchorYearSs('debra', val)}
                      className={`px-2 py-0.5 text-[11px] font-mono tabular-nums rounded-sm transition-colors ${
                        active
                          ? 'bg-teal-800 text-white font-medium'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {formatCompactSsToggle(val)}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <button
            type="button"
            onClick={() => setExpanded((e) => !e)}
            className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 px-2 py-1 rounded border border-slate-200 bg-white"
            aria-expanded={effectiveExpanded}
          >
            {effectiveExpanded ? (
              <>
                Hide <ChevronUp className="w-3.5 h-3.5" />
              </>
            ) : (
              <>
                Show <ChevronDown className="w-3.5 h-3.5" />
              </>
            )}
          </button>
        </div>
      </div>

      {effectiveExpanded && (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[760px]">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] font-semibold text-slate-600">
                <th className="py-2 px-4">Checkpoint</th>
                <th className="py-2 px-3 text-right">Engine Output</th>
                <th className="py-2 px-3 text-right">Filed Target</th>
                <th className="py-2 px-3 text-right">Variance</th>
                <th className="py-2 px-4">Diagnostic Note</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {checkpoints.map((row) => {
                const diff = row.computed - row.target;
                const isExact = diff === 0;
                return (
                  <tr key={row.id} className="hover:bg-slate-50/60">
                    <td className="py-2 px-4 align-top">
                      <div className="font-medium text-slate-900">{row.label}</div>
                      <div className="text-[10px] text-slate-500">{row.formRef}</div>
                    </td>
                    <td className="py-2 px-3 text-right align-top font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">
                      {formatCurrency(row.computed)}
                    </td>
                    <td className="py-2 px-3 text-right align-top font-mono tabular-nums text-slate-600 whitespace-nowrap">
                      {formatCurrency(row.target)}
                    </td>
                    <td className="py-2 px-3 text-right align-top whitespace-nowrap">
                      <span
                        className={`inline-flex items-center gap-1 font-mono tabular-nums text-[11px] font-medium px-1.5 py-0.5 rounded border ${
                          isExact
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                            : 'bg-amber-50 text-amber-800 border-amber-200'
                        }`}
                      >
                        {isExact ? (
                          <CheckCircle2 className="w-3 h-3 shrink-0" />
                        ) : (
                          <AlertTriangle className="w-3 h-3 shrink-0" />
                        )}
                        {formatSignedVariance(diff)}
                      </span>
                    </td>
                    <td className="py-2 px-4 align-top text-[11px] text-slate-600 leading-snug">
                      {row.note}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {setup.has_scorp && (
            <div className="px-4 py-2.5 bg-slate-50/70 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
              <div>
                <span className="font-semibold text-slate-800">
                  {taxYear} Form 7203 Basis Check:
                </span>{' '}
                Beg Basis {formatCurrency(anchorYear.scorp_in.stock_basis_beginning)} + K-1{' '}
                {formatCurrency(k1)} + Sch K Int{' '}
                {formatCurrency(anchorYear.scorp_in.schedule_k_interest_income ?? 0)} − Dist{' '}
                {formatCurrency(anchorYear.scorp_in.scorp_distributions_total)} → Excess Dist Gain{' '}
                <span className="font-mono font-semibold text-slate-900">
                  {formatCurrency(anchorYear.scorp_out.excess_distribution_capital_gain)}
                </span>{' '}
                + Non-S-Corp {formatCurrency(anchorYear.form_1040_in.long_term_capital_gain_loss)} = Sch D Net{' '}
                <span className="font-mono font-semibold text-slate-900">
                  {formatCurrency(
                    anchorYear.scorp_out.excess_distribution_capital_gain +
                      anchorYear.form_1040_in.long_term_capital_gain_loss
                  )}
                </span>{' '}
                (Filed: {formatCurrency(model.scheduleDNetFiled)}).
              </div>
              <div className="font-mono tabular-nums text-slate-500">
                EIN {anchorYear.scorp_in.entity_ein || setup.business_ein || '—'} ·{' '}
                {isMfj ? `${primaryOwnPct}% ${primaryName} / ${spouseOwnPct}% ${spouseName}` : `100% ${primaryName}`}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
