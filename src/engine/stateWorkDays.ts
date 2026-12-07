/**
 * Pure deterministic State Work-Day Override Log engine.
 *
 * ARCHITECTURE_RULES.md compliant:
 * - Zero hardcoded personal names, birth dates, or household-specific date ranges.
 * - Uses general calendar / US Federal holiday rules and reads all overrides &
 *   default state configuration dynamically from profile state (`SetupConfig.state_workday_log`).
 * - Strictly informational / CPA documentation only — does NOT modify federal/state
 *   tax calculations or S-Corp revenue apportionment math.
 */

import type {
  SetupConfig,
  StateWorkDayLogConfig,
  StateWorkDayOverrideEntry,
  WorkDayHolidayItem,
  WorkDaySpouseKey,
} from '../types/tax';
import { getPersonNames } from './scheduleCatalog';

export const DEFAULT_WORKDAY_BASE_STATE = 'WA';

export const SPECIAL_LOCATION_OPTIONS: ReadonlyArray<{ code: string; name: string }> = [
  { code: 'AWAY', name: 'Away / Personal Travel' },
  { code: 'INTL', name: 'International' },
];

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;

export function parseIsoDateUtc(dateStr: string): number | null {
  if (typeof dateStr !== 'string') return null;
  const trimmed = dateStr.trim();
  const match = ISO_DATE_RE.exec(trimmed);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const ts = Date.UTC(year, month - 1, day);
  const dt = new Date(ts);
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return ts;
}

