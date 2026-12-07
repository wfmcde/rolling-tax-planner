import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Calendar,
  ChevronDown,
  ChevronUp,
  Copy,
  GripVertical,
  MapPin,
  Plus,
  Trash2,
} from 'lucide-react';
import type {
  SetupConfig,
  StateWorkDayLogConfig,
  StateWorkDayOverrideEntry,
  WorkDaySpouseKey,
} from '../types/tax';
import {
  SPECIAL_LOCATION_OPTIONS,
  computeStateWorkDaySummaryForYear,
  evaluateWorkDayOverrideEntry,
  getUsFederalHolidaysForYear,
  reorderWorkDayOverrides,
  resolveConfiguredHolidaysForYear,
  sanitizeStateWorkDayLogConfig,
} from '../engine/stateWorkDays';
import { getPersonNames } from '../engine/scheduleCatalog';
import { ALL_US_STATE_OPTIONS } from '../utils/setupHelpers';

interface StateWorkDayLogPanelProps {
  setup: SetupConfig;
  selectedYear: number;
  onUpdateSetup?: (next: SetupConfig) => void;
}

const LOCATION_COLOR_PALETTE = [
  'bg-amber-500',
  'bg-sky-600',
  'bg-indigo-600',
  'bg-rose-500',
  'bg-violet-600',
  'bg-emerald-600',
];

const QUICK_LOCATION_CODES = ['CA', 'HI', 'AZ', 'WA', 'OR', 'NV', 'TX', 'AWAY', 'INTL'];

