import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import type {
  ComputedTaxYear,
  LeverDisposition,
  LeverDispositionStatus,
  SetupConfig,
  TaxReductionLeverId,
  TaxYearRecord,
  WorkspaceTab,
} from '../types/tax';
import {
  analyzeActionableTaxReductionYears,
  applyTaxReductionScratchpadToYear,
  countLeverDispositionsForYear,
  getDefaultClosedLeverNote,
  getLeverDisposition,
  simulateTaxReductionScratchpad,
  type TaxReductionScratchpadInput,
} from '../engine/taxReductionLevers';
import { buildEvaluatedClosedLevers } from '../engine/cpaHorizonSummary';
import { formatCompactCurrency, formatCurrency } from '../utils/format';
import { usePrintExport } from '../context/PrintExportContext';

interface TaxReductionLeversDrawerProps {
  setup: SetupConfig;
  years: TaxYearRecord[];
  computed: ComputedTaxYear[];
  onUpdateYear: (taxYear: number, updater: (yr: TaxYearRecord) => TaxYearRecord) => void;
  onSelectYear: (year: number, navigateTo?: WorkspaceTab) => void;
}

const EMPTY_SCRATCHPAD: TaxReductionScratchpadInput = {
  prepaidOpex: 0,
  equipment179: 0,
  billingDeferral: 0,
  extraDbp: 0,
};

function parsePositiveDollar(raw: string): number {
  const cleaned = raw.replace(/[^0-9.]/g, '').trim();
  if (!cleaned) return 0;
  const num = Number(cleaned);
  return Number.isFinite(num) ? Math.max(0, Math.round(num)) : 0;
}

interface LeverDispositionControlsProps {
  taxYear: number;
  leverId: TaxReductionLeverId;
  disposition: LeverDisposition;
  isPrintingScreen: boolean;
  onChangeStatus: (leverId: TaxReductionLeverId, status: LeverDispositionStatus) => void;
  onChangeNote: (leverId: TaxReductionLeverId, note: string) => void;
}