export function formatIsoDateUtc(ts: number): string {
  const dt = new Date(ts);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDaysIso(dateStr: string, deltaDays: number): string | null {
  const ts = parseIsoDateUtc(dateStr);
  if (ts === null) return null;
  return formatIsoDateUtc(ts + deltaDays * MS_PER_DAY);
}

export function isWeekendUtc(ts: number): boolean {
  const dow = new Date(ts).getUTCDay();
  return dow === 0 || dow === 6;
}

function nthWeekdayOfMonthUtc(
  year: number,
  month1Based: number,
  weekday0Sun: number,
  nth: number
): number {
  const firstTs = Date.UTC(year, month1Based - 1, 1);
  const firstDow = new Date(firstTs).getUTCDay();
  const offset = (weekday0Sun - firstDow + 7) % 7;
  return Date.UTC(year, month1Based - 1, 1 + offset + (nth - 1) * 7);
}

function lastWeekdayOfMonthUtc(
  year: number,
  month1Based: number,
  weekday0Sun: number
): number {
  const lastTs = Date.UTC(year, month1Based, 0);
  const lastDow = new Date(lastTs).getUTCDay();
  const back = (lastDow - weekday0Sun + 7) % 7;
  return lastTs - back * MS_PER_DAY;
}

function observedFixedHolidayUtc(year: number, month1Based: number, day: number): {
  ts: number;
  observed: boolean;
} {
  const actualTs = Date.UTC(year, month1Based - 1, day);
  const dow = new Date(actualTs).getUTCDay();
  if (dow === 6) {
    return { ts: actualTs - MS_PER_DAY, observed: true };
  }
  if (dow === 0) {
    return { ts: actualTs + MS_PER_DAY, observed: true };
  }
  return { ts: actualTs, observed: false };
}

/**
 * Computes all standard observed US Federal Holidays falling within calendar `year`.
 */
export function getUsFederalHolidaysForYear(year: number): WorkDayHolidayItem[] {
  const items: Array<{ ts: number; name: string }> = [];

  const pushObservedFixed = (
    targetYear: number,
    month1Based: number,
    day: number,
    baseName: string
  ) => {
    const res = observedFixedHolidayUtc(targetYear, month1Based, day);
    if (new Date(res.ts).getUTCFullYear() === year) {
      items.push({
        ts: res.ts,
        name: res.observed ? `${baseName} (Observed)` : baseName,
      });
    }
  };

  pushObservedFixed(year, 1, 1, "New Year's Day");
  items.push({
    ts: nthWeekdayOfMonthUtc(year, 1, 1, 3),
    name: 'Martin Luther King Jr. Day',
  });
  items.push({
    ts: nthWeekdayOfMonthUtc(year, 2, 1, 3),
    name: "Presidents' Day",
  });
  items.push({
    ts: lastWeekdayOfMonthUtc(year, 5, 1),
    name: 'Memorial Day',
  });
  if (year >= 2021) {
    pushObservedFixed(year, 6, 19, 'Juneteenth');
  }
  pushObservedFixed(year, 7, 4, 'Independence Day');
  items.push({
    ts: nthWeekdayOfMonthUtc(year, 9, 1, 1),
    name: 'Labor Day',
  });
  items.push({
    ts: nthWeekdayOfMonthUtc(year, 10, 1, 2),
    name: 'Columbus / Indigenous Peoples Day',
  });
  pushObservedFixed(year, 11, 11, 'Veterans Day');
  items.push({
    ts: nthWeekdayOfMonthUtc(year, 11, 4, 4),
    name: 'Thanksgiving Day',
  });
  pushObservedFixed(year, 12, 25, 'Christmas Day');
  // When Jan 1 of next year is Saturday, observed New Year's Day falls on Dec 31 of `year`
  pushObservedFixed(year + 1, 1, 1, "New Year's Day");

  items.sort((a, b) => a.ts - b.ts);
  const seen = new Set<string>();
  const out: WorkDayHolidayItem[] = [];
  for (const item of items) {
    const date = formatIsoDateUtc(item.ts);
    if (!seen.has(date)) {
      seen.add(date);
      out.push({ date, name: item.name });
    }
  }
  return out;
}

export function createEmptyStateWorkDayLogConfig(
  defaultState = DEFAULT_WORKDAY_BASE_STATE
): StateWorkDayLogConfig {
  const cleanState =
    typeof defaultState === 'string' && defaultState.trim()
      ? defaultState.trim().toUpperCase().slice(0, 6)
      : DEFAULT_WORKDAY_BASE_STATE;
  return {
    default_state: cleanState,
    use_us_federal_holidays: true,
    custom_holidays: [],
    excluded_federal_holidays: [],
    overrides: [],
  };
}

export function sanitizeStateWorkDayLogConfig(
  raw: unknown,
  fallbackDefaultState = DEFAULT_WORKDAY_BASE_STATE
): StateWorkDayLogConfig {
  const base = createEmptyStateWorkDayLogConfig(fallbackDefaultState);
  if (!raw || typeof raw !== 'object') return base;
  const rec = raw as Partial<StateWorkDayLogConfig>;

  const defaultState =
    typeof rec.default_state === 'string' && rec.default_state.trim()
      ? rec.default_state.trim().toUpperCase().slice(0, 6)
      : base.default_state;

  const useFederal =
    typeof rec.use_us_federal_holidays === 'boolean' ? rec.use_us_federal_holidays : true;

  const customHolidays: WorkDayHolidayItem[] = Array.isArray(rec.custom_holidays)
    ? rec.custom_holidays
        .filter(
          (h): h is WorkDayHolidayItem =>
            Boolean(h && typeof h.date === 'string' && parseIsoDateUtc(h.date) !== null)
        )
        .map((h) => ({
          date: h.date.trim(),
          name: typeof h.name === 'string' && h.name.trim() ? h.name.trim() : 'Custom Holiday',
        }))
    : [];

  const excludedFederal: string[] = Array.isArray(rec.excluded_federal_holidays)
    ? Array.from(
        new Set(
          rec.excluded_federal_holidays
            .filter((d): d is string => typeof d === 'string' && parseIsoDateUtc(d) !== null)
            .map((d) => d.trim())
        )
      ).sort()
    : [];

  const overrides: StateWorkDayOverrideEntry[] = Array.isArray(rec.overrides)
    ? (rec.overrides as unknown[])
        .filter((o): o is Partial<StateWorkDayOverrideEntry> => Boolean(o && typeof o === 'object'))
        .map((o, idx) => {
          const spouse: WorkDaySpouseKey = o.spouse === 'spouse' ? 'spouse' : 'primary';
          const loc =
            typeof o.location_code === 'string' && o.location_code.trim()
              ? o.location_code.trim().toUpperCase().slice(0, 8)
              : 'CA';
          const startDate = typeof o.start_date === 'string' ? o.start_date.trim() : '';
          const endDate = typeof o.end_date === 'string' ? o.end_date.trim() : '';
          return {
            id:
              typeof o.id === 'string' && o.id.trim()
                ? o.id.trim()
                : `wd-${idx + 1}-${loc.toLowerCase()}`,
            spouse,
            location_code: loc,
            ...(typeof o.label === 'string' && o.label.trim() ? { label: o.label.trim() } : {}),
            start_date: startDate,
            end_date: endDate,
            include_start_date:
              typeof o.include_start_date === 'boolean' ? o.include_start_date : true,
            exclude_end_minus_1:
              typeof o.exclude_end_minus_1 === 'boolean' ? o.exclude_end_minus_1 : false,
            exclude_weekends: typeof o.exclude_weekends === 'boolean' ? o.exclude_weekends : true,
            exclude_holidays: typeof o.exclude_holidays === 'boolean' ? o.exclude_holidays : true,
            ...(typeof o.note === 'string' && o.note.trim() ? { note: o.note.trim() } : {}),
          };
        })
    : [];

  return {
    default_state: defaultState,
    use_us_federal_holidays: useFederal,
    custom_holidays: customHolidays,
    excluded_federal_holidays: excludedFederal,
    overrides,
  };
}

/**
 * Pure helper to reorder work-day override rows by moving `sourceId` directly
 * before or after `targetId`. Preserves all entries (including rows filtered out
 * by year or spouse in the UI) and never mutates the input array.
 */
export function reorderWorkDayOverrides(
  overrides: StateWorkDayOverrideEntry[],
  sourceId: string,
  targetId: string,
  placement: 'before' | 'after' = 'before'
): StateWorkDayOverrideEntry[] {
  if (!sourceId || !targetId || sourceId === targetId) return overrides;
  const fromIdx = overrides.findIndex((entry) => entry.id === sourceId);
  const targetIdx = overrides.findIndex((entry) => entry.id === targetId);
  if (fromIdx < 0 || targetIdx < 0) return overrides;

  const next = [...overrides];
  const [moved] = next.splice(fromIdx, 1);
  const adjustedTargetIdx = next.findIndex((entry) => entry.id === targetId);
  if (adjustedTargetIdx < 0) return overrides;

  const insertIdx = placement === 'after' ? adjustedTargetIdx + 1 : adjustedTargetIdx;
  next.splice(insertIdx, 0, moved);
  return next;
}

export function resolveConfiguredHolidaysForYear(
  year: number,
  config: StateWorkDayLogConfig
): WorkDayHolidayItem[] {
  const excludedSet = new Set(config.excluded_federal_holidays ?? []);
  const byDate = new Map<string, string>();

  if (config.use_us_federal_holidays) {
    for (const h of getUsFederalHolidaysForYear(year)) {
      if (!excludedSet.has(h.date)) {
        byDate.set(h.date, h.name);
      }
    }
  }

  for (const h of config.custom_holidays ?? []) {
    const ts = parseIsoDateUtc(h.date);
    if (ts !== null && new Date(ts).getUTCFullYear() === year) {
      byDate.set(formatIsoDateUtc(ts), h.name || 'Custom Holiday');
    }
  }

  return Array.from(byDate.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, name]) => ({ date, name }));
}