function generateOverrideId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `wd-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `wd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export const StateWorkDayLogPanel: React.FC<StateWorkDayLogPanelProps> = ({
  setup,
  selectedYear,
  onUpdateSetup,
}) => {
  const [spouseFilter, setSpouseFilter] = useState<'all' | WorkDaySpouseKey>('all');
  const [showAllYears, setShowAllYears] = useState(false);
  const [showHolidaysPanel, setShowHolidaysPanel] = useState(false);
  const [customHolDate, setCustomHolDate] = useState(`${selectedYear}-11-27`);
  const [customHolName, setCustomHolName] = useState('');
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{
    id: string;
    placement: 'before' | 'after';
  } | null>(null);
  const dragHandleActiveRef = useRef(false);
  const draggingIdRef = useRef<string | null>(null);
  const handleButtonRefs = useRef<Record<string, HTMLSpanElement | null>>({});

  const config = useMemo(
    () => sanitizeStateWorkDayLogConfig(setup.state_workday_log),
    [setup.state_workday_log]
  );

  const summary = useMemo(
    () => computeStateWorkDaySummaryForYear(selectedYear, config, setup),
    [selectedYear, config, setup]
  );

  const names = getPersonNames(setup);
  const isMfj = setup.filing_status === 'married_filing_jointly';
  const federalHolidaysForYear = useMemo(
    () => getUsFederalHolidaysForYear(selectedYear),
    [selectedYear]
  );

  const holidayMapForYear = useMemo(() => {
    const map = new Map<string, string>();
    for (const h of resolveConfiguredHolidaysForYear(selectedYear, config)) {
      map.set(h.date, h.name);
    }
    return map;
  }, [selectedYear, config]);

  const commitConfig = (updater: (prev: StateWorkDayLogConfig) => StateWorkDayLogConfig) => {
    if (!onUpdateSetup) return;
    const nextConfig = updater(config);
    onUpdateSetup({
      ...setup,
      state_workday_log: nextConfig,
    });
  };

  const handleAddOverride = (
    spouse: WorkDaySpouseKey = 'primary',
    presetLocation = 'CA',
    presetLabel = '',
    presetEndMinus1 = true
  ) => {
    const newEntry: StateWorkDayOverrideEntry = {
      id: generateOverrideId(),
      spouse: isMfj ? spouse : 'primary',
      location_code: presetLocation,
      ...(presetLabel ? { label: presetLabel } : {}),
      start_date: `${selectedYear}-01-12`,
      end_date: `${selectedYear}-01-16`,
      include_start_date: true,
      exclude_end_minus_1: presetEndMinus1,
      exclude_weekends: true,
      exclude_holidays: true,
    };
    commitConfig((prev) => ({
      ...prev,
      overrides: [...prev.overrides, newEntry],
    }));
  };

  const handleUpdateOverride = (id: string, patch: Partial<StateWorkDayOverrideEntry>) => {
    commitConfig((prev) => ({
      ...prev,
      overrides: prev.overrides.map((entry) =>
        entry.id === id ? { ...entry, ...patch } : entry
      ),
    }));
  };

  const handleDuplicateOverride = (entry: StateWorkDayOverrideEntry) => {
    const copy: StateWorkDayOverrideEntry = {
      ...entry,
      id: generateOverrideId(),
    };
    commitConfig((prev) => {
      const idx = prev.overrides.findIndex((o) => o.id === entry.id);
      if (idx < 0) return { ...prev, overrides: [...prev.overrides, copy] };
      const next = [...prev.overrides];
      next.splice(idx + 1, 0, copy);
      return { ...prev, overrides: next };
    });
  };

  const handleDeleteOverride = (id: string) => {
    commitConfig((prev) => ({
      ...prev,
      overrides: prev.overrides.filter((entry) => entry.id !== id),
    }));
  };

  const handleReorderOverride = (
    sourceId: string,
    targetId: string,
    placement: 'before' | 'after'
  ) => {
    if (!sourceId || !targetId || sourceId === targetId) return;
    commitConfig((prev) => ({
      ...prev,
      overrides: reorderWorkDayOverrides(prev.overrides, sourceId, targetId, placement),
    }));
  };

  const handleMoveVisibleOverride = (
    entryId: string,
    direction: 'up' | 'down',
    preserveHandleFocus = false
  ) => {
    const visibleIdx = visibleOverrides.findIndex((o) => o.id === entryId);
    if (visibleIdx < 0) return;
    const neighborIdx = direction === 'up' ? visibleIdx - 1 : visibleIdx + 1;
    if (neighborIdx < 0 || neighborIdx >= visibleOverrides.length) return;
    const neighbor = visibleOverrides[neighborIdx];
    handleReorderOverride(entryId, neighbor.id, direction === 'up' ? 'before' : 'after');
    if (preserveHandleFocus) {
      requestAnimationFrame(() => {
        handleButtonRefs.current[entryId]?.focus();
      });
    }
  };

  const resetDragState = () => {
    dragHandleActiveRef.current = false;
    draggingIdRef.current = null;
    setDraggingId(null);
    setDropTarget(null);
  };

  const handleToggleFederalHoliday = (dateStr: string) => {
    commitConfig((prev) => {
      const excluded = new Set(prev.excluded_federal_holidays ?? []);
      if (excluded.has(dateStr)) {
        excluded.delete(dateStr);
      } else {
        excluded.add(dateStr);
      }
      return {
        ...prev,
        excluded_federal_holidays: Array.from(excluded).sort(),
      };
    });
  };

  const handleAddCustomHoliday = () => {
    const cleanDate = customHolDate.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) return;
    const cleanName = customHolName.trim() || 'Custom Holiday';
    commitConfig((prev) => {
      const existing = (prev.custom_holidays ?? []).filter((h) => h.date !== cleanDate);
      return {
        ...prev,
        custom_holidays: [...existing, { date: cleanDate, name: cleanName }].sort((a, b) =>
          a.date.localeCompare(b.date)
        ),
      };
    });
    setCustomHolName('');
  };

  const handleRemoveCustomHoliday = (dateStr: string) => {
    commitConfig((prev) => ({
      ...prev,
      custom_holidays: (prev.custom_holidays ?? []).filter((h) => h.date !== dateStr),
    }));
  };

  const evaluatedById = useMemo(() => {
    const map = new Map(summary.entriesForYear.map((ev) => [ev.entry.id, ev]));
    return map;
  }, [summary.entriesForYear]);

  const visibleOverrides = useMemo(() => {
    return config.overrides.filter((entry) => {
      if (!isMfj && entry.spouse !== 'primary') return false;
      if (spouseFilter !== 'all' && entry.spouse !== spouseFilter) return false;
      if (showAllYears) return true;
      const ev = evaluatedById.get(entry.id) ?? evaluateWorkDayOverrideEntry(entry, selectedYear, holidayMapForYear);
      // Always keep entries touching selectedYear or currently invalid/incomplete entries visible
      return ev.appliesToYear || !ev.isValidDates;
    });
  }, [config.overrides, isMfj, spouseFilter, showAllYears, evaluatedById, selectedYear, holidayMapForYear]);

  const otherYearsOverrideCount = useMemo(() => {
    return config.overrides.filter((entry) => {
      if (!isMfj && entry.spouse !== 'primary') return false;
      const ev = evaluateWorkDayOverrideEntry(entry, selectedYear, holidayMapForYear);
      return ev.isValidDates && !ev.appliesToYear;
    }).length;
  }, [config.overrides, isMfj, selectedYear, holidayMapForYear]);

  const customHolidaysForYear = (config.custom_holidays ?? []).filter((h) =>
    h.date.startsWith(`${selectedYear}-`)
  );
  const excludedFederalSet = new Set(config.excluded_federal_holidays ?? []);

  return (
    <section
      aria-label="State Work-Day Override Log"
      className="bg-white border border-slate-200 rounded-lg overflow-hidden"
    >
      {/* Header Bar */}
      <div className="px-5 py-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <MapPin className="w-4 h-4 text-teal-700 shrink-0" />
            <h2 className="text-sm font-semibold text-slate-900">
              State Work-Day Override Log ({selectedYear})
            </h2>
            <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-medium bg-slate-100 text-slate-600 border border-slate-200">
              Informational CPA Log · No Tax or Apportionment Math Impact
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            Every eligible weekday defaults to{' '}
            <span className="font-mono font-semibold text-slate-700">{summary.defaultState}</span>{' '}
            (strict Mon–Fri excluding weekends &amp; configured holidays). Log repeatable per-spouse
            away/work overrides below to track net {summary.defaultState} days vs. overridden days.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <label className="inline-flex items-center gap-1.5 text-xs text-slate-600">
            <span>Default State</span>
            <select
              aria-label="Default Work-Day Base State"
              value={config.default_state}
              onChange={(e) =>
                commitConfig((prev) => ({
                  ...prev,
                  default_state: e.target.value,
                }))
              }
              className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-mono font-semibold text-slate-900"
            >
              {ALL_US_STATE_OPTIONS.map((st) => (
                <option key={st.code} value={st.code}>
                  {st.code}
                </option>
              ))}
            </select>
          </label>

          <button
            type="button"
            onClick={() => setShowHolidaysPanel((v) => !v)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-md hover:bg-slate-100 transition-colors"
          >
            <Calendar className="w-3.5 h-3.5 text-slate-500" />
            Holidays ({summary.weekdayHolidays.length})
            {showHolidaysPanel ? (
              <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
            )}
          </button>

          <button
            type="button"
            onClick={() => handleAddOverride(spouseFilter === 'spouse' ? 'spouse' : 'primary', 'CA', '', true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-teal-800 rounded-md hover:bg-teal-900 transition-colors whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Override Range
          </button>
        </div>
      </div>

      {/* Annual Calendar Pool Strip */}
      <div className="px-5 py-2.5 bg-slate-50/80 border-b border-slate-200 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
        <div>
          <span className="text-slate-500">Calendar Days ({selectedYear})</span>
          <div className="font-mono tabular-nums font-semibold text-slate-900 mt-0.5">
            {summary.totalCalendarDays} days
          </div>
        </div>
        <div>
          <span className="text-slate-500">Weekends Excluded</span>
          <div className="font-mono tabular-nums font-semibold text-slate-700 mt-0.5">
            &minus;{summary.weekendDays} days{' '}
            <span className="text-[10px] font-normal text-slate-400">
              ({summary.totalWeekdays} wkdays)
            </span>
          </div>
        </div>
        <div>
          <span className="text-slate-500">Configured Holidays</span>
          <div className="font-mono tabular-nums font-semibold text-slate-700 mt-0.5">
            &minus;{summary.weekdayHolidays.length} days{' '}
            <span className="text-[10px] font-normal text-slate-400">
              {config.use_us_federal_holidays ? '(US Fed + Custom)' : '(Custom only)'}
            </span>
          </div>
        </div>
        <div>
          <span className="text-slate-500">Eligible Work Days (Default {summary.defaultState})</span>
          <div className="font-mono tabular-nums font-semibold text-teal-800 mt-0.5">
            {summary.eligibleWorkDays} days
          </div>
        </div>
      </div>

      {/* Collapsible Holiday Configuration Drawer */}
      {showHolidaysPanel && (
        <div className="px-5 py-4 bg-slate-50 border-b border-slate-200 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={config.use_us_federal_holidays}
                onChange={(e) =>
                  commitConfig((prev) => ({
                    ...prev,
                    use_us_federal_holidays: e.target.checked,
                  }))
                }
                className="h-4 w-4 rounded border-slate-300 text-teal-700"
              />
              <span>
                Include Standard US Federal Holidays (Observed) for {selectedYear}
              </span>
            </label>
            <span className="text-[11px] text-slate-500">
              Stored per profile · Uncheck any federal holiday to count it as a regular workday
            </span>
          </div>

          {config.use_us_federal_holidays && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5">
              {federalHolidaysForYear.map((h) => {
                const isExcluded = excludedFederalSet.has(h.date);
                return (
                  <label
                    key={h.date}
                    className={`flex items-center gap-2 px-2.5 py-1.5 rounded border text-xs cursor-pointer ${
                      isExcluded
                        ? 'bg-slate-100/70 border-slate-200 text-slate-400 line-through'
                        : 'bg-white border-slate-200 text-slate-700'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={!isExcluded}
                      onChange={() => handleToggleFederalHoliday(h.date)}
                      className="h-3.5 w-3.5 rounded border-slate-300 text-teal-700"
                    />
                    <span className="font-mono text-[11px] text-slate-500">{h.date}</span>
                    <span className="truncate">{h.name}</span>
                  </label>
                );
              })}
            </div>
          )}

          {/* Custom Holidays Editor */}
          <div className="pt-2 border-t border-slate-200 space-y-2">
            <div className="text-[11px] font-semibold text-slate-700">
              Custom Profile Holidays ({selectedYear})
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="date"
                value={customHolDate}
                onChange={(e) => setCustomHolDate(e.target.value)}
                aria-label="Custom holiday date"
                className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-mono text-slate-900"
              />
              <input
                type="text"
                value={customHolName}
                onChange={(e) => setCustomHolName(e.target.value)}
                placeholder="Holiday name (e.g., Day After Thanksgiving)"
                aria-label="Custom holiday name"
                className="flex-1 min-w-[200px] rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-900"
              />
              <button
                type="button"
                onClick={handleAddCustomHoliday}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 rounded-md hover:bg-teal-100"
              >
                <Plus className="w-3.5 h-3.5" />
                Add Holiday
              </button>
            </div>
            {customHolidaysForYear.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {customHolidaysForYear.map((h) => (
                  <span
                    key={h.date}
                    className="inline-flex items-center gap-1.5 px-2 py-1 rounded border border-teal-200 bg-white text-xs text-slate-700"
                  >
                    <span className="font-mono text-[11px] text-teal-800">{h.date}</span>
                    <span>{h.name}</span>
                    <button
                      type="button"
                      onClick={() => handleRemoveCustomHoliday(h.date)}
                      aria-label={`Remove ${h.name}`}
                      className="text-slate-400 hover:text-red-700"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Per-Spouse Net WA vs. Overridden Summary Cards */}
      <div className="p-5 border-b border-slate-200">
        <div className={`grid grid-cols-1 ${isMfj ? 'lg:grid-cols-2' : ''} gap-4`}>
          {summary.spouses.map((sp) => {
            const nonDefaultLocs = sp.locationBreakdown.filter((b) => !b.isDefault);
            return (
              <div
                key={sp.spouse}
                className="border border-slate-200 rounded-lg p-4 bg-slate-50/40 space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">{sp.displayName}</h3>
                    <p className="text-[11px] text-slate-500">
                      {sp.entriesForYear.length}{' '}
                      {sp.entriesForYear.length === 1 ? 'override range' : 'override ranges'} in{' '}
                      {selectedYear}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleAddOverride(sp.spouse, 'CA', 'CA Work Days', true)}
                      className="px-2 py-1 text-[11px] font-medium text-teal-800 bg-white border border-teal-200 rounded hover:bg-teal-50 transition-colors"
                    >
                      + CA Work
                    </button>
                    <button
                      type="button"
                      onClick={() => handleAddOverride(sp.spouse, 'HI', 'HI / Away', false)}
                      className="px-2 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 rounded hover:bg-slate-100 transition-colors"
                    >
                      + HI / Away
                    </button>
                  </div>
                </div>

                {/* Net WA vs Overridden Metrics */}
                <div className="grid grid-cols-2 gap-3">
                  <div className="bg-white border border-slate-200 rounded-md px-3 py-2.5">
                    <div className="text-[11px] font-medium text-slate-500">
                      Net {sp.defaultState} Days (Default)
                    </div>
                    <div className="flex items-baseline gap-2 mt-0.5">
                      <span className="text-lg font-mono tabular-nums font-bold text-teal-800">
                        {sp.netDefaultStateDays}
                      </span>
                      <span className="text-xs font-mono tabular-nums text-slate-500">
                        ({sp.netDefaultStatePct.toFixed(1)}%)
                      </span>
                    </div>
                  </div>
                  <div className="bg-white border border-slate-200 rounded-md px-3 py-2.5">
                    <div className="text-[11px] font-medium text-slate-500">
                      Overridden Days (Away / Other)
                    </div>
                    <div className="flex items-baseline gap-2 mt-0.5">
                      <span className="text-lg font-mono tabular-nums font-bold text-slate-900">
                        {sp.overriddenEligibleDays}
                      </span>
                      <span className="text-xs font-mono tabular-nums text-slate-500">
                        ({sp.overriddenPct.toFixed(1)}%)
                      </span>
                    </div>
                    {sp.extraNonEligibleDays > 0 && (
                      <div className="text-[10px] font-mono text-amber-700 mt-0.5">
                        +{sp.extraNonEligibleDays} wknd/hol days included
                      </div>
                    )}
                  </div>
                </div>

                {/* Proportional Bar */}
                <div className="h-2 w-full rounded-full bg-slate-200 overflow-hidden flex">
                  {sp.netDefaultStateDays > 0 && (
                    <div
                      className="h-full bg-teal-700 transition-all"
                      style={{
                        width: `${Math.max(
                          0,
                          Math.min(100, (sp.netDefaultStateDays / Math.max(1, sp.eligibleWorkDays)) * 100)
                        )}%`,
                      }}
                      title={`${sp.defaultState}: ${sp.netDefaultStateDays} eligible days`}
                    />
                  )}
                  {nonDefaultLocs.map((loc, idx) => (
                    <div
                      key={loc.locationCode}
                      className={`h-full transition-all ${
                        LOCATION_COLOR_PALETTE[idx % LOCATION_COLOR_PALETTE.length]
                      }`}
                      style={{
                        width: `${Math.max(
                          0,
                          Math.min(100, (loc.eligibleDays / Math.max(1, sp.eligibleWorkDays)) * 100)
                        )}%`,
                      }}
                      title={`${loc.locationCode}: ${loc.eligibleDays} eligible days`}
                    />
                  ))}
                </div>

                {/* Breakdown Chips */}
                <div className="flex flex-wrap items-center gap-2 text-[11px]">
                  <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-teal-50 border border-teal-200 text-teal-900 font-mono tabular-nums">
                    <span className="w-2 h-2 rounded-full bg-teal-700" />
                    {sp.defaultState}: <strong>{sp.netDefaultStateDays}d</strong>
                  </span>
                  {nonDefaultLocs.map((loc, idx) => (
                    <span
                      key={loc.locationCode}
                      className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-800 font-mono tabular-nums"
                    >
                      <span
                        className={`w-2 h-2 rounded-full ${
                          LOCATION_COLOR_PALETTE[idx % LOCATION_COLOR_PALETTE.length]
                        }`}
                      />
                      {loc.locationCode}: <strong>{loc.eligibleDays}d</strong>
                      <span className="text-slate-400">({loc.shareOfEligiblePct.toFixed(1)}%)</span>
                      {loc.extraNonEligibleDays > 0 && (
                        <span className="text-amber-700">+{loc.extraNonEligibleDays}</span>
                      )}
                    </span>
                  ))}
                  {nonDefaultLocs.length === 0 && (
                    <span className="text-slate-400">No away/state overrides logged for {selectedYear}</span>
                  )}
                </div>

                {sp.overlapDays > 0 && (
                  <div className="flex items-center gap-1.5 text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-2.5 py-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                    <span>
                      {sp.overlapDays} overlapping{' '}
                      {sp.overlapDays === 1 ? 'weekday was' : 'weekdays were'} deduplicated
                      (later override takes precedence; net {sp.defaultState} + overridden ={' '}
                      {sp.eligibleWorkDays} exact).
                    </span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Override Ranges Filter & Editor Table */}
      <div className="px-5 py-3 border-b border-slate-200 bg-slate-50/50 flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex items-center gap-1 p-0.5 bg-slate-200/70 rounded-md text-xs">
          <button
            type="button"
            onClick={() => setSpouseFilter('all')}
            className={`px-2.5 py-1 rounded font-medium transition-colors ${
              spouseFilter === 'all'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            All Spouses
          </button>
          <button
            type="button"
            onClick={() => setSpouseFilter('primary')}
            className={`px-2.5 py-1 rounded font-medium transition-colors ${
              spouseFilter === 'primary'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {names.primaryName}
          </button>
          {isMfj && (
            <button
              type="button"
              onClick={() => setSpouseFilter('spouse')}
              className={`px-2.5 py-1 rounded font-medium transition-colors ${
                spouseFilter === 'spouse'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {names.spouseName}
            </button>
          )}
        </div>

        <div className="flex items-center gap-3 text-xs">
          {otherYearsOverrideCount > 0 && (
            <label className="inline-flex items-center gap-1.5 text-slate-600 cursor-pointer">
              <input
                type="checkbox"
                checked={showAllYears}
                onChange={(e) => setShowAllYears(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-teal-700"
              />
              <span>Show all years (+{otherYearsOverrideCount} other)</span>
            </label>
          )}
          <span className="text-slate-500">
            Showing <strong className="font-mono text-slate-800">{visibleOverrides.length}</strong>{' '}
            {visibleOverrides.length === 1 ? 'override' : 'overrides'}
          </span>
        </div>
      </div>

      {visibleOverrides.length === 0 ? (
        <div className="px-5 py-8 text-center space-y-2.5">
          <p className="text-xs text-slate-600">
            No away or out-of-state work overrides logged for{' '}
            <strong className="font-mono text-slate-900">{selectedYear}</strong>. All{' '}
            <strong className="font-mono text-teal-800">{summary.eligibleWorkDays}</strong>{' '}
            eligible weekdays default to{' '}
            <strong className="font-mono text-slate-900">{summary.defaultState}</strong>.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => handleAddOverride('primary', 'CA', 'CA Work Days', true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 rounded-md hover:bg-teal-100"
            >
              <Plus className="w-3.5 h-3.5" />
              Log {names.primaryName} CA Work Range
            </button>
            {isMfj && (
              <button
                type="button"
                onClick={() => handleAddOverride('spouse', 'HI', 'HI / Away Window', false)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50"
              >
                <Plus className="w-3.5 h-3.5" />
                Log {names.spouseName} HI / Away Range
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs min-w-[970px]">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-600">
                <th
                  className="py-2.5 pl-2.5 pr-1 font-medium w-14 print:hidden"
                  title="Drag rows by the grip handle or use up/down arrows to reorder"
                >
                  <span className="sr-only">Reorder</span>
                </th>
                <th className="py-2.5 px-2.5 font-medium">Spouse</th>
                <th className="py-2.5 px-2.5 font-medium">Location &amp; Description</th>
                <th className="py-2.5 px-2.5 font-medium">Start Date</th>
                <th className="py-2.5 px-2.5 font-medium">End Date</th>
                <th className="py-2.5 px-2.5 font-medium">Day-Counting Options</th>
                <th className="py-2.5 px-2.5 text-right font-medium">
                  {selectedYear} Days
                </th>
                <th className="py-2.5 px-3 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visibleOverrides.map((entry, visibleIdx) => {
                const ev =
                  evaluatedById.get(entry.id) ??
                  evaluateWorkDayOverrideEntry(entry, selectedYear, holidayMapForYear);
                const canReorder = visibleOverrides.length > 1;
                const isFirstVisible = visibleIdx === 0;
                const isLastVisible = visibleIdx === visibleOverrides.length - 1;
                const isDragging = draggingId === entry.id;
                const isDropBefore =
                  dropTarget?.id === entry.id &&
                  dropTarget.placement === 'before' &&
                  draggingId !== entry.id;
                const isDropAfter =
                  dropTarget?.id === entry.id &&
                  dropTarget.placement === 'after' &&
                  draggingId !== entry.id;

                return (
                  <tr
                    key={entry.id}
                    draggable={canReorder}
                    onDragStart={(e) => {
                      if (!canReorder || !dragHandleActiveRef.current) {
                        e.preventDefault();
                        return;
                      }
                      draggingIdRef.current = entry.id;
                      setDraggingId(entry.id);
                      e.dataTransfer.effectAllowed = 'move';
                      e.dataTransfer.setData('text/plain', entry.id);
                    }}
                    onDragOver={(e) => {
                      const activeSourceId = draggingIdRef.current;
                      if (!activeSourceId || activeSourceId === entry.id) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'move';
                      const rect = e.currentTarget.getBoundingClientRect();
                      const placement: 'before' | 'after' =
                        e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
                      setDropTarget((prev) =>
                        prev && prev.id === entry.id && prev.placement === placement
                          ? prev
                          : { id: entry.id, placement }
                      );
                    }}
                    onDragLeave={(e) => {
                      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                        setDropTarget((prev) => (prev?.id === entry.id ? null : prev));
                      }
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      const sourceId =
                        draggingIdRef.current || e.dataTransfer.getData('text/plain');
                      const rect = e.currentTarget.getBoundingClientRect();
                      const placement: 'before' | 'after' =
                        dropTarget?.id === entry.id
                          ? dropTarget.placement
                          : e.clientY < rect.top + rect.height / 2
                          ? 'before'
                          : 'after';
                      if (sourceId && sourceId !== entry.id) {
                        handleReorderOverride(sourceId, entry.id, placement);
                      }
                      resetDragState();
                    }}
                    onDragEnd={resetDragState}
                    className={`align-top transition-colors ${
                      isDragging
                        ? 'opacity-45 bg-teal-50/50'
                        : 'hover:bg-slate-50/70'
                    } ${
                      isDropBefore
                        ? 'shadow-[inset_0_2px_0_0_#0f766e] bg-teal-50/30'
                        : isDropAfter
                        ? 'shadow-[inset_0_-2px_0_0_#0f766e] bg-teal-50/30'
                        : ''
                    }`}
                  >
                    <td className="py-2.5 pl-2.5 pr-1 align-middle print:hidden">
                      <div className="flex items-center gap-0.5">
                        <span
                          ref={(el) => {
                            handleButtonRefs.current[entry.id] = el;
                          }}
                          role="button"
                          tabIndex={canReorder ? 0 : -1}
                          aria-disabled={!canReorder}
                          onMouseDown={() => {
                            if (canReorder) dragHandleActiveRef.current = true;
                          }}
                          onMouseUp={() => {
                            dragHandleActiveRef.current = false;
                          }}
                          onMouseLeave={() => {
                            if (!draggingIdRef.current) dragHandleActiveRef.current = false;
                          }}
                          onKeyDown={(e) => {
                            if (!canReorder) return;
                            if (e.key === 'ArrowUp') {
                              e.preventDefault();
                              handleMoveVisibleOverride(entry.id, 'up', true);
                            } else if (e.key === 'ArrowDown') {
                              e.preventDefault();
                              handleMoveVisibleOverride(entry.id, 'down', true);
                            }
                          }}
                          title={
                            canReorder
                              ? 'Drag to reorder row (or press Up/Down arrow keys)'
                              : 'Add another row to reorder'
                          }
                          aria-label={`Reorder ${entry.location_code} override row (drag or press Up/Down arrows)`}
                          className={`inline-flex items-center justify-center p-1 rounded select-none transition-colors ${
                            canReorder
                              ? 'text-slate-400 hover:text-teal-700 hover:bg-slate-100 cursor-grab active:cursor-grabbing focus:outline-none focus:ring-1 focus:ring-teal-600'
                              : 'text-slate-200 cursor-default'
                          }`}
                        >
                          <GripVertical className="w-3.5 h-3.5" />
                        </span>
                        <div className="flex flex-col -space-y-0.5">
                          <button
                            type="button"
                            disabled={!canReorder || isFirstVisible}
                            onMouseDown={(e) => e.stopPropagation()}
                            onClick={() => handleMoveVisibleOverride(entry.id, 'up')}
                            title="Move row up"
                            aria-label={`Move ${entry.location_code} override up`}
                            className="p-0.5 rounded text-slate-400 hover:text-teal-700 hover:bg-slate-100 disabled:text-slate-200 disabled:hover:bg-transparent transition-colors"
                          >
                            <ArrowUp className="w-2.5 h-2.5" />
                          </button>
                          <button
                            type="button"
                            disabled={!canReorder || isLastVisible}
                            onMouseDown={(e) => e.stopPropagation()}
                            onClick={() => handleMoveVisibleOverride(entry.id, 'down')}
                            title="Move row down"
                            aria-label={`Move ${entry.location_code} override down`}
                            className="p-0.5 rounded text-slate-400 hover:text-teal-700 hover:bg-slate-100 disabled:text-slate-200 disabled:hover:bg-transparent transition-colors"
                          >
                            <ArrowDown className="w-2.5 h-2.5" />
                          </button>
                        </div>
                      </div>
                    </td>

                    <td className="py-2.5 px-2.5">
                      <select
                        aria-label="Spouse"
                        value={entry.spouse}
                        disabled={!isMfj}
                        onChange={(e) =>
                          handleUpdateOverride(entry.id, {
                            spouse: e.target.value as WorkDaySpouseKey,
                          })
                        }
                        className="rounded border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-900 disabled:bg-slate-50"
                      >
                        <option value="primary">{names.primaryName}</option>
                        {isMfj && <option value="spouse">{names.spouseName}</option>}
                      </select>
                    </td>

                    <td className="py-2.5 px-2.5 space-y-1">
                      <div className="flex items-center gap-1.5">
                        <select
                          aria-label="Location Code"
                          value={entry.location_code}
                          onChange={(e) =>
                            handleUpdateOverride(entry.id, { location_code: e.target.value })
                          }
                          className="w-24 rounded border border-slate-300 bg-white px-2 py-1 text-xs font-mono font-semibold text-slate-900"
                        >
                          <optgroup label="Common">
                            {QUICK_LOCATION_CODES.map((code) => (
                              <option key={`quick-${code}`} value={code}>
                                {code}
                              </option>
                            ))}
                          </optgroup>
                          <optgroup label="All US States">
                            {ALL_US_STATE_OPTIONS.map((st) => (
                              <option key={`st-${st.code}`} value={st.code}>
                                {st.code} — {st.name}
                              </option>
                            ))}
                          </optgroup>
                          <optgroup label="Away / Travel">
                            {SPECIAL_LOCATION_OPTIONS.map((spLoc) => (
                              <option key={`sp-${spLoc.code}`} value={spLoc.code}>
                                {spLoc.code} — {spLoc.name}
                              </option>
                            ))}
                          </optgroup>
                        </select>
                        <input
                          type="text"
                          value={entry.label ?? ''}
                          onChange={(e) =>
                            handleUpdateOverride(entry.id, { label: e.target.value })
                          }
                          placeholder="Optional label (e.g., CA Client Work)"
                          aria-label="Override label"
                          className="w-44 rounded border border-slate-200 bg-white px-2 py-1 text-xs text-slate-800 placeholder:text-slate-400"
                        />
                      </div>
                    </td>

                    <td className="py-2.5 px-2.5">
                      <input
                        type="date"
                        aria-label="Start date"
                        value={entry.start_date}
                        onChange={(e) =>
                          handleUpdateOverride(entry.id, { start_date: e.target.value })
                        }
                        className="rounded border border-slate-300 bg-white px-2 py-1 text-xs font-mono text-slate-900"
                      />
                    </td>

                    <td className="py-2.5 px-2.5">
                      <input
                        type="date"
                        aria-label="End date"
                        value={entry.end_date}
                        onChange={(e) =>
                          handleUpdateOverride(entry.id, { end_date: e.target.value })
                        }
                        className="rounded border border-slate-300 bg-white px-2 py-1 text-xs font-mono text-slate-900"
                      />
                    </td>

                    <td className="py-2.5 px-2.5">
                      <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] text-slate-700">
                        <label className="inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap">
                          <input
                            type="checkbox"
                            checked={entry.include_start_date}
                            onChange={(e) =>
                              handleUpdateOverride(entry.id, {
                                include_start_date: e.target.checked,
                              })
                            }
                            className="h-3.5 w-3.5 rounded border-slate-300 text-teal-700"
                          />
                          <span>Include Start</span>
                        </label>
                        <label
                          className="inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                          title="Subtract 1 day from End Date (effective end = End Date - 1 day)"
                        >
                          <input
                            type="checkbox"
                            checked={entry.exclude_end_minus_1}
                            onChange={(e) =>
                              handleUpdateOverride(entry.id, {
                                exclude_end_minus_1: e.target.checked,
                              })
                            }
                            className="h-3.5 w-3.5 rounded border-slate-300 text-teal-700"
                          />
                          <span>End &minus; 1 Day</span>
                        </label>
                        <label className="inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap">
                          <input
                            type="checkbox"
                            checked={entry.exclude_weekends}
                            onChange={(e) =>
                              handleUpdateOverride(entry.id, {
                                exclude_weekends: e.target.checked,
                              })
                            }
                            className="h-3.5 w-3.5 rounded border-slate-300 text-teal-700"
                          />
                          <span>Excl. Weekends</span>
                        </label>
                        <label className="inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap">
                          <input
                            type="checkbox"
                            checked={entry.exclude_holidays}
                            onChange={(e) =>
                              handleUpdateOverride(entry.id, {
                                exclude_holidays: e.target.checked,
                              })
                            }
                            className="h-3.5 w-3.5 rounded border-slate-300 text-teal-700"
                          />
                          <span>Excl. Holidays</span>
                        </label>
                      </div>
                    </td>

                    <td className="py-2.5 px-2.5 text-right">
                      {!ev.isValidDates ? (
                        <span className="text-[11px] font-medium text-red-700">
                          Check dates
                        </span>
                      ) : !ev.appliesToYear ? (
                        <span className="text-[11px] font-mono text-slate-400">
                          Outside {selectedYear}
                        </span>
                      ) : (
                        <div className="space-y-0.5">
                          <div className="font-mono tabular-nums font-semibold text-slate-900">
                            {ev.eligibleWorkDaysCounted}d
                            {ev.extraNonEligibleDays > 0 && (
                              <span className="ml-1 text-[10px] font-normal text-amber-700">
                                (+{ev.extraNonEligibleDays} wknd/hol)
                              </span>
                            )}
                          </div>
                          {ev.clampedStartDate && ev.clampedEndDate ? (
                            <div className="text-[10px] font-mono text-slate-500 whitespace-nowrap">
                              {ev.clampedStartDate} &rarr; {ev.clampedEndDate}
                            </div>
                          ) : (
                            <div className="text-[10px] text-slate-400">Empty window</div>
                          )}
                          {(ev.weekendsExcluded > 0 || ev.holidaysExcluded > 0) && (
                            <div
                              className="text-[10px] text-slate-400 whitespace-nowrap"
                              title={
                                ev.excludedHolidayNames.length > 0
                                  ? `Excluded holidays: ${ev.excludedHolidayNames.join(', ')}`
                                  : undefined
                              }
                            >
                              excl.{' '}
                              {[
                                ev.weekendsExcluded > 0 ? `${ev.weekendsExcluded} wknd` : '',
                                ev.holidaysExcluded > 0 ? `${ev.holidaysExcluded} hol` : '',
                              ]
                                .filter(Boolean)
                                .join(', ')}
                            </div>
                          )}
                        </div>
                      )}
                    </td>

                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => handleDuplicateOverride(entry)}
                        title="Duplicate override range"
                        aria-label="Duplicate override range"
                        className="p-1 text-slate-400 hover:text-teal-700 rounded transition-colors"
                      >
                        <Copy className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteOverride(entry.id)}
                        title="Delete override range"
                        aria-label="Delete override range"
                        className="p-1 text-slate-400 hover:text-red-700 rounded transition-colors ml-0.5"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};