const LeverDispositionControls: React.FC<LeverDispositionControlsProps> = ({
  taxYear,
  leverId,
  disposition,
  isPrintingScreen,
  onChangeStatus,
  onChangeNote,
}) => {
  const isClosed = disposition.status === 'closed';
  const isPlanned = disposition.status === 'planned';
  const [isEditingClosedNote, setIsEditingClosedNote] = useState(false);
  const inputId = `lever-note-${taxYear}-${leverId}`;
  const trimmedNote = disposition.note.trim();

  // Reset inline edit mode when switching years or changing status
  useEffect(() => {
    setIsEditingClosedNote(false);
  }, [taxYear, disposition.status]);

  return (
    <div
      className={`mt-2 pt-2 border-t ${
        isClosed ? 'border-slate-200/80' : 'border-slate-100'
      } space-y-1.5`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          {isClosed ? (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-slate-300 bg-slate-100 text-[10px] font-semibold text-slate-600">
              <CheckCircle2 className="w-3 h-3 text-slate-500 shrink-0" />
              Closed — Reviewed
            </span>
          ) : isPlanned ? (
            <span className="inline-flex items-center px-1.5 py-0.5 rounded border border-teal-200 bg-teal-50 text-[10px] font-semibold text-teal-800">
              Planned
            </span>
          ) : (
            <span className="inline-flex items-center px-1.5 py-0.5 rounded border border-amber-200 bg-amber-50/70 text-[10px] font-medium text-amber-800">
              Open
            </span>
          )}
        </div>

        {!isPrintingScreen && (
          <div
            className="no-print-screen inline-flex items-center rounded border border-slate-200 bg-slate-50 p-0.5"
            role="group"
            aria-label={`Disposition status for ${leverId} in ${taxYear}`}
          >
            {(
              [
                { value: 'open', label: 'Open' },
                { value: 'planned', label: 'Planned' },
                { value: 'closed', label: 'Closed' },
              ] as const
            ).map((opt) => {
              const active = disposition.status === opt.value;
              const activeCls =
                opt.value === 'closed'
                  ? 'bg-slate-700 text-white shadow-xs'
                  : opt.value === 'planned'
                  ? 'bg-teal-700 text-white shadow-xs'
                  : 'bg-white text-slate-900 shadow-xs ring-1 ring-slate-200';
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => onChangeStatus(leverId, opt.value)}
                  className={`px-1.5 py-0.5 text-[10px] font-medium rounded transition-colors ${
                    active ? activeCls : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {isPrintingScreen ? (
        trimmedNote ? (
          <p className="text-[10px] text-slate-600 leading-snug">
            <span className="font-semibold text-slate-700">CPA Rationale:</span> {trimmedNote}
          </p>
        ) : null
      ) : isClosed && trimmedNote && !isEditingClosedNote ? (
        <div className="flex items-start justify-between gap-2 rounded border border-slate-200/90 bg-slate-100/75 px-2.5 py-1.5">
          <p className="text-[11px] text-slate-600 leading-snug">
            <span className="font-semibold text-slate-700">CPA Rationale:</span> {trimmedNote}
          </p>
          <button
            type="button"
            onClick={() => setIsEditingClosedNote(true)}
            className="no-print-screen text-[10px] font-medium text-teal-800 hover:underline whitespace-nowrap shrink-0 mt-0.5"
          >
            Edit note
          </button>
        </div>
      ) : (
        <div className="flex items-center gap-1.5">
          <label
            htmlFor={inputId}
            className={`text-[10px] font-medium whitespace-nowrap shrink-0 ${
              isClosed ? 'text-slate-600' : 'text-slate-400'
            }`}
          >
            {isClosed ? 'CPA Rationale:' : 'CPA Note:'}
          </label>
          <input
            id={inputId}
            type="text"
            autoFocus={isClosed && isEditingClosedNote}
            value={disposition.note}
            onChange={(e) => onChangeNote(leverId, e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === 'Escape') {
                setIsEditingClosedNote(false);
              }
            }}
            onBlur={() => {
              if (isClosed) setIsEditingClosedNote(false);
            }}
            placeholder={
              isClosed
                ? getDefaultClosedLeverNote(leverId)
                : 'Add 1-line CPA rationale or plan note (optional)...'
            }
            className={`w-full px-2 py-1 text-[11px] rounded border transition-colors focus:outline-none ${
              isClosed
                ? 'bg-white border-slate-300 text-slate-700 focus:border-slate-500'
                : 'bg-slate-50/70 border-slate-200 text-slate-700 placeholder:text-slate-400 focus:bg-white focus:border-teal-600'
            }`}
          />
          {isClosed && isEditingClosedNote && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setIsEditingClosedNote(false)}
              className="text-[10px] font-semibold text-teal-800 hover:underline whitespace-nowrap shrink-0"
            >
              Done
            </button>
          )}
        </div>
      )}
    </div>
  );
};

export const TaxReductionLeversDrawer: React.FC<TaxReductionLeversDrawerProps> = ({
  setup,
  years,
  computed,
  onUpdateYear,
  onSelectYear,
}) => {
  const flaggedYears = useMemo(
    () => analyzeActionableTaxReductionYears(setup, years, computed),
    [setup, years, computed]
  );

  const { isPrintingScreen } = usePrintExport();
  const [isOpen, setIsOpen] = useState(false);
  const effectiveIsOpen = isPrintingScreen || isOpen;
  const [activeTaxYear, setActiveTaxYear] = useState<number | null>(null);
  const [scratchByYear, setScratchByYear] = useState<
    Record<number, TaxReductionScratchpadInput>
  >({});
  const [committedNotice, setCommittedNotice] = useState<string | null>(null);

  // Keep selected flagged year valid whenever profile or computed triggers change
  useEffect(() => {
    if (flaggedYears.length === 0) {
      setActiveTaxYear(null);
      return;
    }
    if (
      activeTaxYear === null ||
      !flaggedYears.some((item) => item.taxYear === activeTaxYear)
    ) {
      setActiveTaxYear(flaggedYears[0].taxYear);
    }
  }, [flaggedYears, activeTaxYear]);

  const activeAnalysis =
    flaggedYears.find((item) => item.taxYear === activeTaxYear) ?? flaggedYears[0] ?? null;

  const activeScratch: TaxReductionScratchpadInput = activeAnalysis
    ? scratchByYear[activeAnalysis.taxYear] ?? EMPTY_SCRATCHPAD
    : EMPTY_SCRATCHPAD;

  const simulation = useMemo(() => {
    if (!activeAnalysis) return null;
    return simulateTaxReductionScratchpad(setup, years, computed, activeAnalysis, activeScratch);
  }, [setup, years, computed, activeAnalysis, activeScratch]);

  const yearRecordMap = useMemo(() => {
    const map = new Map<number, TaxYearRecord>();
    for (const yr of years) {
      map.set(yr.tax_year, yr);
    }
    return map;
  }, [years]);

  const closedLeversAcrossHorizon = useMemo(
    () => buildEvaluatedClosedLevers(years),
    [years]
  );

  if (flaggedYears.length === 0 || !activeAnalysis || !simulation) {
    if (isPrintingScreen && closedLeversAcrossHorizon.length > 0) {
      return (
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-800 mb-1">
            Evaluated &amp; Closed Tax Levers ({closedLeversAcrossHorizon.length})
          </h3>
          <p className="text-[11px] text-slate-500 mb-2">
            Tax-reduction levers intentionally passed over with documented CPA rationale across the active horizon.
          </p>
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-300 text-[11px] font-semibold text-slate-600">
                <th className="py-1 pr-3">Tax-Reduction Lever</th>
                <th className="py-1 px-2 whitespace-nowrap">Years</th>
                <th className="py-1 px-2 whitespace-nowrap">Disposition</th>
                <th className="py-1 pl-2">CPA Rationale Note</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {closedLeversAcrossHorizon.map((cl) => (
                <tr key={`${cl.leverId}-${cl.yearRangeLabel}`}>
                  <td className="py-1.5 pr-3 font-semibold text-slate-800">
                    {cl.leverLabel}
                  </td>
                  <td className="py-1.5 px-2 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                    {cl.yearRangeLabel}
                  </td>
                  <td className="py-1.5 px-2 text-slate-600 whitespace-nowrap">
                    {cl.statusLabel}
                  </td>
                  <td className="py-1.5 pl-2 text-slate-700">{cl.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    return null;
  }

  const activeYearRecord = yearRecordMap.get(activeAnalysis.taxYear);
  const activeYearDispositions = activeYearRecord?.lever_dispositions;
  const activeCounts = countLeverDispositionsForYear(
    activeAnalysis,
    setup,
    activeYearDispositions
  );

  // Total open (non-closed) vs closed counts across all flagged years
  const flaggedLeverTotals = flaggedYears.reduce(
    (acc, item) => {
      const c = countLeverDispositionsForYear(
        item,
        setup,
        yearRecordMap.get(item.taxYear)?.lever_dispositions
      );
      acc.open += c.open;
      acc.planned += c.planned;
      acc.closed += c.closed;
      return acc;
    },
    { open: 0, planned: 0, closed: 0 }
  );

  const handleChangeLeverStatus = (
    leverId: TaxReductionLeverId,
    nextStatus: LeverDispositionStatus
  ) => {
    const targetYear = activeAnalysis.taxYear;
    onUpdateYear(targetYear, (prev) => {
      const current = getLeverDisposition(prev.lever_dispositions, leverId);
      const nextNote =
        nextStatus === 'closed' && !current.note.trim()
          ? getDefaultClosedLeverNote(leverId)
          : current.note;
      return {
        ...prev,
        lever_dispositions: {
          ...(prev.lever_dispositions ?? {}),
          [leverId]: {
            status: nextStatus,
            note: nextNote,
            updated_at: new Date().toISOString().slice(0, 10),
          },
        },
      };
    });
  };

  const handleChangeLeverNote = (leverId: TaxReductionLeverId, note: string) => {
    const targetYear = activeAnalysis.taxYear;
    onUpdateYear(targetYear, (prev) => {
      const current = getLeverDisposition(prev.lever_dispositions, leverId);
      return {
        ...prev,
        lever_dispositions: {
          ...(prev.lever_dispositions ?? {}),
          [leverId]: {
            status: current.status,
            note,
            updated_at: new Date().toISOString().slice(0, 10),
          },
        },
      };
    });
  };

  const getDisp = (leverId: TaxReductionLeverId): LeverDisposition =>
    getLeverDisposition(activeYearDispositions, leverId);

  const prepaidDisp = getDisp('prepaid_opex');
  const equipDisp = getDisp('equipment_179');
  const billingDisp = getDisp('billing_deferral');
  const emp401kDisp = getDisp('employee_401k_room');
  const dbpDisp = getDisp('dbp_top_up');
  const er401kDisp = getDisp('employer_401k_ps');

  const updateScratchField = (
    field: keyof TaxReductionScratchpadInput,
    value: number
  ) => {
    setCommittedNotice(null);
    setScratchByYear((prev) => ({
      ...prev,
      [activeAnalysis.taxYear]: {
        ...(prev[activeAnalysis.taxYear] ?? EMPTY_SCRATCHPAD),
        [field]: Math.max(0, Math.round(value)),
      },
    }));
  };

  const resetActiveScratch = () => {
    setCommittedNotice(null);
    setScratchByYear((prev) => ({
      ...prev,
      [activeAnalysis.taxYear]: { ...EMPTY_SCRATCHPAD },
    }));
  };

  const handleQuickFillToClearCliff = () => {
    const gap = activeAnalysis.magiOverIrmaaCliff;
    if (gap <= 0) return;
    setCommittedNotice(null);
    // Prefer filing-deadline DBP Top-Up room first (zero cash-flow distortion before Dec 31),
    // then fill any remainder with cash-basis Prepaid OpEx when S-Corp is active.
    const dbpRoom = activeAnalysis.dbpTopUp.visible ? activeAnalysis.dbpTopUp.remainingRoom : 0;
    const targetBuffer = gap + 500;
    const dbpFill = Math.min(dbpRoom, targetBuffer);
    const remainder = Math.max(0, targetBuffer - dbpFill);
    const prepaidFill = setup.has_scorp ? remainder : 0;

    setScratchByYear((prev) => ({
      ...prev,
      [activeAnalysis.taxYear]: {
        prepaidOpex: prepaidFill,
        equipment179: 0,
        billingDeferral: 0,
        extraDbp: dbpFill,
      },
    }));
  };

  const handleCommitScratchpad = () => {
    if (simulation.totalReductionAttempted <= 0) return;
    const targetYear = activeAnalysis.taxYear;
    const appliedScratch: TaxReductionScratchpadInput = {
      prepaidOpex: activeScratch.prepaidOpex,
      equipment179: activeScratch.equipment179,
      billingDeferral: activeScratch.billingDeferral,
      extraDbp: activeAnalysis.dbpTopUp.visible ? activeScratch.extraDbp : 0,
    };

    onUpdateYear(targetYear, (prev) =>
      applyTaxReductionScratchpadToYear(
        prev,
        setup,
        activeAnalysis.currentEffectiveOpex,
        appliedScratch
      )
    );

    const parts: string[] = [];
    if (appliedScratch.prepaidOpex > 0) {
      parts.push(`+${formatCurrency(appliedScratch.prepaidOpex)} prepaid OpEx`);
    }
    if (appliedScratch.equipment179 > 0) {
      parts.push(`+${formatCurrency(appliedScratch.equipment179)} equipment/§179`);
    }
    if (appliedScratch.billingDeferral > 0) {
      parts.push(`-${formatCurrency(appliedScratch.billingDeferral)} deferred billing`);
    }
    if (appliedScratch.extraDbp > 0) {
      parts.push(`+${formatCurrency(appliedScratch.extraDbp)} DBP top-up`);
    }

    setScratchByYear((prev) => ({
      ...prev,
      [targetYear]: { ...EMPTY_SCRATCHPAD },
    }));
    setCommittedNotice(`Committed to ${targetYear} plan: ${parts.join(', ')}.`);
  };

  // Progress bar scale: anchor bar width so IRMAA cliff marker sits cleanly around ~75%–85% of bar
  const cliffThreshold = Math.max(1, simulation.irmaaCliffThreshold);
  const maxBarScale = Math.max(
    cliffThreshold * 1.25,
    simulation.baselineMagi * 1.05,
    simulation.projectedMagi * 1.05
  );
  const cliffMarkerPct = Math.min(96, Math.max(10, (cliffThreshold / maxBarScale) * 100));
  const projectedBarPct = Math.min(100, Math.max(0, (simulation.projectedMagi / maxBarScale) * 100));
  const baselineMarkerPct = Math.min(100, Math.max(0, (simulation.baselineMagi / maxBarScale) * 100));

  const irmaaFlaggedCount = flaggedYears.filter((y) =>
    y.triggers.some((t) => t.kind === 'irmaa_cliff')
  ).length;
  const seniorFlaggedCount = flaggedYears.filter((y) =>
    y.triggers.some((t) => t.kind === 'senior_phaseout')
  ).length;
  const bracketFlaggedCount = flaggedYears.filter((y) =>
    y.triggers.some((t) => t.kind === 'bracket_jump')
  ).length;

  const hasAnyScratchInput = simulation.totalReductionAttempted > 0;

  return (
    <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
      {/* Collapsible Drawer Header */}
      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        aria-expanded={effectiveIsOpen}
        className="w-full px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-left bg-slate-50/70 hover:bg-slate-50 transition-colors"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          {effectiveIsOpen ? (
            <ChevronDown className="no-print-screen w-4 h-4 text-teal-700 shrink-0" />
          ) : (
            <ChevronRight className="no-print-screen w-4 h-4 text-teal-700 shrink-0" />
          )}
          <SlidersHorizontal className="w-4 h-4 text-teal-700 shrink-0" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold text-slate-900">
                Actionable Tax-Reduction Levers
              </span>
              <span className="text-[11px] font-mono font-medium text-teal-800 bg-teal-50 border border-teal-200 rounded px-1.5 py-0.5">
                {flaggedYears.length} unlocked {flaggedYears.length === 1 ? 'year' : 'years'} flagged (
                {flaggedYears.map((y) => y.taxYear).join(', ')})
              </span>
              <span className="text-[11px] font-mono text-slate-600 bg-white border border-slate-200 rounded px-1.5 py-0.5">
                {activeCounts.open} open
                {activeCounts.planned > 0 ? ` · ${activeCounts.planned} planned` : ''}
                {activeCounts.closed > 0 ? ` · ${activeCounts.closed} closed` : ''}
                {' '}({activeAnalysis.taxYear})
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              {[
                irmaaFlaggedCount > 0 ? `${irmaaFlaggedCount} IRMAA Cliff` : null,
                seniorFlaggedCount > 0 ? `${seniorFlaggedCount} Senior Phaseout` : null,
                bracketFlaggedCount > 0 ? `${bracketFlaggedCount} Bracket Jump` : null,
              ]
                .filter(Boolean)
                .join(' · ')}{' '}
              — Deadline-grouped deductions &amp; live AGI vs. IRMAA scratchpad
              {flaggedLeverTotals.closed > 0
                ? ` · ${flaggedLeverTotals.closed} closed lever ${
                    flaggedLeverTotals.closed === 1 ? 'disposition' : 'dispositions'
                  } excluded from open counts`
                : ''}
            </p>
          </div>
        </div>
        <span className="no-print-screen text-xs font-medium text-teal-800 whitespace-nowrap shrink-0">
          {effectiveIsOpen ? 'Collapse drawer' : 'Open levers & scratchpad'}
        </span>
      </button>

      {/* Collapsible Drawer Body */}
      {effectiveIsOpen && (
        <div className="border-t border-slate-200 p-4 sm:p-5 space-y-5">
          {/* Flagged Unlocked Year Selector + Active Trigger Summary */}
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-3 border-b border-slate-100">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-medium text-slate-500 mr-1">
                Unlocked Flagged Years:
              </span>
              {flaggedYears.map((item) => {
                const selected = item.taxYear === activeAnalysis.taxYear;
                const hasIrmaa = item.triggers.some((t) => t.kind === 'irmaa_cliff');
                const yrCounts = countLeverDispositionsForYear(
                  item,
                  setup,
                  yearRecordMap.get(item.taxYear)?.lever_dispositions
                );
                return (
                  <button
                    key={item.taxYear}
                    type="button"
                    onClick={() => {
                      setCommittedNotice(null);
                      setActiveTaxYear(item.taxYear);
                    }}
                    title={`${item.taxYear}: ${yrCounts.open} open, ${yrCounts.planned} planned, ${yrCounts.closed} closed`}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-mono font-semibold rounded-md border transition-colors ${
                      selected
                        ? 'bg-teal-800 text-white border-teal-800'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    <span>{item.taxYear}</span>
                    <span
                      className={`text-[10px] font-normal px-1 rounded ${
                        selected
                          ? 'bg-teal-900/60 text-teal-100'
                          : 'bg-slate-100 text-slate-500'
                      }`}
                    >
                      {yrCounts.open} open
                    </span>
                    {hasIrmaa && (
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          selected ? 'bg-amber-300' : 'bg-red-500'
                        }`}
                        aria-hidden="true"
                      />
                    )}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {activeAnalysis.triggers.map((trig) => (
                <span
                  key={trig.kind}
                  title={trig.detail}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded border ${
                    trig.severity === 'danger'
                      ? 'bg-red-50 text-red-800 border-red-200'
                      : 'bg-amber-50 text-amber-800 border-amber-200'
                  }`}
                >
                  <AlertTriangle className="w-3 h-3 shrink-0" />
                  <span>{trig.label}</span>
                </span>
              ))}
            </div>
          </div>

          {committedNotice && (
            <div className="px-3 py-2 rounded-md bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                <span>{committedNotice}</span>
              </div>
              <button
                type="button"
                onClick={() => setCommittedNotice(null)}
                className="text-[11px] font-medium text-emerald-800 hover:underline"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* 1. Dynamic Levers Grouped by Statutory Deadline */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Column A: Before Dec 31 (Cash-Basis) */}
            <div className="border border-slate-200 rounded-lg p-4 bg-slate-50/40 space-y-3">
              <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-200">
                <div className="flex items-center gap-1.5">
                  <Clock className="w-4 h-4 text-amber-700 shrink-0" />
                  <h3 className="text-xs font-semibold text-slate-900 uppercase tracking-wide">
                    Before Dec 31, {activeAnalysis.taxYear} (Cash-Basis)
                  </h3>
                </div>
                <span className="text-[10px] font-mono text-amber-800 bg-amber-50 border border-amber-200 rounded px-1.5 py-0.5">
                  Hard Year-End Cutoff
                </span>
              </div>

              <div className="space-y-2.5 text-xs">
                {setup.has_scorp && (
                  <>
                    <div
                      className={`rounded-md p-2.5 border transition-colors ${
                        prepaidDisp.status === 'closed'
                          ? 'bg-slate-50/90 border-slate-200/80'
                          : 'bg-white border-slate-200'
                      }`}
                    >
                      <div className="flex items-baseline justify-between gap-2">
                        <span
                          className={`font-semibold ${
                            prepaidDisp.status === 'closed'
                              ? 'text-slate-600'
                              : 'text-slate-900'
                          }`}
                        >
                          Prepaid Operating Expenses (IRS 12-Month Rule)
                        </span>
                        <span
                          className={`font-mono text-[11px] tabular-nums ${
                            prepaidDisp.status === 'closed'
                              ? 'text-slate-400'
                              : 'text-slate-600'
                          }`}
                        >
                          Curr OpEx {formatCurrency(activeAnalysis.currentEffectiveOpex)}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 mt-1 leading-relaxed">
                        Accelerate recurring subscriptions, insurance, rent, or professional retainers covering ≤12 months (Treas. Reg. §1.263(a)-4(f)) paid before Dec 31 to lower {activeAnalysis.taxYear} K-1 income dollar-for-dollar.
                      </p>
                      <LeverDispositionControls
                        taxYear={activeAnalysis.taxYear}
                        leverId="prepaid_opex"
                        disposition={prepaidDisp}
                        isPrintingScreen={isPrintingScreen}
                        onChangeStatus={handleChangeLeverStatus}
                        onChangeNote={handleChangeLeverNote}
                      />
                    </div>

                    <div
                      className={`rounded-md p-2.5 border transition-colors ${
                        equipDisp.status === 'closed'
                          ? 'bg-slate-50/90 border-slate-200/80'
                          : 'bg-white border-slate-200'
                      }`}
                    >
                      <div className="flex items-baseline justify-between gap-2">
                        <span
                          className={`font-semibold ${
                            equipDisp.status === 'closed'
                              ? 'text-slate-600'
                              : 'text-slate-900'
                          }`}
                        >
                          Equipment / Tech (De Minimis &amp; IRC §179)
                        </span>
                        <span
                          className={`font-mono text-[11px] tabular-nums ${
                            equipDisp.status === 'closed'
                              ? 'text-slate-400'
                              : 'text-slate-600'
                          }`}
                        >
                          §179 K-1 Limit {formatCurrency(Math.max(0, activeAnalysis.currentK1OrdinaryIncome))}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 mt-1 leading-relaxed">
                        Expense hardware/software placed in service by Dec 31 via De Minimis Safe Harbor (up to $2,500/invoice) or immediate IRC §179 expensing up to positive business income.
                      </p>
                      <LeverDispositionControls
                        taxYear={activeAnalysis.taxYear}
                        leverId="equipment_179"
                        disposition={equipDisp}
                        isPrintingScreen={isPrintingScreen}
                        onChangeStatus={handleChangeLeverStatus}
                        onChangeNote={handleChangeLeverNote}
                      />
                    </div>

                    <div
                      className={`rounded-md p-2.5 border transition-colors ${
                        billingDisp.status === 'closed'
                          ? 'bg-slate-50/90 border-slate-200/80'
                          : 'bg-white border-slate-200'
                      }`}
                    >
                      <div className="flex items-baseline justify-between gap-2">
                        <span
                          className={`font-semibold ${
                            billingDisp.status === 'closed'
                              ? 'text-slate-600'
                              : 'text-slate-900'
                          }`}
                        >
                          Billing / Collection Deferral
                        </span>
                        <span
                          className={`font-mono text-[11px] tabular-nums ${
                            billingDisp.status === 'closed'
                              ? 'text-slate-400'
                              : 'text-slate-600'
                          }`}
                        >
                          Rev {formatCurrency(activeAnalysis.currentGrossRevenue)}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 mt-1 leading-relaxed">
                        Delay late-December invoicing so cash clears in January {activeAnalysis.taxYear + 1}.
                        {activeAnalysis.nextYearTaxYear !== null &&
                          activeAnalysis.nextYearMagiHeadroomToCliff !== null && (
                            <>
                              {' '}
                              {activeAnalysis.nextYearMagiHeadroomToCliff > 0 ? (
                                <span
                                  className={
                                    billingDisp.status === 'closed'
                                      ? 'text-slate-500 font-medium'
                                      : 'text-emerald-700 font-medium'
                                  }
                                >
                                  {activeAnalysis.nextYearTaxYear} has{' '}
                                  {formatCurrency(activeAnalysis.nextYearMagiHeadroomToCliff)} IRMAA
                                  cliff room to absorb shifted receipts.
                                </span>
                              ) : (
                                <span
                                  className={
                                    billingDisp.status === 'closed'
                                      ? 'text-slate-500 font-medium'
                                      : 'text-amber-700 font-medium'
                                  }
                                >
                                  Note: {activeAnalysis.nextYearTaxYear} is already above its IRMAA
                                  cliff.
                                </span>
                              )}
                            </>
                          )}
                      </p>
                      <LeverDispositionControls
                        taxYear={activeAnalysis.taxYear}
                        leverId="billing_deferral"
                        disposition={billingDisp}
                        isPrintingScreen={isPrintingScreen}
                        onChangeStatus={handleChangeLeverStatus}
                        onChangeNote={handleChangeLeverNote}
                      />
                    </div>
                  </>
                )}

                {activeAnalysis.employee401k.enabled && (
                  <div
                    className={`rounded-md p-2.5 border transition-colors ${
                      emp401kDisp.status === 'closed'
                        ? 'bg-slate-50/90 border-slate-200/80'
                        : 'bg-white border-slate-200'
                    }`}
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <span
                        className={`font-semibold ${
                          emp401kDisp.status === 'closed'
                            ? 'text-slate-600'
                            : 'text-slate-900'
                        }`}
                      >
                        Remaining Employee 401(k) Room (§402(g) + Catch-Up)
                      </span>
                      <span
                        className={`font-mono text-[11px] font-semibold tabular-nums ${
                          emp401kDisp.status === 'closed'
                            ? 'text-slate-400'
                            : activeAnalysis.employee401k.remainingAtCurrentW2 > 0
                            ? 'text-teal-800'
                            : 'text-slate-500'
                        }`}
                      >
                        {formatCurrency(activeAnalysis.employee401k.remainingAtCurrentW2)} unused
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 mt-1 leading-relaxed">
                      Scheduled deferrals:{' '}
                      <span className="font-mono text-slate-700">
                        {formatCurrency(activeAnalysis.employee401k.currentUsedTotal)}
                      </span>{' '}
                      of{' '}
                      <span className="font-mono text-slate-700">
                        {formatCurrency(activeAnalysis.employee401k.statutoryCapTotal)}
                      </span>{' '}
                      statutory household cap.
                      {activeAnalysis.employee401k.remainingAtCurrentW2 === 0 &&
                        activeAnalysis.employee401k.remainingStatutoryWithHigherW2 > 0 && (
                          <>
                            {' '}
                            Fully maximized at current W-2 net of FICA (
                            <span className="font-mono text-slate-700">
                              {formatCurrency(
                                activeAnalysis.employee401k.remainingStatutoryWithHigherW2
                              )}
                            </span>{' '}
                            statutory cap remains if W-2 payroll is increased before Dec 31).
                          </>
                        )}
                    </p>
                    <LeverDispositionControls
                      taxYear={activeAnalysis.taxYear}
                      leverId="employee_401k_room"
                      disposition={emp401kDisp}
                      isPrintingScreen={isPrintingScreen}
                      onChangeStatus={handleChangeLeverStatus}
                      onChangeNote={handleChangeLeverNote}
                    />
                  </div>
                )}

                {!setup.has_scorp && !activeAnalysis.employee401k.enabled && (
                  <div className="bg-white border border-slate-200 rounded-md p-2.5 text-[11px] text-slate-500">
                    Enable S-Corp or 401(k)/IRA modules in Setup to unlock cash-basis entity and payroll deferral levers.
                  </div>
                )}
              </div>
            </div>

            {/* Column B: Before Filing / Extension Deadline */}
            <div className="border border-slate-200 rounded-lg p-4 bg-slate-50/40 space-y-3">
              <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-200">
                <div className="flex items-center gap-1.5">
                  <CalendarClock className="w-4 h-4 text-teal-700 shrink-0" />
                  <h3 className="text-xs font-semibold text-slate-900 uppercase tracking-wide">
                    Before Filing / Extension ({activeAnalysis.taxYear + 1})
                  </h3>
                </div>
                <span className="text-[10px] font-mono text-teal-800 bg-teal-50 border border-teal-200 rounded px-1.5 py-0.5">
                  IRC §404(a)(6) Window
                </span>
              </div>

              <div className="space-y-2.5 text-xs">
                {/* DBP Top-Up: Auto-hidden whenever DBP is inactive, terminated, or frozen */}
                {activeAnalysis.dbpTopUp.visible && (
                  <div
                    className={`rounded-md p-3 border transition-colors ${
                      dbpDisp.status === 'closed'
                        ? 'bg-slate-50/90 border-slate-200/80'
                        : 'bg-white border-teal-200'
                    }`}
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <span
                        className={`font-semibold ${
                          dbpDisp.status === 'closed'
                            ? 'text-slate-600'
                            : 'text-slate-900'
                        }`}
                      >
                        DBP Top-Up (IRC §404(a)(6))
                      </span>
                      <span
                        className={`font-mono text-xs font-semibold tabular-nums ${
                          dbpDisp.status === 'closed'
                            ? 'text-slate-400'
                            : 'text-teal-800'
                        }`}
                      >
                        {formatCurrency(activeAnalysis.dbpTopUp.remainingRoom)} room
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-600 mt-1 leading-relaxed">
                      Live Actuarial Waterfall (Plan Yr {activeAnalysis.dbpTopUp.planYear} ·{' '}
                      <span className="capitalize">{activeAnalysis.dbpTopUp.dbpStatus}</span>):
                      Planned{' '}
                      <span className="font-mono text-slate-800">
                        {formatCurrency(activeAnalysis.dbpTopUp.plannedDbp)}
                      </span>{' '}
                      vs. Dynamic §404 Max{' '}
                      <span className="font-mono text-slate-800">
                        {formatCurrency(activeAnalysis.dbpTopUp.dynamic404Max)}
                      </span>
                      . Fundable up to the S-Corp return filing or extension deadline without year-end cash rush.
                    </p>
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                      {activeAnalysis.dbpTopUp.headroomToCeiling < -1 ? (
                        <span className="text-[10px] font-mono font-medium text-red-700">
                          §415(b) Ceiling: $0 room (+
                          {formatCurrency(Math.abs(activeAnalysis.dbpTopUp.headroomToCeiling))} over)
                        </span>
                      ) : (
                        <span className="text-[10px] font-mono text-slate-500">
                          §415(b) Ceiling Room:{' '}
                          {formatCurrency(Math.max(0, activeAnalysis.dbpTopUp.headroomToCeiling))}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => onSelectYear(activeAnalysis.taxYear, 'dbp')}
                        className="text-[11px] font-medium text-teal-800 hover:underline"
                      >
                        Open DBP Waterfall →
                      </button>
                    </div>
                    <LeverDispositionControls
                      taxYear={activeAnalysis.taxYear}
                      leverId="dbp_top_up"
                      disposition={dbpDisp}
                      isPrintingScreen={isPrintingScreen}
                      onChangeStatus={handleChangeLeverStatus}
                      onChangeNote={handleChangeLeverNote}
                    />
                  </div>
                )}

                {activeAnalysis.employer401k.enabled && (
                  <div
                    className={`rounded-md p-3 border transition-colors ${
                      er401kDisp.status === 'closed'
                        ? 'bg-slate-50/90 border-slate-200/80'
                        : 'bg-white border-slate-200'
                    }`}
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <span
                        className={`font-semibold ${
                          er401kDisp.status === 'closed'
                            ? 'text-slate-600'
                            : 'text-slate-900'
                        }`}
                      >
                        Remaining Employer 401(k) Profit-Sharing Cap
                      </span>
                      <span
                        className={`font-mono text-xs font-semibold tabular-nums ${
                          er401kDisp.status === 'closed'
                            ? 'text-slate-400'
                            : activeAnalysis.employer401k.remainingRoomDollars > 0
                            ? 'text-teal-800'
                            : 'text-slate-500'
                        }`}
                      >
                        {formatCurrency(activeAnalysis.employer401k.remainingRoomDollars)} room
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-600 mt-1 leading-relaxed">
                      Scheduled:{' '}
                      <span className="font-mono text-slate-800">
                        {formatCurrency(activeAnalysis.employer401k.currentUsedDollars)}
                      </span>{' '}
                      (
                      {activeAnalysis.employer401k.cappedBy415c &&
                      activeAnalysis.employer401k.effectiveRate !== undefined
                        ? `${Number((activeAnalysis.employer401k.effectiveRate * 100).toFixed(1))}% eff. · §415(c) cap`
                        : `${Number((activeAnalysis.employer401k.appliedRate * 100).toFixed(1))}%`}
                      ) vs.{' '}
                      <span className="font-mono text-slate-800">
                        {formatCurrency(activeAnalysis.employer401k.statutoryMaxDollars)}
                      </span>{' '}
                      statutory max (
                      {Math.round(activeAnalysis.employer401k.statutoryMaxRate * 100)}% cap
                      {activeAnalysis.employer401k.cappedByActiveDbp
                        ? ' under IRC §404(a)(7) while DBP is active'
                        : ' post-DBP subject to §415(c)'}
                      ).
                    </p>
                    {!activeAnalysis.employer401k.cappedByActiveDbp &&
                      activeAnalysis.employer401k.remainingRoomDollars > 0 && (
                        <div className="mt-1.5 flex justify-end">
                          <button
                            type="button"
                            onClick={() => onSelectYear(activeAnalysis.taxYear, 'setup')}
                            className="text-[11px] font-medium text-teal-800 hover:underline"
                          >
                            Adjust Post-DBP Profit-Sharing % in Setup →
                          </button>
                        </div>
                      )}
                    <LeverDispositionControls
                      taxYear={activeAnalysis.taxYear}
                      leverId="employer_401k_ps"
                      disposition={er401kDisp}
                      isPrintingScreen={isPrintingScreen}
                      onChangeStatus={handleChangeLeverStatus}
                      onChangeNote={handleChangeLeverNote}
                    />
                  </div>
                )}

                {!activeAnalysis.dbpTopUp.visible && !activeAnalysis.employer401k.enabled && (
                  <div className="bg-white border border-slate-200 rounded-md p-3 text-[11px] text-slate-500">
                    No post-year-end retirement contribution room is active for {activeAnalysis.taxYear}
                    {setup.has_dbp ? ' (DBP is terminated or frozen in this year)' : ''}. Use cash-basis levers before Dec 31.
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Print-mode CPA Summary Table for Screen Vector PDF Export */}
          {isPrintingScreen && closedLeversAcrossHorizon.length > 0 && (
            <div className="border border-slate-200 rounded-lg p-3.5 bg-slate-50/70">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-800 mb-1">
                Evaluated &amp; Closed Tax Levers ({closedLeversAcrossHorizon.length})
              </h3>
              <p className="text-[11px] text-slate-500 mb-2">
                Tax-reduction levers intentionally passed over with documented CPA rationale across the active horizon.
              </p>
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-300 text-[11px] font-semibold text-slate-600">
                    <th className="py-1 pr-3">Tax-Reduction Lever</th>
                    <th className="py-1 px-2 whitespace-nowrap">Years</th>
                    <th className="py-1 px-2 whitespace-nowrap">Disposition</th>
                    <th className="py-1 pl-2">CPA Rationale Note</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {closedLeversAcrossHorizon.map((cl) => (
                    <tr key={`${cl.leverId}-${cl.yearRangeLabel}`}>
                      <td className="py-1.5 pr-3 font-semibold text-slate-800">
                        {cl.leverLabel}
                      </td>
                      <td className="py-1.5 px-2 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                        {cl.yearRangeLabel}
                      </td>
                      <td className="py-1.5 px-2 text-slate-600 whitespace-nowrap">
                        {cl.statusLabel}
                      </td>
                      <td className="py-1.5 pl-2 text-slate-700">{cl.note}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* 2. Quick-Test Scratchpad with Live AGI vs. IRMAA Cliff Progress Bar */}
          <div className="border border-teal-200/80 rounded-lg p-4 bg-teal-50/30 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-teal-700 shrink-0" />
                <div>
                  <h3 className="text-xs font-semibold text-slate-900">
                    Quick-Test Scratchpad ({activeAnalysis.taxYear}) — Test Before Committing
                  </h3>
                  <p className="text-[11px] text-slate-600">
                    Runs the live 7-year tax engine in sandbox mode to preview MAGI vs. the{' '}
                    {simulation.irmaaCoverageYear} IRMAA cliff, Senior Deduction recovery, and total tax savings.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {activeAnalysis.magiOverIrmaaCliff > 0 &&
                  (setup.has_scorp || activeAnalysis.dbpTopUp.visible) && (
                    <button
                      type="button"
                      onClick={handleQuickFillToClearCliff}
                      className="px-2.5 py-1 text-[11px] font-medium text-teal-900 bg-white border border-teal-300 rounded hover:bg-teal-50 transition-colors whitespace-nowrap"
                    >
                      Auto-fill to clear cliff
                    </button>
                  )}
                {hasAnyScratchInput && (
                  <button
                    type="button"
                    onClick={resetActiveScratch}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-slate-600 bg-white border border-slate-200 rounded hover:bg-slate-50 transition-colors whitespace-nowrap"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Reset
                  </button>
                )}
              </div>
            </div>

            {/* Scratchpad Numeric Inputs */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {setup.has_scorp && (
                <>
                  <div className="bg-white border border-slate-200 rounded-md p-2.5">
                    <label
                      htmlFor={`scratch-prepaid-${activeAnalysis.taxYear}`}
                      className="block text-[11px] font-medium text-slate-700 mb-1"
                    >
                      Prepaid OpEx (Before Dec 31)
                    </label>
                    <div className="relative">
                      <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-slate-400 font-mono">
                        $
                      </span>
                      <input
                        id={`scratch-prepaid-${activeAnalysis.taxYear}`}
                        type="text"
                        inputMode="numeric"
                        value={activeScratch.prepaidOpex === 0 ? '' : String(activeScratch.prepaidOpex)}
                        placeholder="0"
                        onChange={(e) =>
                          updateScratchField('prepaidOpex', parsePositiveDollar(e.target.value))
                        }
                        className="w-full pl-6 pr-2 py-1 text-xs font-mono tabular-nums text-right text-slate-900 bg-slate-50 border border-slate-300 rounded focus:bg-white focus:border-teal-700 focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="bg-white border border-slate-200 rounded-md p-2.5">
                    <label
                      htmlFor={`scratch-equip-${activeAnalysis.taxYear}`}
                      className="block text-[11px] font-medium text-slate-700 mb-1"
                    >
                      Equipment / Tech §179 (Dec 31)
                    </label>
                    <div className="relative">
                      <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-slate-400 font-mono">
                        $
                      </span>
                      <input
                        id={`scratch-equip-${activeAnalysis.taxYear}`}
                        type="text"
                        inputMode="numeric"
                        value={activeScratch.equipment179 === 0 ? '' : String(activeScratch.equipment179)}
                        placeholder="0"
                        onChange={(e) =>
                          updateScratchField('equipment179', parsePositiveDollar(e.target.value))
                        }
                        className="w-full pl-6 pr-2 py-1 text-xs font-mono tabular-nums text-right text-slate-900 bg-slate-50 border border-slate-300 rounded focus:bg-white focus:border-teal-700 focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="bg-white border border-slate-200 rounded-md p-2.5">
                    <label
                      htmlFor={`scratch-defer-${activeAnalysis.taxYear}`}
                      className="block text-[11px] font-medium text-slate-700 mb-1"
                    >
                      Billing Deferral (Dec 31)
                    </label>
                    <div className="relative">
                      <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-slate-400 font-mono">
                        $
                      </span>
                      <input
                        id={`scratch-defer-${activeAnalysis.taxYear}`}
                        type="text"
                        inputMode="numeric"
                        value={
                          activeScratch.billingDeferral === 0
                            ? ''
                            : String(activeScratch.billingDeferral)
                        }
                        placeholder="0"
                        onChange={(e) =>
                          updateScratchField('billingDeferral', parsePositiveDollar(e.target.value))
                        }
                        className="w-full pl-6 pr-2 py-1 text-xs font-mono tabular-nums text-right text-slate-900 bg-slate-50 border border-slate-300 rounded focus:bg-white focus:border-teal-700 focus:outline-none"
                      />
                    </div>
                  </div>
                </>
              )}

              {activeAnalysis.dbpTopUp.visible && (
                <div className="bg-white border border-teal-200 rounded-md p-2.5">
                  <div className="flex items-center justify-between gap-1 mb-1">
                    <label
                      htmlFor={`scratch-dbp-${activeAnalysis.taxYear}`}
                      className="text-[11px] font-medium text-slate-700"
                    >
                      Extra DBP Top-Up (§404(a)(6))
                    </label>
                    {activeAnalysis.dbpTopUp.remainingRoom > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          updateScratchField('extraDbp', activeAnalysis.dbpTopUp.remainingRoom)
                        }
                        className="text-[10px] font-mono text-teal-800 hover:underline whitespace-nowrap"
                      >
                        Max {formatCompactCurrency(activeAnalysis.dbpTopUp.remainingRoom)}
                      </button>
                    )}
                  </div>
                  <div className="relative">
                    <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-slate-400 font-mono">
                      $
                    </span>
                    <input
                      id={`scratch-dbp-${activeAnalysis.taxYear}`}
                      type="text"
                      inputMode="numeric"
                      value={activeScratch.extraDbp === 0 ? '' : String(activeScratch.extraDbp)}
                      placeholder="0"
                      onChange={(e) =>
                        updateScratchField('extraDbp', parsePositiveDollar(e.target.value))
                      }
                      className={`w-full pl-6 pr-2 py-1 text-xs font-mono tabular-nums text-right text-slate-900 bg-slate-50 border rounded focus:bg-white focus:outline-none ${
                        simulation.exceedsDbpRoom
                          ? 'border-red-400 focus:border-red-600'
                          : 'border-slate-300 focus:border-teal-700'
                      }`}
                    />
                  </div>
                  {simulation.exceedsDbpRoom && (
                    <p className="text-[10px] text-red-700 mt-1">
                      Exceeds live Dynamic §404 room ({formatCurrency(activeAnalysis.dbpTopUp.remainingRoom)})
                    </p>
                  )}
                </div>
              )}
            </div>

            {/* Live Progress Bar: Projected AGI / MAGI vs. IRMAA Cliff */}
            <div className="bg-white border border-slate-200 rounded-md p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div className="text-xs font-semibold text-slate-900">
                  Projected {activeAnalysis.taxYear} MAGI vs. {simulation.irmaaCoverageYear} IRMAA Tier 1 Cliff (
                  <span className="font-mono">{formatCurrency(simulation.irmaaCliffThreshold)}</span>)
                </div>
                <div className="flex items-center gap-2 text-xs font-mono tabular-nums">
                  {hasAnyScratchInput && (
                    <span className="text-slate-400 line-through">
                      {formatCurrency(simulation.baselineMagi)}
                    </span>
                  )}
                  <span
                    className={`font-semibold ${
                      simulation.cliffCleared ? 'text-emerald-700' : 'text-red-700'
                    }`}
                  >
                    {formatCurrency(simulation.projectedMagi)}
                  </span>
                  <span
                    className={`px-1.5 py-0.5 rounded text-[10px] font-sans font-semibold border ${
                      simulation.cliffCleared
                        ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                        : 'bg-red-50 text-red-800 border-red-200'
                    }`}
                  >
                    {simulation.cliffCleared
                      ? `Shielded · ${formatCurrency(
                          simulation.irmaaCliffThreshold - simulation.projectedMagi
                        )} below cliff`
                      : `Over cliff by ${formatCurrency(simulation.projectedOverCliff)}`}
                  </span>
                </div>
              </div>

              {/* Horizontal Bar Track with IRMAA Cliff Marker & Baseline Ghost Marker */}
              <div className="relative pt-1 pb-4">
                <div
                  className="h-3 w-full bg-slate-100 rounded-full overflow-hidden border border-slate-200 relative"
                  role="progressbar"
                  aria-label={`Projected ${activeAnalysis.taxYear} MAGI vs ${simulation.irmaaCoverageYear} IRMAA cliff`}
                  aria-valuenow={simulation.projectedMagi}
                  aria-valuemin={0}
                  aria-valuemax={Math.round(maxBarScale)}
                >
                  <div
                    style={{ width: `${projectedBarPct}%` }}
                    className={`h-full transition-all duration-200 ${
                      simulation.cliffCleared ? 'bg-emerald-600' : 'bg-amber-500'
                    }`}
                  />
                </div>

                {/* Baseline Ghost Marker when testing reductions */}
                {hasAnyScratchInput && simulation.magiDelta < 0 && (
                  <div
                    style={{ left: `${baselineMarkerPct}%` }}
                    title={`Baseline MAGI: ${formatCurrency(simulation.baselineMagi)}`}
                    className="absolute top-0.5 h-4 w-0.5 bg-slate-400 -translate-x-1/2 pointer-events-none"
                  />
                )}

                {/* IRMAA Cliff Vertical Marker */}
                <div
                  style={{ left: `${cliffMarkerPct}%` }}
                  className="absolute top-0 h-4 w-0.5 bg-slate-900 -translate-x-1/2 pointer-events-none"
                >
                  <div className="absolute top-4 left-1/2 -translate-x-1/2 text-[10px] font-mono font-semibold text-slate-700 whitespace-nowrap">
                    Cliff {formatCompactCurrency(simulation.irmaaCliffThreshold)}
                  </div>
                </div>
              </div>

              {/* Live Impact Readout Strip + Commit CTA */}
              <div className="pt-2 border-t border-slate-100 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 flex-1 text-xs">
                  <div>
                    <div className="text-[10px] text-slate-500">Projected AGI</div>
                    <div className="font-mono font-semibold text-slate-900 tabular-nums">
                      {formatCurrency(simulation.projectedAgi)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500">Est. Tax Savings</div>
                    <div
                      className={`font-mono font-semibold tabular-nums ${
                        simulation.estimatedTaxSavings > 0 ? 'text-emerald-700' : 'text-slate-600'
                      }`}
                    >
                      {simulation.estimatedTaxSavings > 0
                        ? `-${formatCurrency(simulation.estimatedTaxSavings)}`
                        : '$0'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500">Senior Ded. Recovered</div>
                    <div
                      className={`font-mono font-semibold tabular-nums ${
                        simulation.seniorDeductionRecovered > 0
                          ? 'text-emerald-700'
                          : 'text-slate-600'
                      }`}
                    >
                      {simulation.seniorDeductionRecovered > 0
                        ? `+${formatCurrency(simulation.seniorDeductionRecovered)}`
                        : '$0'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500">Marginal Bracket</div>
                    <div className="font-mono font-semibold text-slate-900 tabular-nums">
                      {simulation.baselineMarginalRate !== simulation.projectedMarginalRate
                        ? `${simulation.baselineMarginalRate}% → ${simulation.projectedMarginalRate}%`
                        : `${simulation.projectedMarginalRate}%`}
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={!hasAnyScratchInput || simulation.exceedsDbpRoom}
                  onClick={handleCommitScratchpad}
                  className="px-3.5 py-2 text-xs font-semibold text-white bg-teal-800 rounded-md hover:bg-teal-900 disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
                >
                  Commit to {activeAnalysis.taxYear} Plan
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