export interface EvaluatedWorkDayEntry {
  entry: StateWorkDayOverrideEntry;
  /** Whether the raw start/end date inputs are valid ISO dates with start <= end */
  isValidDates: boolean;
  /** Effective start date after applying include_start_date toggle */
  effectiveStartDate: string | null;
  /** Effective end date after applying exclude_end_minus_1 toggle */
  effectiveEndDate: string | null;
  /** Clamped effective start within the target tax year (null if no overlap with target year) */
  clampedStartDate: string | null;
  /** Clamped effective end within the target tax year (null if no overlap with target year) */
  clampedEndDate: string | null;
  /** True when the effective range intersects the target tax year */
  appliesToYear: boolean;
  /** Raw calendar days inside the clamped effective range */
  calendarDaysInYear: number;
  /** Weekend days skipped because exclude_weekends is true */
  weekendsExcluded: number;
  /** Configured weekday holidays skipped because exclude_holidays is true */
  holidaysExcluded: number;
  /** Names of holidays that fell inside the range and were excluded */
  excludedHolidayNames: string[];
  /** Strict eligible weekdays counted by this entry inside the target year */
  eligibleWorkDaysCounted: number;
  /** Non-eligible days (weekends/holidays) counted because user turned off exclude_weekends/exclude_holidays */
  extraNonEligibleDays: number;
  /** Total days counted by this entry in the target year (eligible + extra) */
  totalCountedDays: number;
  /** Exact ISO dates counted for eligible weekdays (used for overlap-free per-spouse totals) */
  eligibleDates: string[];
  /** Exact ISO dates counted for extra non-eligible days (weekends/holidays when toggles off) */
  extraDates: string[];
  /** Count of eligible weekdays in this entry that overlapped an earlier entry for the same spouse */
  overlappedDays: number;
}

