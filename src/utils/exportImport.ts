import type {
  ArchivedActualsRecord,
  CadenceForecasterState,
  LocalIdentityOverlay,
  PlannerState,
  SetupConfig,
  TaxProfileRecord,
  TaxYearRecord,
} from '../types/tax';

// ============================================================================
// V5-04: De-Identified Export JSON & Optional Local-Only Identity Overlay
// ============================================================================

export const NEUTRAL_PRIMARY_LABEL = 'Taxpayer A';
export const NEUTRAL_SPOUSE_LABEL = 'Spouse B';
export const NEUTRAL_ENTITY_LABEL = 'Operating Entity';

export const DEIDENTIFIED_EXPORT_BADGE =
  'De-Identified Export — No SSNs, EINs, or Addresses Included';

export const IDENTITY_OVERLAY_TEMPLATE_FILENAME = 'identity-overlay-template.json';

export const IDENTITY_OVERLAY_KEYS: ReadonlyArray<keyof LocalIdentityOverlay> = [
  'taxpayer_a_name',
  'taxpayer_b_name',
  'entity_legal_name',
  'ein_masked',
  'address_line',
  'cpa_firm_name',
];

/**
 * Keys that represent direct personal or entity identifiers and MUST be stripped/omitted
 * recursively from any exported JSON planning snapshot.
 */
const SENSITIVE_PII_KEYS = new Set<string>([
  'ein',
  'entity_ein',
  'business_ein',
  'ein_masked',
  'ssn',
  'primary_ssn',
  'spouse_ssn',
  'tin',
  'tax_id',
  'taxpayer_id',
  'business_website',
  'website',
  'address',
  'address_line',
  'address_line_1',
  'address_line_2',
  'street_address',
  'mailing_address',
  'home_address',
  'business_address',
  'email',
  'email_address',
  'phone',
  'phone_number',
  'telephone',
  'account_number',
  'bank_account',
  'bank_account_number',
  'routing_number',
  'cpa_firm_name',
  'identity_overlay',
  'local_identity_overlay',
]);

const GENERIC_NON_PII_NAMES = new Set<string>([
  'taxpayer',
  'taxpayer a',
  'spouse',
  'spouse b',
  'primary',
  'partner',
  'user',
  'member',
  'owner',
  'officer',
  'shareholder',
  'operating entity',
  'business entity',
  'sample advisory entity',
  'llc',
  'inc',
  'corp',
  'the',
]);

export interface KnownProfileIdentifiers {
  primaryName?: string;
  spouseName?: string;
  entityName?: string;
  businessWebsite?: string;
  ein?: string;
}

export interface DeidentifyExportOptions {
  /**
   * Preserve top-level `profile.name` label (used exclusively by internal QA fixtures
   * whose synthetic fixture name is verified by automated tests). All PII fields, EINs,
   * personal names inside setup/years/transactions, and entity identifiers are still scrubbed.
   */
  preserveProfileLabel?: boolean;
  /**
   * V5-05: When false or omitted (default), raw `cadence_forecaster.transactions` are stripped
   * (`transactions: []`, `transactions_stripped: true`) while preserving `pnl_balance_sheet`
   * rollups, 7-year horizon figures, state apportionment, and CPA lever disposition notes.
   * When true ("Include raw ledger transactions (local backup only)"), scrubbed transactions
   * are retained (`transactions_stripped: false`).
   */
  includeRawLedgerTransactions?: boolean;
}

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Scrubs direct PII patterns (SSNs, EINs, street addresses, emails, phone numbers,
 * account/routing numbers) and substitutes known legal/personal/entity names with
 * neutral display labels (`Taxpayer A`, `Spouse B`, `Operating Entity`) while preserving
 * all financial figures, tax law terms, and CPA rationale notes.
 */
