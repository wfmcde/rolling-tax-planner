import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Download,
  Lock,
  ShieldAlert,
  X,
} from 'lucide-react';
import type { ComputedTaxYear, TaxYearRecord } from '../types/tax';
import { formatCurrency } from '../utils/format';
import { NumericField } from './NumericField';

interface RollForwardModalProps {
  year1: TaxYearRecord;
  year2: TaxYearRecord;
  year1Computed: ComputedTaxYear;
  year2Computed: ComputedTaxYear;
  lastCurrentYear: number;
  nextYear6: number;
  windowLength?: number;
  onExportBackup?: () => void;
  onClose: () => void;
  onConfirmRoll: (overrides: {
    w2_wages_total: number;
    schedule_k1_ordinary_income: number;
    taxable_income: number;
    officer_w2_wages: number;
    scorp_distributions_total: number;
    dbp_actual_contribution: number;
  }) => void;
}

export const RollForwardModal: React.FC<RollForwardModalProps> = ({
  year1,
  year2,
  year1Computed,
  year2Computed,
  lastCurrentYear,
  nextYear6,
  windowLength = 7,
  onExportBackup,
  onClose,
  onConfirmRoll,
}) => {
  const [step, setStep] = useState<'reconcile' | 'confirm'>('reconcile');
  const [backupExported, setBackupExported] = useState(false);

  const [w2, setW2] = useState(year2Computed.form_1040_in.w2_wages_total);
  const [k1, setK1] = useState(year2Computed.form_1040_in.schedule_k1_ordinary_income);
  const [taxable, setTaxable] = useState(year2Computed.form_1040_out.taxable_income);
  const [officerW2, setOfficerW2] = useState(year2.scorp_1120s.officer_w2_wages);
  const [dists, setDists] = useState(year2.scorp_1120s.scorp_distributions_total);
  const [dbpContrib, setDbpContrib] = useState(year2.dbp_and_retirement.dbp_actual_contribution);

  const currentRangeLabel = `${year1.tax_year}–${lastCurrentYear}`;
  const nextRangeLabel = `${year2.tax_year}–${nextYear6}`;

  const handleExportBackupClick = () => {
    if (!onExportBackup) return;
    onExportBackup();
    setBackupExported(true);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="roll-modal-title"
    >
      <div className="bg-white border border-slate-200 rounded-lg max-w-2xl w-full max-h-[90vh] overflow-y-auto shadow-xl">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 id="roll-modal-title" className="text-base font-semibold text-slate-900">
                {step === 'confirm'
                  ? 'Confirm Window Roll-Forward'
                  : `Roll ${windowLength === 7 ? 'Seven-Year' : `${windowLength}-Year`} Window Forward (+1 Year)`}
              </h2>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-teal-200 bg-teal-50 font-mono text-[11px] font-semibold text-teal-900">
                {currentRangeLabel} → {nextRangeLabel}
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              {step === 'confirm'
                ? `Review the exact ${currentRangeLabel} → ${nextRangeLabel} window shift before locking ${year2.tax_year} as your new anchor year.`
                : `Module 3 §4 · Retire & archive ${year1.tax_year}, advance & lock ${year2.tax_year} into the leftmost anchor slot, and append ${nextYear6}.`}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-md"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {step === 'reconcile' ? (
          <>
            <div className="p-5 space-y-5">
              {/* JSON Backup Recommendation Strip */}
              <div className="p-3 rounded-md bg-amber-50/90 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
                <div className="flex items-start gap-2 text-amber-950">
                  <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                  <div>
                    <span className="font-semibold">Recommended before rolling forward:</span>{' '}
                    Export a JSON backup of your current{' '}
                    <span className="font-mono font-semibold">{currentRangeLabel}</span> plan so you can restore it at any time.
                  </div>
                </div>
                {onExportBackup && (
                  <button
                    type="button"
                    onClick={handleExportBackupClick}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-medium rounded-md border whitespace-nowrap shrink-0 transition-colors ${
                      backupExported
                        ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                        : 'bg-white text-amber-950 border-amber-300 hover:bg-amber-100/70'
                    }`}
                  >
                    {backupExported ? (
                      <>
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" />
                        JSON Backup Exported
                      </>
                    ) : (
                      <>
                        <Download className="w-3.5 h-3.5 text-amber-800" />
                        Export JSON Backup
                      </>
                    )}
                  </button>
                )}
              </div>

              {/* Transition Overview */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                <div className="p-3 rounded-md bg-slate-50 border border-slate-200">
                  <div className="text-slate-500 font-medium">1. Retire &amp; Archive Oldest</div>
                  <div className="mt-1 font-mono font-semibold text-slate-900">
                    {year1.tax_year} Actuals → Archive
                  </div>
                  <div className="mt-0.5 text-slate-500 font-mono">
                    Taxable: {formatCurrency(year1Computed.form_1040_out.taxable_income)}
                  </div>
                </div>
                <div className="p-3 rounded-md bg-teal-50/50 border border-teal-200">
                  <div className="text-teal-800 font-medium">2. Advance to Anchor Slot</div>
                  <div className="mt-1 font-mono font-semibold text-slate-900 inline-flex items-center gap-1">
                    <Lock className="w-3 h-3 text-teal-800" />
                    {year2.tax_year} Forecast → Actuals
                  </div>
                  <div className="mt-0.5 text-slate-600">Leftmost locked anchor year</div>
                </div>
                <div className="p-3 rounded-md bg-slate-50 border border-slate-200">
                  <div className="text-slate-500 font-medium">3. Append Year {windowLength}</div>
                  <div className="mt-1 font-mono font-semibold text-slate-900">
                    New Slot: {nextYear6}
                  </div>
                  <div className="mt-0.5 text-slate-500">Projected from Setup assumptions</div>
                </div>
              </div>

              {/* Reconciliation Inputs for New Year 1 */}
              <div className="space-y-3">
                <h3 className="text-xs font-semibold text-slate-900">
                  Reconcile {year2.tax_year} Filed Return Figures (Locks as New Anchor Year Actuals)
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <NumericField
                    label="Filed W-2 Wages Total"
                    fieldCode="w2_wages_total"
                    prefix="$"
                    value={w2}
                    onChange={setW2}
                  />
                  <NumericField
                    label="Filed Schedule K-1 Ordinary Income"
                    fieldCode="schedule_k1_ordinary_income"
                    prefix="$"
                    value={k1}
                    onChange={setK1}
                  />
                  <NumericField
                    label="Filed Form 1040 Taxable Income"
                    fieldCode="taxable_income"
                    prefix="$"
                    value={taxable}
                    onChange={setTaxable}
                  />
                  <NumericField
                    label="Filed Officer W-2 Wages (1120-S)"
                    fieldCode="officer_w2_wages"
                    prefix="$"
                    value={officerW2}
                    onChange={setOfficerW2}
                  />
                  <NumericField
                    label="Filed S-Corp Distributions"
                    fieldCode="scorp_distributions_total"
                    prefix="$"
                    value={dists}
                    onChange={setDists}
                  />
                  <NumericField
                    label="Filed DBP Deductible Contribution"
                    fieldCode="dbp_actual_contribution"
                    prefix="$"
                    value={dbpContrib}
                    onChange={setDbpContrib}
                  />
                </div>
              </div>
            </div>

            <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => setStep('confirm')}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-teal-800 rounded-md hover:bg-teal-900 whitespace-nowrap"
              >
                Review &amp; Confirm Shift ({currentRangeLabel} → {nextRangeLabel})
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="p-5 space-y-4">
              {/* Explicit Window Shift Summary */}
              <div className="p-4 rounded-lg border border-slate-200 bg-slate-50/80 space-y-3">
                <div className="flex items-start gap-2.5">
                  <ShieldAlert className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">
                      Exact Window Shift: {currentRangeLabel} → {nextRangeLabel}
                    </h3>
                    <p className="text-xs text-slate-600 mt-0.5">
                      Confirming will immediately update your active {windowLength}-year planning horizon as follows:
                    </p>
                  </div>
                </div>

                <ul className="space-y-2 text-xs text-slate-700 pl-1">
                  <li className="flex items-start gap-2">
                    <span className="font-mono font-semibold text-slate-500 shrink-0">1.</span>
                    <span>
                      <strong className="text-slate-900">Retire &amp; archive {year1.tax_year}:</strong>{' '}
                      Moves {year1.tax_year} actuals (Taxable Income{' '}
                      <span className="font-mono">{formatCurrency(year1Computed.form_1040_out.taxable_income)}</span>
                      ) out of the active grid into Archived Prior Years.
                    </span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="font-mono font-semibold text-teal-800 shrink-0">2.</span>
                    <span>
                      <strong className="text-slate-900">Advance {year2.tax_year} into the leftmost anchor slot:</strong>{' '}
                      Locks {year2.tax_year} as prior-year actuals with your reconciled filed figures and syncs the Deterministic Engine Verification Checkpoints card to {year2.tax_year}.
                    </span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="font-mono font-semibold text-slate-500 shrink-0">3.</span>
                    <span>
                      <strong className="text-slate-900">Append new projected year {nextYear6}:</strong>{' '}
                      Opens {nextYear6} at the right end of the horizon using your current Setup growth assumptions.
                    </span>
                  </li>
                </ul>
              </div>

              {/* Compact Reconciled Anchor-Year Summary */}
              <div className="rounded-md border border-slate-200 bg-white p-3.5">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-2">
                  Locked {year2.tax_year} Anchor Figures Being Committed
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
                  <div>
                    <div className="text-[10px] text-slate-500">Filed W-2 Wages</div>
                    <div className="font-mono font-semibold text-slate-900">{formatCurrency(w2)}</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500">Filed K-1 Ordinary</div>
                    <div className="font-mono font-semibold text-slate-900">{formatCurrency(k1)}</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500">Filed Taxable Income</div>
                    <div className="font-mono font-semibold text-slate-900">{formatCurrency(taxable)}</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500">Officer W-2 (1120-S)</div>
                    <div className="font-mono font-semibold text-slate-900">{formatCurrency(officerW2)}</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500">S-Corp Distributions</div>
                    <div className="font-mono font-semibold text-slate-900">{formatCurrency(dists)}</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500">DBP Contribution</div>
                    <div className="font-mono font-semibold text-slate-900">{formatCurrency(dbpContrib)}</div>
                  </div>
                </div>
              </div>

              {/* Explicit JSON Backup Reminder Callout */}
              <div
                className={`p-3.5 rounded-md border flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs ${
                  backupExported
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                    : 'bg-amber-50 border-amber-300 text-amber-950'
                }`}
              >
                <div className="flex items-start gap-2">
                  {backupExported ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                  )}
                  <div>
                    <div className="font-semibold">
                      {backupExported
                        ? 'JSON backup exported for your pre-roll plan.'
                        : 'Export a JSON backup before confirming.'}
                    </div>
                    <p className="text-[11px] opacity-90 mt-0.5">
                      {backupExported
                        ? `You can re-import your ${currentRangeLabel} JSON snapshot anytime if you need to revert.`
                        : `Rolling forward changes the active horizon to ${nextRangeLabel} and archives ${year1.tax_year}. Save a JSON backup first if you haven't already.`}
                    </p>
                  </div>
                </div>
                {onExportBackup && (
                  <button
                    type="button"
                    onClick={handleExportBackupClick}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-medium bg-white text-slate-800 border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap shrink-0"
                  >
                    <Download className="w-3.5 h-3.5 text-slate-600" />
                    {backupExported ? 'Export Again' : 'Export JSON Backup'}
                  </button>
                )}
              </div>
            </div>

            <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => setStep('reconcile')}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 rounded-md"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                Back to Edit Figures
              </button>
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onConfirmRoll({
                      w2_wages_total: w2,
                      schedule_k1_ordinary_income: k1,
                      taxable_income: taxable,
                      officer_w2_wages: officerW2,
                      scorp_distributions_total: dists,
                      dbp_actual_contribution: dbpContrib,
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-teal-800 rounded-md hover:bg-teal-900 whitespace-nowrap"
                >
                  Confirm Roll Forward
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