export function evaluateWorkDayOverrideEntry(
  entry: StateWorkDayOverrideEntry,
  year: number,
  holidayByDate: Map<string, string>
): EvaluatedWorkDayEntry {
  const rawStartTs = parseIsoDateUtc(entry.start_date);
  const rawEndTs = parseIsoDateUtc(entry.end_date);

  if (rawStartTs === null || rawEndTs === null || rawStartTs > rawEndTs) {
    return {
      entry,
      isValidDates: false,
      effectiveStartDate: null,
      effectiveEndDate: null,
      clampedStartDate: null,
      clampedEndDate: null,
      appliesToYear: false,
      calendarDaysInYear: 0,
      weekendsExcluded: 0,
      holidaysExcluded: 0,
      excludedHolidayNames: [],
      eligibleWorkDaysCounted: 0,
      extraNonEligibleDays: 0,
      totalCountedDays: 0,
      eligibleDates: [],
      extraDates: [],
      overlappedDays: 0,
    };
  }

  const effStartTs = entry.include_start_date ? rawStartTs : rawStartTs + MS_PER_DAY;
  const effEndTs = entry.exclude_end_minus_1 ? rawEndTs - MS_PER_DAY : rawEndTs;
  const effectiveStartDate = formatIsoDateUtc(effStartTs);
  const effectiveEndDate = formatIsoDateUtc(effEndTs);

  if (effStartTs > effEndTs) {
    const rawTouchesYear =
      new Date(rawStartTs).getUTCFullYear() <= year && new Date(rawEndTs).getUTCFullYear() >= year;
    return {
      entry,
      isValidDates: true,
      effectiveStartDate,
      effectiveEndDate,
      clampedStartDate: null,
      clampedEndDate: null,
      appliesToYear: rawTouchesYear,
      calendarDaysInYear: 0,
      weekendsExcluded: 0,
      holidaysExcluded: 0,
      excludedHolidayNames: [],
      eligibleWorkDaysCounted: 0,
      extraNonEligibleDays: 0,
      totalCountedDays: 0,
      eligibleDates: [],
      extraDates: [],
      overlappedDays: 0,
    };
  }

  const yearStartTs = Date.UTC(year, 0, 1);
  const yearEndTs = Date.UTC(year, 11, 31);
  const clampedStartTs = Math.max(effStartTs, yearStartTs);
  const clampedEndTs = Math.min(effEndTs, yearEndTs);

  if (clampedStartTs > clampedEndTs) {
    return {
      entry,
      isValidDates: true,
      effectiveStartDate,
      effectiveEndDate,
      clampedStartDate: null,
      clampedEndDate: null,
      appliesToYear: false,
      calendarDaysInYear: 0,
      weekendsExcluded: 0,
      holidaysExcluded: 0,
      excludedHolidayNames: [],
      eligibleWorkDaysCounted: 0,
      extraNonEligibleDays: 0,
      totalCountedDays: 0,
      eligibleDates: [],
      extraDates: [],
      overlappedDays: 0,
    };
  }

  let calendarDaysInYear = 0;
  let weekendsExcluded = 0;
  let holidaysExcluded = 0;
  const excludedHolidayNames: string[] = [];
  const eligibleDates: string[] = [];
  const extraDates: string[] = [];

  for (let ts = clampedStartTs; ts <= clampedEndTs; ts += MS_PER_DAY) {
    calendarDaysInYear++;
    const dateStr = formatIsoDateUtc(ts);
    const weekend = isWeekendUtc(ts);
    const holidayName = holidayByDate.get(dateStr);

    if (weekend) {
      if (entry.exclude_weekends) {
        weekendsExcluded++;
        continue;
      }
      extraDates.push(dateStr);
      continue;
    }

    if (holidayName !== undefined) {
      if (entry.exclude_holidays) {
        holidaysExcluded++;
        excludedHolidayNames.push(holidayName);
        continue;
      }
      extraDates.push(dateStr);
      continue;
    }

    eligibleDates.push(dateStr);
  }

  return {
    entry,
    isValidDates: true,
    effectiveStartDate,
    effectiveEndDate,
    clampedStartDate: formatIsoDateUtc(clampedStartTs),
    clampedEndDate: formatIsoDateUtc(clampedEndTs),
    appliesToYear: true,
    calendarDaysInYear,
    weekendsExcluded,
    holidaysExcluded,
    excludedHolidayNames,
    eligibleWorkDaysCounted: eligibleDates.length,
    extraNonEligibleDays: extraDates.length,
    totalCountedDays: eligibleDates.length + extraDates.length,
    eligibleDates,
    extraDates,
    overlappedDays: 0,
  };
}