export function scrubPiiFromFreeText(
  rawText: string,
  known?: KnownProfileIdentifiers
): string {
  if (!rawText) return '';
  let out = rawText;

  // 1. Explicit EIN match first (before generic patterns)
  const cleanEin = (known?.ein ?? '').trim();
  if (cleanEin.length >= 7) {
    out = out.replace(new RegExp(escapeRegExp(cleanEin), 'gi'), '[REDACTED-ID]');
  }

  // 2. Direct SSN patterns (###-##-#### or labeled 9-digit SSN)
  out = out.replace(/\b\d{3}-\d{2}-\d{4}\b/g, '[REDACTED-ID]');
  out = out.replace(/\bSSN[:#\s-]*\d{9}\b/gi, '[REDACTED-ID]');

  // 3. Direct EIN patterns (##-####### or labeled EIN)
  out = out.replace(/\b\d{2}-\d{7}\b/g, '[REDACTED-ID]');
  out = out.replace(/\bEIN[:#\s-]*\d{2}-?\d{7}\b/gi, '[REDACTED-ID]');

  // 4. Email addresses
  out = out.replace(
    /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
    '[REDACTED-EMAIL]'
  );

  // 5. Phone numbers (US / North American formats, avoiding currency/year strings)
  out = out.replace(
    /(?:\+?1[-.\s])?\(?\b\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}\b/g,
    '[REDACTED-PHONE]'
  );

  // 6. Bank / financial account & routing numbers
  out = out.replace(
    /\b(?:acct|account|routing|aba|iban)(?:\s*(?:no\.?|num(?:ber)?|#))?[:#\s.-]*[0-9xX*-]{4,}\b/gi,
    '[REDACTED-ACCOUNT]'
  );

  // 7. Street addresses (e.g., "1234 Main Street Suite 200", "500 Oak Ave.")
  out = out.replace(
    /\b\d{1,6}\s+(?:[NSEW]\.?\s+)?(?:[A-Za-z0-9.'-]+\s+){1,4}(?:Street|St|Avenue|Ave|Boulevard|Blvd|Road|Rd|Drive|Dr|Lane|Ln|Court|Ct|Way|Circle|Cir|Parkway|Pkwy|Place|Pl|Trail|Trl|Terrace|Ter)\.?\b(?:\s*(?:#|Apt\.?|Suite|Ste\.?|Unit)\s*[A-Za-z0-9-]+)?/gi,
    '[REDACTED-ADDRESS]'
  );

  // 8. Known business website / domain
  const cleanSite = (known?.businessWebsite ?? '').trim();
  if (cleanSite.length >= 4) {
    out = out.replace(new RegExp(escapeRegExp(cleanSite), 'gi'), '');
  }

  // 9. Known entity legal name (full name + version without LLC/Inc/Corp suffix)
  const cleanEntity = (known?.entityName ?? '').trim();
  if (cleanEntity.length >= 3 && !GENERIC_NON_PII_NAMES.has(cleanEntity.toLowerCase())) {
    out = out.replace(new RegExp(escapeRegExp(cleanEntity), 'gi'), NEUTRAL_ENTITY_LABEL);
    const strippedSuffix = cleanEntity
      .replace(/,?\s*\b(?:LLC|L\.L\.C\.|Inc\.?|Corp\.?|Corporation|LLP|LP|PC|PLLC)\b\.?$/i, '')
      .trim();
    if (
      strippedSuffix.length >= 4 &&
      strippedSuffix.toLowerCase() !== cleanEntity.toLowerCase() &&
      !GENERIC_NON_PII_NAMES.has(strippedSuffix.toLowerCase())
    ) {
      out = out.replace(
        new RegExp(escapeRegExp(strippedSuffix), 'gi'),
        NEUTRAL_ENTITY_LABEL
      );
    }
    // Also scrub exact uppercase acronym if entity has 3+ initials (e.g., "OSS" -> "Operating Entity")
    const words = strippedSuffix.split(/\s+/).filter(Boolean);
    if (words.length >= 3) {
      const acronym = words.map((w) => w[0]).join('').toUpperCase();
      if (acronym.length >= 3 && acronym.length <= 6 && !/^(IRA|DBP|PTE|QBI|AGI|MAGI|SSA|IRS|FTB|EDD|DES|CPA|LLC|INC|SUI|SDI)$/.test(acronym)) {
        out = out.replace(new RegExp(`\\b${escapeRegExp(acronym)}\\b`, 'g'), NEUTRAL_ENTITY_LABEL);
      }
    }
  }

  // 10. Known personal names (full name first, then distinct first/last tokens >= 3 chars)
  const replacePersonName = (fullName: string | undefined, replacement: string) => {
    const trimmed = (fullName ?? '').trim();
    if (trimmed.length < 2 || GENERIC_NON_PII_NAMES.has(trimmed.toLowerCase())) return;
    out = out.replace(new RegExp(`\\b${escapeRegExp(trimmed)}\\b`, 'gi'), replacement);
    const parts = trimmed.split(/\s+/).filter(Boolean);
    for (const part of parts) {
      if (part.length >= 3 && !GENERIC_NON_PII_NAMES.has(part.toLowerCase())) {
        out = out.replace(new RegExp(`\\b${escapeRegExp(part)}\\b`, 'gi'), replacement);
      }
    }
  };
  replacePersonName(known?.primaryName, NEUTRAL_PRIMARY_LABEL);
  replacePersonName(known?.spouseName, NEUTRAL_SPOUSE_LABEL);

  return out.replace(/\s{2,}/g, ' ').trim();
}

/**
 * Recursively omits direct PII keys (`ein`, `entity_ein`, `business_ein`, `ssn`,
 * `address*`, `email*`, `phone*`, `account_number`, `business_website`, etc.) from any
 * exported JSON tree.
 */
export function stripSensitivePiiKeys<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripSensitivePiiKeys(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_PII_KEYS.has(key.toLowerCase())) {
        continue;
      }
      out[key] = stripSensitivePiiKeys(val);
    }
    return out as T;
  }
  return value;
}

function scrubTaxYearForExport(
  yr: TaxYearRecord,
  hasEntity: boolean,
  known: KnownProfileIdentifiers
): TaxYearRecord {
  const scrubbedScorp = {
    ...yr.scorp_1120s,
    entity_id: hasEntity ? 'entity-operating' : 'entity-none',
    entity_name: hasEntity ? NEUTRAL_ENTITY_LABEL : '',
  };
  delete (scrubbedScorp as Record<string, unknown>).entity_ein;

  const scrubbedDbp = {
    ...yr.dbp_and_retirement,
    dbp_plan_id: hasEntity ? 'dbp-operating' : 'dbp-plan',
  };

  const scrubbedDispositions = yr.lever_dispositions
    ? Object.fromEntries(
        Object.entries(yr.lever_dispositions).map(([leverId, disp]) => [
          leverId,
          {
            status: disp.status,
            note: scrubPiiFromFreeText(disp.note ?? '', known),
          },
        ])
      )
    : undefined;

  return {
    ...yr,
    ...(scrubbedDispositions ? { lever_dispositions: scrubbedDispositions } : {}),
    amended_unlock_reason: yr.amended_unlock_reason
      ? scrubPiiFromFreeText(yr.amended_unlock_reason, known)
      : undefined,
    scorp_1120s: scrubbedScorp,
    dbp_and_retirement: scrubbedDbp,
  };
}

function scrubCadenceForExport(
  cadence: CadenceForecasterState | undefined,
  hasEntity: boolean,
  known: KnownProfileIdentifiers,
  includeRawLedgerTransactions = false
): CadenceForecasterState | undefined {
  if (!cadence) return undefined;
  return {
    ...cadence,
    source_label: cadence.source_label
      ? scrubPiiFromFreeText(cadence.source_label, known)
      : hasEntity
      ? `${NEUTRAL_ENTITY_LABEL} — Ledger`
      : 'Ledger',
    payee_aliases: Array.isArray(cadence.payee_aliases)
      ? cadence.payee_aliases.map((a) => ({
          ...a,
          pattern: scrubPiiFromFreeText(a.pattern, known),
          canonical_name: scrubPiiFromFreeText(a.canonical_name, known),
        }))
      : [],
    transactions:
      includeRawLedgerTransactions && Array.isArray(cadence.transactions)
        ? cadence.transactions.map((tx) => ({
            ...tx,
            vendor: scrubPiiFromFreeText(tx.vendor, known),
            memo: scrubPiiFromFreeText(tx.memo, known),
            account: scrubPiiFromFreeText(tx.account, known),
            split_account: scrubPiiFromFreeText(tx.split_account, known),
            num: scrubPiiFromFreeText(tx.num, known),
          }))
        : [],
    transactions_stripped: !includeRawLedgerTransactions,
    ...(cadence.gl_import_review
      ? {
          gl_import_review: {
            ...cadence.gl_import_review,
            source_label: scrubPiiFromFreeText(cadence.gl_import_review.source_label ?? '', known),
          },
        }
      : {}),
  };
}

/**
 * Produces a strictly de-identified copy of a `TaxProfileRecord` for Export JSON:
 * - Preserves all financial figures, tax years, filing status, ages/birth years,
 *   state apportionment percentages, locked actuals, planning goals, and lever disposition notes.
 * - Strips/omits direct personal and entity identifiers (`ein`, `entity_ein`, `business_ein`,
 *   `ssn`, `business_website`, street addresses, emails, phone numbers, account numbers).
 * - Substitutes neutral display labels (`Taxpayer A`, `Spouse B`, `Operating Entity`).
 */
export function deidentifyProfileForExport(
  profile: TaxProfileRecord,
  options?: DeidentifyExportOptions
): TaxProfileRecord {
  const cloned = deepClone(profile);
  const setup = cloned.state.setup;
  const isMfj = setup.filing_status === 'married_filing_jointly';
  const hasEntity = Boolean(
    setup.has_scorp ||
      setup.business_name?.trim() ||
      cloned.entity_name?.trim() ||
      cloned.state.years.some((y) => Boolean(y.scorp_1120s.entity_name?.trim()))
  );

  const known: KnownProfileIdentifiers = {
    primaryName: setup.primary_name?.trim() || undefined,
    spouseName: setup.spouse_name?.trim() || undefined,
    entityName:
      setup.business_name?.trim() ||
      cloned.entity_name?.trim() ||
      cloned.state.years[0]?.scorp_1120s.entity_name?.trim() ||
      undefined,
    businessWebsite: setup.business_website?.trim() || undefined,
    ein:
      setup.business_ein?.trim() ||
      cloned.entity_ein?.trim() ||
      cloned.state.years[0]?.scorp_1120s.entity_ein?.trim() ||
      undefined,
  };

  const neutralHousehold = isMfj
    ? `${NEUTRAL_PRIMARY_LABEL} & ${NEUTRAL_SPOUSE_LABEL}`
    : NEUTRAL_PRIMARY_LABEL;
  const neutralEntity = hasEntity ? NEUTRAL_ENTITY_LABEL : '';
  const neutralProfileName = options?.preserveProfileLabel
    ? cloned.name
    : hasEntity
    ? `${NEUTRAL_ENTITY_LABEL} (${neutralHousehold})`
    : neutralHousehold;

  const scrubbedWorkDayLog = setup.state_workday_log
    ? {
        ...setup.state_workday_log,
        custom_holidays: Array.isArray(setup.state_workday_log.custom_holidays)
          ? setup.state_workday_log.custom_holidays.map((h) => ({
              ...h,
              name: scrubPiiFromFreeText(h.name ?? '', known) || 'Custom Holiday',
            }))
          : [],
        overrides: Array.isArray(setup.state_workday_log.overrides)
          ? setup.state_workday_log.overrides.map((o) => ({
              ...o,
              ...(o.label ? { label: scrubPiiFromFreeText(o.label, known) } : {}),
              ...(o.note ? { note: scrubPiiFromFreeText(o.note, known) } : {}),
            }))
          : [],
      }
    : undefined;

  const scrubbedSetup: SetupConfig = {
    ...setup,
    primary_name: NEUTRAL_PRIMARY_LABEL,
    spouse_name: isMfj ? NEUTRAL_SPOUSE_LABEL : '',
    business_name: neutralEntity,
    ...(scrubbedWorkDayLog ? { state_workday_log: scrubbedWorkDayLog } : {}),
  };
  delete (scrubbedSetup as unknown as Record<string, unknown>).business_ein;
  delete (scrubbedSetup as unknown as Record<string, unknown>).business_website;

  const scrubbedYears = cloned.state.years.map((yr) =>
    scrubTaxYearForExport(yr, hasEntity, known)
  );

  const scrubbedArchived: ArchivedActualsRecord[] = Array.isArray(cloned.state.archived_years)
    ? cloned.state.archived_years.map((arch) => ({
        ...arch,
        record: scrubTaxYearForExport(arch.record, hasEntity, known),
      }))
    : [];

  const scrubbedGuardrailAcks = cloned.state.guardrail_acknowledgments
    ? Object.fromEntries(
        Object.entries(cloned.state.guardrail_acknowledgments).map(([k, ack]) => [
          k,
          {
            ...ack,
            note: scrubPiiFromFreeText(ack.note ?? '', known),
            finding_message: scrubPiiFromFreeText(ack.finding_message ?? '', known),
          },
        ])
      )
    : undefined;

  const scrubbedFormsAcks = cloned.state.forms_checklist_acknowledgments
    ? Object.fromEntries(
        Object.entries(cloned.state.forms_checklist_acknowledgments).map(([k, ack]) => [
          k,
          {
            ...ack,
            note: scrubPiiFromFreeText(ack.note ?? '', known),
          },
        ])
      )
    : undefined;

  const scrubbedState: PlannerState = {
    ...cloned.state,
    setup: scrubbedSetup,
    years: scrubbedYears,
    archived_years: scrubbedArchived,
    ...(scrubbedGuardrailAcks ? { guardrail_acknowledgments: scrubbedGuardrailAcks } : {}),
    ...(scrubbedFormsAcks ? { forms_checklist_acknowledgments: scrubbedFormsAcks } : {}),
    ...(cloned.state.cadence_forecaster
      ? {
          cadence_forecaster: scrubCadenceForExport(
            cloned.state.cadence_forecaster,
            hasEntity,
            known,
            options?.includeRawLedgerTransactions === true
          ),
        }
      : {}),
  };

  const scrubbedProfile: Record<string, unknown> = {
    ...cloned,
    name: neutralProfileName,
    entity_name: neutralEntity,
    notes: cloned.notes ? scrubPiiFromFreeText(cloned.notes, known) : '',
    state: scrubbedState,
  };
  delete scrubbedProfile.entity_ein;

  return stripSensitivePiiKeys(scrubbedProfile) as unknown as TaxProfileRecord;
}

/**
 * Generates a neutral, PII-free snapshot filename for Export JSON downloads.
 */
export function buildDeidentifiedSnapshotFilename(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `deidentified-tax-plan-snapshot-${year}-${month}-${day}.json`;
}

// ============================================================================
// Optional Local-Only Identity Overlay (In-Memory Only, Never Persisted)
// ============================================================================

export function buildIdentityOverlayTemplateJson(): string {
  const template: Required<LocalIdentityOverlay> = {
    taxpayer_a_name: '',
    taxpayer_b_name: '',
    entity_legal_name: '',
    ein_masked: '',
    address_line: '',
    cpa_firm_name: '',
  };
  return JSON.stringify(template, null, 2);
}

export interface ParsedIdentityOverlayResult {
  overlay: LocalIdentityOverlay;
  populatedFieldCount: number;
}

export function parseIdentityOverlayJson(rawText: string): ParsedIdentityOverlayResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error(
      'Invalid JSON file: please choose a valid local identity overlay JSON file.'
    );
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(
      'Invalid identity overlay: expected a JSON object with optional fields such as taxpayer_a_name, taxpayer_b_name, entity_legal_name, ein_masked, address_line, and cpa_firm_name.'
    );
  }

  const rec = parsed as Record<string, unknown>;
  let recognizedKeyCount = 0;
  let populatedFieldCount = 0;
  const overlay: LocalIdentityOverlay = {};

  for (const key of IDENTITY_OVERLAY_KEYS) {
    if (key in rec) {
      recognizedKeyCount++;
      const val = rec[key];
      if (typeof val === 'string') {
        const trimmed = val.trim();
        if (trimmed) {
          overlay[key] = trimmed;
          populatedFieldCount++;
        }
      }
    }
  }

  if (recognizedKeyCount === 0) {
    throw new Error(
      'Unrecognized overlay JSON: expected one or more fields from taxpayer_a_name, taxpayer_b_name, entity_legal_name, ein_masked, address_line, or cpa_firm_name.'
    );
  }

  return { overlay, populatedFieldCount };
}

export function hasActiveIdentityOverlay(
  overlay: LocalIdentityOverlay | null | undefined
): overlay is LocalIdentityOverlay {
  if (!overlay) return false;
  return IDENTITY_OVERLAY_KEYS.some((k) => Boolean(overlay[k]?.trim()));
}

/**
 * Resolves effective display names for on-screen headers & CPA PDF exports without
 * mutating the underlying SetupConfig or persisted PlannerState.
 */
export function resolveOverlayDisplayIdentity(
  setup: SetupConfig,
  fallbackEntityName: string,
  fallbackEntityEin: string,
  overlay: LocalIdentityOverlay | null | undefined
): {
  primaryName: string;
  spouseName: string;
  entityName: string;
  entityEin: string;
  addressLine: string;
  cpaFirmName: string;
  profileHeaderTitle: string;
  isOverlayActive: boolean;
} {
  const isMfj = setup.filing_status === 'married_filing_jointly';
  const active = hasActiveIdentityOverlay(overlay);
  const basePrimary = setup.primary_name?.trim() || NEUTRAL_PRIMARY_LABEL;
  const baseSpouse = isMfj ? setup.spouse_name?.trim() || NEUTRAL_SPOUSE_LABEL : '';

  const primaryName = (active && overlay.taxpayer_a_name?.trim()) || basePrimary;
  const spouseName = isMfj
    ? (active && overlay.taxpayer_b_name?.trim()) || baseSpouse
    : '';
  const entityName =
    (active && overlay.entity_legal_name?.trim()) ||
    setup.business_name?.trim() ||
    fallbackEntityName;
  const entityEin =
    (active && overlay.ein_masked?.trim()) ||
    setup.business_ein?.trim() ||
    fallbackEntityEin;
  const addressLine = (active && overlay.address_line?.trim()) || '';
  const cpaFirmName = (active && overlay.cpa_firm_name?.trim()) || '';

  const householdLabel = isMfj && spouseName ? `${primaryName} & ${spouseName}` : primaryName;
  const profileHeaderTitle = entityName
    ? `${entityName} (${householdLabel})`
    : householdLabel;

  return {
    primaryName,
    spouseName,
    entityName,
    entityEin,
    addressLine,
    cpaFirmName,
    profileHeaderTitle,
    isOverlayActive: active,
  };
}