export interface LocationWorkDayTotal {
  locationCode: string;
  isDefault: boolean;
  /** Strict eligible weekdays attributed to this location */
  eligibleDays: number;
  /** Additional weekend/holiday days counted when exclusion toggles were turned off */
  extraNonEligibleDays: number;
  /** eligibleDays + extraNonEligibleDays */
  totalDays: number;
  /** Share of the year's total eligible work days (0..100, 1 decimal) */
  shareOfEligiblePct: number;
}

export interface SpouseWorkDaySummary {
  spouse: WorkDaySpouseKey;
  displayName: string;
  defaultState: string;
  eligibleWorkDays: number;
  /** Net strict weekdays remaining in the default base state (e.g., WA) */
  netDefaultStateDays: number;
  netDefaultStatePct: number;
  /** Total strict weekdays overridden away from the default base state */
  overriddenEligibleDays: number;
  overriddenPct: number;
  /** Additional weekend/holiday days explicitly counted on overrides */
  extraNonEligibleDays: number;
  /** Total overlapping eligible weekday count across entries for this spouse */
  overlapDays: number;
  /** Ordered breakdown: default state first, then overridden locations sorted by days desc */
  locationBreakdown: LocationWorkDayTotal[];
  /** Evaluated override entries belonging to this spouse that apply to the target year */
  entriesForYear: EvaluatedWorkDayEntry[];
}

export interface YearStateWorkDaySummary {
  year: number;
  defaultState: string;
  totalCalendarDays: number;
  weekendDays: number;
  totalWeekdays: number;
  configuredHolidays: WorkDayHolidayItem[];
  weekdayHolidays: WorkDayHolidayItem[];
  eligibleWorkDays: number;
  spouses: SpouseWorkDaySummary[];
  /** All evaluated entries across active spouses that apply to this year */
  entriesForYear: EvaluatedWorkDayEntry[];
  /** Count of all override entries configured in the profile across all years */
  totalProfileOverrides: number;
}

export function computeStateWorkDaySummaryForYear(
  year: number,
  rawConfig: StateWorkDayLogConfig | undefined,
  setup: SetupConfig,
  nameOverrides?: { primaryName?: string; spouseName?: string }
): YearStateWorkDaySummary {
  const config = sanitizeStateWorkDayLogConfig(rawConfig);
  const defaultState = config.default_state || DEFAULT_WORKDAY_BASE_STATE;
  const configuredHolidays = resolveConfiguredHolidaysForYear(year, config);
  const holidayByDate = new Map<string, string>();
  for (const h of configuredHolidays) {
    holidayByDate.set(h.date, h.name);
  }

  const yearStartTs = Date.UTC(year, 0, 1);
  const yearEndTs = Date.UTC(year, 11, 31);
  let totalCalendarDays = 0;
  let weekendDays = 0;
  const weekdayHolidays: WorkDayHolidayItem[] = [];
  const eligibleDateList: string[] = [];

  for (let ts = yearStartTs; ts <= yearEndTs; ts += MS_PER_DAY) {
    totalCalendarDays++;
    const dateStr = formatIsoDateUtc(ts);
    if (isWeekendUtc(ts)) {
      weekendDays++;
      continue;
    }
    const holName = holidayByDate.get(dateStr);
    if (holName !== undefined) {
      weekdayHolidays.push({ date: dateStr, name: holName });
      continue;
    }
    eligibleDateList.push(dateStr);
  }

  const totalWeekdays = totalCalendarDays - weekendDays;
  const eligibleWorkDays = eligibleDateList.length;

  const names = getPersonNames(setup);
  const primaryDisplayName = nameOverrides?.primaryName?.trim() || names.primaryName;
  const spouseDisplayName = nameOverrides?.spouseName?.trim() || names.spouseName;
  const isMfj = setup.filing_status === 'married_filing_jointly';
  const activeSpouses: Array<{ key: WorkDaySpouseKey; name: string }> = isMfj
    ? [
        { key: 'primary', name: primaryDisplayName },
        { key: 'spouse', name: spouseDisplayName },
      ]
    : [{ key: 'primary', name: primaryDisplayName }];

  const allEntriesForYear: EvaluatedWorkDayEntry[] = [];

  const spouseSummaries: SpouseWorkDaySummary[] = activeSpouses.map(({ key, name }) => {
    const dayAssignment = new Map<string, string>();
    for (const dateStr of eligibleDateList) {
      dayAssignment.set(dateStr, defaultState);
    }

    const touchedByOverride = new Set<string>();
    const extraDateLocation = new Map<string, string>();
    let overlapDays = 0;

    const spouseEntries = config.overrides.filter((o) => o.spouse === key);
    const evaluatedSpouseEntries: EvaluatedWorkDayEntry[] = [];

    for (const entry of spouseEntries) {
      const ev = evaluateWorkDayOverrideEntry(entry, year, holidayByDate);
      if (!ev.appliesToYear) continue;

      let entryOverlap = 0;
      const locCode = entry.location_code.trim().toUpperCase() || defaultState;

      for (const dateStr of ev.eligibleDates) {
        if (touchedByOverride.has(dateStr)) {
          entryOverlap++;
        } else {
          touchedByOverride.add(dateStr);
        }
        dayAssignment.set(dateStr, locCode);
      }

      for (const extraDate of ev.extraDates) {
        extraDateLocation.set(extraDate, locCode);
      }

      overlapDays += entryOverlap;
      const finalizedEv: EvaluatedWorkDayEntry = {
        ...ev,
        overlappedDays: entryOverlap,
      };
      evaluatedSpouseEntries.push(finalizedEv);
      allEntriesForYear.push(finalizedEv);
    }

    const eligibleCountByLoc = new Map<string, number>();
    for (const loc of dayAssignment.values()) {
      eligibleCountByLoc.set(loc, (eligibleCountByLoc.get(loc) ?? 0) + 1);
    }

    const extraCountByLoc = new Map<string, number>();
    for (const loc of extraDateLocation.values()) {
      extraCountByLoc.set(loc, (extraCountByLoc.get(loc) ?? 0) + 1);
    }

    const netDefaultStateDays = eligibleCountByLoc.get(defaultState) ?? 0;
    const overriddenEligibleDays = Math.max(0, eligibleWorkDays - netDefaultStateDays);
    const extraNonEligibleDays = extraDateLocation.size;

    const pct = (days: number) =>
      eligibleWorkDays > 0 ? Math.round((days / eligibleWorkDays) * 1000) / 10 : 0;

    const allLocCodes = new Set<string>([
      defaultState,
      ...eligibleCountByLoc.keys(),
      ...extraCountByLoc.keys(),
    ]);
    const otherLocs = Array.from(allLocCodes)
      .filter((code) => code !== defaultState)
      .map((code) => {
        const el = eligibleCountByLoc.get(code) ?? 0;
        const ex = extraCountByLoc.get(code) ?? 0;
        return {
          locationCode: code,
          isDefault: false,
          eligibleDays: el,
          extraNonEligibleDays: ex,
          totalDays: el + ex,
          shareOfEligiblePct: pct(el),
        };
      })
      .filter((item) => item.totalDays > 0)
      .sort((a, b) => b.totalDays - a.totalDays || a.locationCode.localeCompare(b.locationCode));

    const defaultExtra = extraCountByLoc.get(defaultState) ?? 0;
    const locationBreakdown: LocationWorkDayTotal[] = [
      {
        locationCode: defaultState,
        isDefault: true,
        eligibleDays: netDefaultStateDays,
        extraNonEligibleDays: defaultExtra,
        totalDays: netDefaultStateDays + defaultExtra,
        shareOfEligiblePct: pct(netDefaultStateDays),
      },
      ...otherLocs,
    ];

    return {
      spouse: key,
      displayName: name,
      defaultState,
      eligibleWorkDays,
      netDefaultStateDays,
      netDefaultStatePct: pct(netDefaultStateDays),
      overriddenEligibleDays,
      overriddenPct: pct(overriddenEligibleDays),
      extraNonEligibleDays,
      overlapDays,
      locationBreakdown,
      entriesForYear: evaluatedSpouseEntries,
    };
  });

  const overrideOrderIndex = new Map<string, number>();
  config.overrides.forEach((o, idx) => overrideOrderIndex.set(o.id, idx));
  allEntriesForYear.sort(
    (a, b) =>
      (overrideOrderIndex.get(a.entry.id) ?? Number.MAX_SAFE_INTEGER) -
      (overrideOrderIndex.get(b.entry.id) ?? Number.MAX_SAFE_INTEGER)
  );

  return {
    year,
    defaultState,
    totalCalendarDays,
    weekendDays,
    totalWeekdays,
    configuredHolidays,
    weekdayHolidays,
    eligibleWorkDays,
    spouses: spouseSummaries,
    entriesForYear: allEntriesForYear,
    totalProfileOverrides: config.overrides.length,
  };
}

/**
 * Formats an override entry's rule flags into a compact human-readable CPA summary string.
 */
export function formatWorkDayOverrideRulesSummary(entry: StateWorkDayOverrideEntry): string {
  const parts: string[] = [];
  parts.push(entry.include_start_date ? 'Start incl.' : 'Start excl.');
  if (entry.exclude_end_minus_1) parts.push('End − 1d');
  parts.push(entry.exclude_weekends ? 'Excl. wknd' : 'Incl. wknd');
  parts.push(entry.exclude_holidays ? 'Excl. hol' : 'Incl. hol');
  return parts.join(' · ');
}

/**
 * Determines whether the CPA Print Package should render the read-only State Work-Day
 * Override Log Summary section for the active profile.
 */
export function shouldShowWorkDaySummaryInCpaPackage(setup: SetupConfig): boolean {
  const log = setup.state_workday_log;
  if (!log) return false;
  if (log.overrides.length > 0) return true;
  if (setup.multi_state_active || setup.residency_change_active) return true;
  return false;
}
