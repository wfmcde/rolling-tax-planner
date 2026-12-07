import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Building2,
  CalendarClock,
  CalendarRange,
  ChevronDown,
  Compass,
  Download,
  FileDown,
  FileSpreadsheet,
  FolderKanban,
  GitCompareArrows,
  Landmark,
  Layers,
  MapPin,
  Menu,
  Printer,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Upload,
  UserCheck,
  X,
} from 'lucide-react';
import type {
  CadenceForecasterState,
  FormsCheckAcknowledgment,
  GlImportProposalKey,
  GuardrailAcknowledgment,
  LocalIdentityOverlay,
  MultiProfileStore,
  NewProfileOptions,
  PlannerState,
  PlanningGoalGuardrail,
  PnlBalanceSheetState,
  PushToHorizonImpact,
  ScenarioDefinition,
  ScheduleViewConfig,
  SetupConfig,
  TaxProfileRecord,
  TaxYearRecord,
  WorkspaceProfileMode,
  WorkspaceTab,
} from './types/tax';
import {
  createInitialBaselineState,
  projectNextYear,
  reconcileDerivedPlannerState,
  rollWindowForward,
} from './engine/baseline';
import { calculateSixYearPlan } from './engine/taxEngine';
import { runGuardrailValidation } from './engine/validator';
import { buildFilingFormsMap, buildFormsVerificationChecklist } from './engine/formsMap';
import {
  buildCpaProjectionCsv,
  calculatePnlBalanceSheet,
  createInitialPnlBalanceSheetState,
  type ComputedPnlBalanceSheet,
} from './engine/pnlBalanceSheet';
import {
  aggregateCadenceStateRevenue,
  applySelectedGlLinesToHorizonPlan,
  computeCadenceForecast,
  createInitialCadenceForecasterState,
  markGlImportProposalsPushed,
} from './engine/cadenceEngine';
import { reconcilePnlStateToHorizonRevenue } from './engine/cpaHorizonSummary';
import { evaluateAllPlanningGoals, resolvePlanningGoals } from './engine/planningGoals';
import {
  addProfileToStore,
  applyImportedSnapshotToStore,
  buildFreshBlankUserRecord,
  buildFreshTestPersonaRecord,
  clearPreImportBackup,
  deleteProfileFromStore,
  duplicateProfileInStore,
  getActiveProfile,
  loadIsolatedSandboxProfile,
  loadMultiProfileStore,
  loadPreImportBackup,
  loadWorkspaceProfileMode,
  parseAndValidateProfileSnapshot,
  renameProfileInStore,
  saveIsolatedSandboxProfile,
  saveMultiProfileStore,
  savePreImportBackup,
  saveWorkspaceProfileMode,
  serializeAllProfilesBackup,
  serializeSingleProfileBackup,
  switchActiveProfileInStore,
  updateActiveProfileStateInStore,
  upsertWebsiteSampleInStore,
  type ParsedProfileImport,
  type PreImportBackupRecord,
  type SnapshotImportMode,
} from './engine/profileStore';
import {
  AUDIT_FIXTURE_FILENAME,
  buildDeterministicAuditFixtureJson,
} from './data/auditFixture';
import {
  addApportionmentState,
  applySetupApportionmentToYear,
  getActiveBusinessStates,
  getSetupStates,
  normalizeStateApportionmentConfig,
  replaceApportionmentStateCode,
  resolveStateApportionmentForYear,
  setYearStateApportionmentOverride,
  updateYearStateApportionmentSplit,
} from './utils/setupHelpers';
import {
  ALL_SCREENS_EXPORT_ORDER,
  exportActiveScreenToVectorPdf,
  exportAllScreensToVectorPdf,
  type MultiScreenPdfSection,
} from './utils/screenPdfExport';
import { HorizonView } from './components/HorizonView';
import { SetupView } from './components/SetupView';
import { TransactionCadenceView } from './components/TransactionCadenceView';
import { Form1040View } from './components/Form1040View';
import { SCorpView } from './components/SCorpView';
import { DbpView } from './components/DbpView';
import { MultiStateView } from './components/MultiStateView';
import { FormsMapView } from './components/FormsMapView';
import { ScenariosAiView } from './components/ScenariosAiView';
import { RollForwardModal } from './components/RollForwardModal';
import { CpaPrintPackageModal } from './components/CpaPrintPackageModal';
import { ProfileSwitcher } from './components/ProfileSwitcher';
import { ProfilesManagerModal } from './components/ProfilesManagerModal';
import { ImportSnapshotModal } from './components/ImportSnapshotModal';
import { exportShadowTaxReturnXlsx } from './utils/shadowReturnExport';
import {
  DEIDENTIFIED_EXPORT_BADGE,
  IDENTITY_OVERLAY_TEMPLATE_FILENAME,
  buildDeidentifiedSnapshotFilename,
  buildIdentityOverlayTemplateJson,
  hasActiveIdentityOverlay,
  parseIdentityOverlayJson,
  resolveOverlayDisplayIdentity,
} from './utils/exportImport';
import { PrintExportContext } from './context/PrintExportContext';

const TAB_LABELS: Record<WorkspaceTab, string> = {
  setup: 'Setup & Profile',
  horizon: 'Seven-Year Horizon',
  dbp: 'DBP & Retirement',
  cadence_forecaster: 'Transaction Cadence Forecast',
  form1040: 'Form 1040 Return',
  scorp: 'S-Corp (1120-S)',
  multistate: 'Multi-State & PTE',
  forms: 'IRS Forms Map',
  scenarios: 'Scenarios & AI',
};

export function App() {
  const [workspaceMode, setWorkspaceMode] = useState<WorkspaceProfileMode>(() =>
    loadWorkspaceProfileMode()
  );
  const [profileStore, setProfileStore] = useState<MultiProfileStore>(() =>
    loadMultiProfileStore()
  );
  const [testPersonaRecord, setTestPersonaRecord] = useState<TaxProfileRecord>(() =>
    loadIsolatedSandboxProfile('test_persona')
  );
  const [blankUserRecord, setBlankUserRecord] = useState<TaxProfileRecord>(() =>
    loadIsolatedSandboxProfile('blank_user')
  );

  const myActiveProfile = useMemo(() => getActiveProfile(profileStore), [profileStore]);
  const activeProfile = useMemo(() => {
    if (workspaceMode === 'test_persona') return testPersonaRecord;
    if (workspaceMode === 'blank_user') return blankUserRecord;
    return myActiveProfile;
  }, [workspaceMode, testPersonaRecord, blankUserRecord, myActiveProfile]);

  const state = activeProfile.state;

  const setState = (
    nextOrUpdater: PlannerState | ((prev: PlannerState) => PlannerState)
  ) => {
    if (workspaceMode === 'test_persona') {
      setTestPersonaRecord((prevRec) => ({
        ...prevRec,
        updated_at: new Date().toISOString(),
        state:
          typeof nextOrUpdater === 'function' ? nextOrUpdater(prevRec.state) : nextOrUpdater,
      }));
      return;
    }
    if (workspaceMode === 'blank_user') {
      setBlankUserRecord((prevRec) => ({
        ...prevRec,
        updated_at: new Date().toISOString(),
        state:
          typeof nextOrUpdater === 'function' ? nextOrUpdater(prevRec.state) : nextOrUpdater,
      }));
      return;
    }
    setProfileStore((prevStore) =>
      updateActiveProfileStateInStore(prevStore, (prevState) =>
        typeof nextOrUpdater === 'function' ? nextOrUpdater(prevState) : nextOrUpdater
      )
    );
  };

  const [activeTab, setActiveTab] = useState<WorkspaceTab>('horizon');
  const [selectedYear, setSelectedYear] = useState<number>(state.setup.anchor_actuals_year);
  const [showRollModal, setShowRollModal] = useState(false);
  const [showHorizonCpaModal, setShowHorizonCpaModal] = useState(false);
  const [profilesModalMode, setProfilesModalMode] = useState<'list' | 'create' | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [importNotice, setImportNotice] = useState<{
    type: 'ok' | 'error';
    text: string;
    canUndoImport?: boolean;
  } | null>(null);
  const [importRevision, setImportRevision] = useState(0);
  const [preImportBackup, setPreImportBackup] = useState<PreImportBackupRecord | null>(() =>
    loadPreImportBackup()
  );
  const [pendingSnapshotImport, setPendingSnapshotImport] = useState<{
    parsed: ParsedProfileImport;
    filename: string;
  } | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    saveWorkspaceProfileMode(workspaceMode);
  }, [workspaceMode]);

  useEffect(() => {
    saveMultiProfileStore(profileStore);
  }, [profileStore]);

  useEffect(() => {
    saveIsolatedSandboxProfile('test_persona', testPersonaRecord);
  }, [testPersonaRecord]);

  useEffect(() => {
    saveIsolatedSandboxProfile('blank_user', blankUserRecord);
  }, [blankUserRecord]);

  // Keep selectedYear valid whenever switching profiles or rolling the window
  useEffect(() => {
    if (!state.setup.forecast_years.includes(selectedYear)) {
      setSelectedYear(state.setup.anchor_actuals_year);
    }
  }, [state.setup.forecast_years, state.setup.anchor_actuals_year, selectedYear]);

  const computed = useMemo(
    () => calculateSixYearPlan(state.setup, state.years),
    [state.setup, state.years]
  );

  const issues = useMemo(
    () => runGuardrailValidation(state.setup, state.years, computed),
    [state.setup, state.years, computed]
  );

  const formsMap = useMemo(
    () => buildFilingFormsMap(state.setup, computed),
    [state.setup, computed]
  );

  const formsChecklist = useMemo(
    () => buildFormsVerificationChecklist(state.setup, computed),
    [state.setup, computed]
  );

  const formsChecklistPendingCount = useMemo(() => {
    const acks = state.forms_checklist_acknowledgments ?? {};
    return formsChecklist.filter((item) => !acks[item.id]).length;
  }, [formsChecklist, state.forms_checklist_acknowledgments]);

  const handleUpdateSetup = (nextSetup: SetupConfig) => {
    setState((prev) => {
      const termChanged =
        prev.setup.dbp_planned_termination_year !== nextSetup.dbp_planned_termination_year;
      const businessChanged =
        prev.setup.business_name !== nextSetup.business_name ||
        prev.setup.business_ein !== nextSetup.business_ein;
      const statesChanged =
        prev.setup.home_state !== nextSetup.home_state ||
        prev.setup.secondary_state !== nextSetup.secondary_state ||
        prev.setup.multi_state_active !== nextSetup.multi_state_active;
      const apportionmentChanged =
        JSON.stringify(prev.setup.state_revenue_apportionment ?? null) !==
        JSON.stringify(nextSetup.state_revenue_apportionment ?? null);
      const primarySsSuspChanged =
        Boolean(prev.setup.primary_profile?.social_security?.suspend_fra_to_70) !==
          Boolean(nextSetup.primary_profile?.social_security?.suspend_fra_to_70) ||
        (prev.setup.primary_profile?.social_security?.suspend_start_year ?? null) !==
          (nextSetup.primary_profile?.social_security?.suspend_start_year ?? null) ||
        (prev.setup.primary_profile?.social_security?.resume_age ?? 70) !==
          (nextSetup.primary_profile?.social_security?.resume_age ?? 70);
      const spouseSsSuspChanged =
        Boolean(prev.setup.spouse_profile?.social_security?.suspend_fra_to_70) !==
          Boolean(nextSetup.spouse_profile?.social_security?.suspend_fra_to_70) ||
        (prev.setup.spouse_profile?.social_security?.suspend_start_year ?? null) !==
          (nextSetup.spouse_profile?.social_security?.suspend_start_year ?? null) ||
        (prev.setup.spouse_profile?.social_security?.resume_age ?? 70) !==
          (nextSetup.spouse_profile?.social_security?.resume_age ?? 70);

      const alignYearSsModes = (yearsList: TaxYearRecord[]): TaxYearRecord[] => {
        if (!primarySsSuspChanged && !spouseSsSuspChanged) return yearsList;
        return yearsList.map((yr) => {
          if (yr.is_locked_actuals || yr.tax_year < nextSetup.current_tax_year) return yr;
          return {
            ...yr,
            form_1040: {
              ...yr.form_1040,
              ...(primarySsSuspChanged ? { ss_bill_mode: undefined } : {}),
              ...(spouseSsSuspChanged ? { ss_debra_mode: undefined } : {}),
            },
          };
        });
      };

      if (!termChanged && !businessChanged && !statesChanged && !apportionmentChanged) {
        return reconcileDerivedPlannerState({
          ...prev,
          setup: nextSetup,
          years: alignYearSsModes(prev.years),
        });
      }

      const prevHomeState = (prev.setup.home_state ?? '').trim().toUpperCase();
      const prevSecondaryState = (prev.setup.secondary_state ?? '').trim().toUpperCase();
      const nextHomeState = (nextSetup.home_state ?? '').trim().toUpperCase();
      const nextSecondaryState = (nextSetup.secondary_state ?? '').trim().toUpperCase();
      const prevActiveStates = getActiveBusinessStates(prev.setup);

      // If Section 2 home/secondary state changed without an explicit apportionment edit, transfer split codes cleanly
      let effectiveNextSetup: SetupConfig = nextSetup;
      if (statesChanged && !apportionmentChanged) {
        if (prevHomeState !== nextHomeState) {
          effectiveNextSetup = replaceApportionmentStateCode(
            effectiveNextSetup,
            prevHomeState,
            nextHomeState
          );
        }
        if (prevSecondaryState !== nextSecondaryState) {
          effectiveNextSetup = replaceApportionmentStateCode(
            effectiveNextSetup,
            prevSecondaryState,
            nextSecondaryState
          );
        }
      }
      if (statesChanged || apportionmentChanged) {
        effectiveNextSetup = {
          ...effectiveNextSetup,
          state_revenue_apportionment: normalizeStateApportionmentConfig(
            effectiveNextSetup.state_revenue_apportionment,
            effectiveNextSetup
          ),
        };
      }

      const nextActiveStates = getActiveBusinessStates(effectiveNextSetup);
      const removedStates = new Set(
        prevActiveStates.filter((code) => !nextActiveStates.includes(code))
      );
      const termYear = effectiveNextSetup.dbp_planned_termination_year;

      const referenceDbpContrib =
        prev.years.find((y) => y.dbp_and_retirement.dbp_actual_contribution > 0)?.dbp_and_retirement
          .dbp_actual_contribution ?? 0;
      const referenceDbpMax =
        prev.years.find((y) => y.dbp_and_retirement.dbp_max_deductible_contribution > 0)
          ?.dbp_and_retirement.dbp_max_deductible_contribution ?? referenceDbpContrib;

      const updatedYears = alignYearSsModes(prev.years).map((yr) => {
        let nextYr = yr;

        if (businessChanged) {
          nextYr = {
            ...nextYr,
            scorp_1120s: {
              ...nextYr.scorp_1120s,
              entity_name:
                nextSetup.business_name !== undefined
                  ? nextSetup.business_name
                  : nextYr.scorp_1120s.entity_name,
              entity_ein:
                nextSetup.business_ein !== undefined
                  ? nextSetup.business_ein
                  : nextYr.scorp_1120s.entity_ein,
            },
          };
        }

        if (statesChanged && !nextYr.is_locked_actuals) {
          const updatedFilings = [...nextYr.state_filings];
          if (nextHomeState) {
            const homeIdx = updatedFilings.findIndex(
              (sf) => sf.state_code === nextHomeState || sf.state_code === prevHomeState
            );
            if (homeIdx >= 0) {
              updatedFilings[homeIdx] = {
                ...updatedFilings[homeIdx],
                state_code: nextHomeState,
                residency_status: 'resident',
              };
            } else {
              updatedFilings.unshift({
                state_code: nextHomeState,
                residency_status: 'resident',
                residency_start_date: `${nextYr.tax_year}-01-01`,
                residency_end_date: `${nextYr.tax_year}-12-31`,
                residency_day_or_income_ratio: 1,
                state_return_type: `${nextHomeState} Resident Return`,
                state_apportionment_factor: nextSetup.multi_state_active && nextSecondaryState ? 0.5 : 1,
                state_pte_elected: nextSetup.has_pte,
                other_state_credits_claimed: 0,
                state_tax_withholding_and_estimates: 0,
              });
            }
          }
          if (nextSetup.multi_state_active && nextSecondaryState && nextSecondaryState !== nextHomeState) {
            const secIdx = updatedFilings.findIndex(
              (sf) => sf.state_code === nextSecondaryState || (prevSecondaryState && sf.state_code === prevSecondaryState && sf.state_code !== nextHomeState)
            );
            if (secIdx >= 0) {
              updatedFilings[secIdx] = {
                ...updatedFilings[secIdx],
                state_code: nextSecondaryState,
              };
            } else {
              updatedFilings.push({
                state_code: nextSecondaryState,
                residency_status: 'non_resident',
                residency_start_date: `${nextYr.tax_year}-01-01`,
                residency_end_date: `${nextYr.tax_year}-12-31`,
                residency_day_or_income_ratio: 0,
                state_return_type: `${nextSecondaryState} Non-Resident Return`,
                state_apportionment_factor: 0,
                state_pte_elected: false,
                other_state_credits_claimed: 0,
                state_tax_withholding_and_estimates: 0,
              });
            }
          }
          nextYr = {
            ...nextYr,
            state_filings: updatedFilings,
          };
        }

        if ((statesChanged || apportionmentChanged) && !nextYr.is_locked_actuals) {
          if (removedStates.size > 0 && nextYr.state_filings.length > 1) {
            const prunedFilings = nextYr.state_filings.filter(
              (sf) => !removedStates.has(sf.state_code) || sf.residency_status !== 'non_resident'
            );
            if (prunedFilings.length > 0) {
              nextYr = {
                ...nextYr,
                state_filings: prunedFilings,
              };
            }
          }
          nextYr = applySetupApportionmentToYear(nextYr, effectiveNextSetup);
        }

        if (prev.setup.has_pte && !nextSetup.has_pte && !nextYr.is_locked_actuals) {
          nextYr = {
            ...nextYr,
            scorp_1120s: {
              ...nextYr.scorp_1120s,
              pte_election_active: false,
            },
            state_filings: nextYr.state_filings.map((sf) => ({
              ...sf,
              state_pte_elected: false,
            })),
          };
        }

        if (!termChanged || nextYr.is_locked_actuals) return nextYr;

        if (termYear === null) {
          const restoredContrib =
            nextYr.dbp_and_retirement.dbp_actual_contribution > 0
              ? nextYr.dbp_and_retirement.dbp_actual_contribution
              : referenceDbpContrib;
          return {
            ...nextYr,
            dbp_and_retirement: {
              ...nextYr.dbp_and_retirement,
              dbp_status: 'active' as const,
              dbp_target_termination_year: 2099,
              dbp_max_deductible_contribution: Math.max(
                referenceDbpMax,
                nextYr.dbp_and_retirement.dbp_max_deductible_contribution
              ),
              dbp_actual_contribution: restoredContrib,
              rollover_amount: 0,
              rollover_amount_override: false,
              rollover_source_type: 'None',
            },
          };
        }

        if (nextYr.tax_year > termYear) {
          return {
            ...nextYr,
            dbp_and_retirement: {
              ...nextYr.dbp_and_retirement,
              dbp_status: 'terminated' as const,
              dbp_target_termination_year: termYear,
              dbp_max_deductible_contribution: 0,
              dbp_actual_contribution: 0,
              rollover_amount: 0,
              rollover_amount_override: false,
              rollover_source_type: 'None',
            },
          };
        }

        if (nextYr.tax_year === termYear) {
          const halfRef = Math.round(referenceDbpContrib * 0.5);
          const termContrib =
            nextYr.dbp_and_retirement.dbp_actual_contribution > 0
              ? Math.min(nextYr.dbp_and_retirement.dbp_actual_contribution, halfRef || nextYr.dbp_and_retirement.dbp_actual_contribution)
              : halfRef;
          return {
            ...nextYr,
            dbp_and_retirement: {
              ...nextYr.dbp_and_retirement,
              dbp_status: 'terminating' as const,
              dbp_target_termination_year: termYear,
              dbp_max_deductible_contribution: Math.max(
                referenceDbpMax,
                nextYr.dbp_and_retirement.dbp_max_deductible_contribution
              ),
              dbp_actual_contribution: termContrib,
              rollover_amount: nextYr.dbp_and_retirement.rollover_amount,
              rollover_amount_override: false,
              rollover_source_type: 'Defined Benefit Plan Termination',
            },
          };
        }

        const activeContrib =
          nextYr.dbp_and_retirement.dbp_actual_contribution > 0
            ? nextYr.dbp_and_retirement.dbp_actual_contribution
            : referenceDbpContrib;
        return {
          ...nextYr,
          dbp_and_retirement: {
            ...nextYr.dbp_and_retirement,
            dbp_status: 'active' as const,
            dbp_target_termination_year: termYear,
            dbp_max_deductible_contribution: Math.max(
              referenceDbpMax,
              nextYr.dbp_and_retirement.dbp_max_deductible_contribution
            ),
            dbp_actual_contribution: activeContrib,
            rollover_amount: 0,
            rollover_amount_override: false,
            rollover_source_type: 'None',
          },
        };
      });

      let nextPnlBalanceSheet = prev.pnl_balance_sheet;
      if ((statesChanged || apportionmentChanged) && nextPnlBalanceSheet) {
        const syncedProjYr = updatedYears.find(
          (y) => y.tax_year === nextPnlBalanceSheet!.projection_year && !y.is_locked_actuals
        );
        if (syncedProjYr) {
          const r2 = (n: number) => Math.round(n * 100) / 100;
          const caLine = nextPnlBalanceSheet.pnl.ca_revenue ?? { ytd: 0, remaining: 0 };
          const azLine = nextPnlBalanceSheet.pnl.az_revenue ?? { ytd: 0, remaining: 0 };
          nextPnlBalanceSheet = {
            ...nextPnlBalanceSheet,
            pnl: {
              ...nextPnlBalanceSheet.pnl,
              ca_revenue: {
                ytd: caLine.ytd,
                remaining: r2(Math.max(0, syncedProjYr.scorp_1120s.ca_revenue) - caLine.ytd),
              },
              az_revenue: {
                ytd: azLine.ytd,
                remaining: r2(Math.max(0, syncedProjYr.scorp_1120s.az_revenue) - azLine.ytd),
              },
            },
          };
        }
      }

      return reconcileDerivedPlannerState({
        ...prev,
        setup: effectiveNextSetup,
        years: updatedYears,
        ...(nextPnlBalanceSheet ? { pnl_balance_sheet: nextPnlBalanceSheet } : {}),
      });
    });
  };

  const handleReprojectForecast = () => {
    setState((prev) => {
      const year1 = prev.years[0];
      const nextYears: TaxYearRecord[] = [year1];
      for (let i = 1; i < 6; i++) {
        nextYears.push(projectNextYear(nextYears[i - 1], year1.tax_year + i, prev.setup));
      }
      return {
        ...prev,
        setup: {
          ...prev.setup,
          forecast_years: nextYears.map((y) => y.tax_year),
        },
        years: nextYears,
      };
    });
  };

  const handleUpdateYear = (
    taxYear: number,
    updater: (yr: TaxYearRecord) => TaxYearRecord
  ) => {
    setState((prev) => {
      let nextSetup = prev.setup;
      const nextYears = prev.years.map((prevYr) => {
        if (prevYr.tax_year !== taxYear) return prevYr;
        const rawUpdatedYr = updater(prevYr);
        const capContribChanged =
          rawUpdatedYr.scorp_1120s.capital_contributions !==
          prevYr.scorp_1120s.capital_contributions;
        const updatedYr: TaxYearRecord = capContribChanged
          ? {
              ...rawUpdatedYr,
              scorp_1120s: {
                ...rawUpdatedYr.scorp_1120s,
                capital_contributions_source:
                  rawUpdatedYr.scorp_1120s.capital_contributions_source ?? 'manual',
              },
            }
          : rawUpdatedYr;

        if (!updatedYr.is_locked_actuals) {
          const prevActiveStates = getActiveBusinessStates(prev.setup);
          const revChanged =
            updatedYr.scorp_1120s.ca_revenue !== prevYr.scorp_1120s.ca_revenue ||
            updatedYr.scorp_1120s.az_revenue !== prevYr.scorp_1120s.az_revenue;

          const filingsFactorsChanged =
            updatedYr.state_filings.length !== prevYr.state_filings.length ||
            updatedYr.state_filings.some((sf, idx) => {
              const prevSf = prevYr.state_filings[idx];
              return (
                !prevSf ||
                prevSf.state_code !== sf.state_code ||
                Math.abs(prevSf.state_apportionment_factor - sf.state_apportionment_factor) > 0.0001
              );
            });

          if (revChanged && prevActiveStates.length >= 2) {
            const exactCaRev = Math.round(Math.max(0, updatedYr.scorp_1120s.ca_revenue));
            const exactAzRev = Math.round(Math.max(0, updatedYr.scorp_1120s.az_revenue));
            const totalRev = exactCaRev + exactAzRev;
            if (totalRev > 0) {
              const nextPrimaryPct = Math.round((exactCaRev / totalRev) * 1000) / 10;
              nextSetup = setYearStateApportionmentOverride(
                prev.setup,
                taxYear,
                nextPrimaryPct
              );
              const resolvedAfter = resolveStateApportionmentForYear(nextSetup, taxYear);
              const pCode = resolvedAfter.primaryCode;
              const sCode = resolvedAfter.secondaryCode;
              const caFactor = exactCaRev / totalRev;
              const azFactor = exactAzRev / totalRev;
              return {
                ...updatedYr,
                scorp_1120s: {
                  ...updatedYr.scorp_1120s,
                  ca_revenue: exactCaRev,
                  az_revenue: exactAzRev,
                  gross_receipts_revenue: totalRev,
                  state_sourcing_breakdown: resolvedAfter.activeStates.map((code) => ({
                    state_code: code,
                    apportionment_percent:
                      code === pCode
                        ? Number((caFactor * 100).toFixed(2))
                        : code === sCode
                        ? Number((azFactor * 100).toFixed(2))
                        : 0,
                  })),
                },
                state_filings: updatedYr.state_filings.map((sf) =>
                  sf.state_code === pCode
                    ? { ...sf, state_apportionment_factor: caFactor }
                    : sf.state_code === sCode
                    ? { ...sf, state_apportionment_factor: azFactor }
                    : resolvedAfter.activeStates.includes(sf.state_code)
                    ? { ...sf, state_apportionment_factor: 0 }
                    : sf
                ),
              };
            }
          } else if (filingsFactorsChanged && updatedYr.state_filings.length > 0) {
            let workingSetup = prev.setup;
            // Register any newly added jurisdiction from Multi-State Sourcing into Setup's state list
            for (const sf of updatedYr.state_filings) {
              if (!getActiveBusinessStates(workingSetup).includes(sf.state_code)) {
                workingSetup = addApportionmentState(workingSetup, sf.state_code);
              }
            }
            const activeCodes = getActiveBusinessStates(workingSetup);
            if (activeCodes.length >= 2) {
              const splitMap: Record<string, number> = {};
              let sumPct = 0;
              for (const code of activeCodes) {
                const match = updatedYr.state_filings.find((sf) => sf.state_code === code);
                const pct = match ? Math.round(match.state_apportionment_factor * 1000) / 10 : 0;
                splitMap[code] = pct;
                sumPct += pct;
              }
              if (sumPct > 0) {
                nextSetup = updateYearStateApportionmentSplit(workingSetup, taxYear, splitMap);
                return applySetupApportionmentToYear(updatedYr, nextSetup);
              }
              nextSetup = workingSetup;
            }
          }
        }

        return updatedYr;
      });

      let nextPnlBalanceSheet = prev.pnl_balance_sheet;
      if (nextPnlBalanceSheet && taxYear === nextPnlBalanceSheet.projection_year) {
        const prevTargetYr = prev.years.find((y) => y.tax_year === taxYear);
        const nextTargetYr = nextYears.find((y) => y.tax_year === taxYear);
        if (prevTargetYr && nextTargetYr && !nextTargetYr.is_locked_actuals) {
          const r2 = (n: number) => Math.round(n * 100) / 100;
          const revUpdated =
            nextTargetYr.scorp_1120s.ca_revenue !== prevTargetYr.scorp_1120s.ca_revenue ||
            nextTargetYr.scorp_1120s.az_revenue !== prevTargetYr.scorp_1120s.az_revenue;
          const dbpUpdated =
            nextTargetYr.dbp_and_retirement.dbp_actual_contribution !==
            prevTargetYr.dbp_and_retirement.dbp_actual_contribution;

          if (revUpdated || dbpUpdated) {
            const caLine = nextPnlBalanceSheet.pnl.ca_revenue ?? { ytd: 0, remaining: 0 };
            const azLine = nextPnlBalanceSheet.pnl.az_revenue ?? { ytd: 0, remaining: 0 };
            const dbpLine = nextPnlBalanceSheet.pnl.dbp_contribution ?? { ytd: 0, remaining: 0 };
            const nextManualRet = dbpUpdated && nextPnlBalanceSheet.retirement_line17_manual_overrides
              ? {
                  ...nextPnlBalanceSheet.retirement_line17_manual_overrides,
                  dbp_contribution: false,
                }
              : nextPnlBalanceSheet.retirement_line17_manual_overrides;
            nextPnlBalanceSheet = {
              ...nextPnlBalanceSheet,
              ...(nextManualRet ? { retirement_line17_manual_overrides: nextManualRet } : {}),
              pnl: {
                ...nextPnlBalanceSheet.pnl,
                ...(revUpdated
                  ? {
                      ca_revenue: {
                        ytd: caLine.ytd,
                        remaining: r2(Math.max(0, nextTargetYr.scorp_1120s.ca_revenue) - caLine.ytd),
                      },
                      az_revenue: {
                        ytd: azLine.ytd,
                        remaining: r2(Math.max(0, nextTargetYr.scorp_1120s.az_revenue) - azLine.ytd),
                      },
                    }
                  : {}),
                ...(dbpUpdated
                  ? {
                      dbp_contribution: {
                        ytd: dbpLine.ytd,
                        remaining: r2(
                          Math.max(0, nextTargetYr.dbp_and_retirement.dbp_actual_contribution) -
                            dbpLine.ytd
                        ),
                      },
                    }
                  : {}),
              },
            };
          }
        }
      }

      return reconcileDerivedPlannerState({
        ...prev,
        setup: nextSetup,
        years: nextYears,
        ...(nextPnlBalanceSheet ? { pnl_balance_sheet: nextPnlBalanceSheet } : {}),
      });
    });
  };

  const handleConfirmRoll = (overrides: {
    w2_wages_total: number;
    schedule_k1_ordinary_income: number;
    taxable_income: number;
    officer_w2_wages: number;
    scorp_distributions_total: number;
    dbp_actual_contribution: number;
  }) => {
    const yr1Comp = computed[0];
    const nextState = rollWindowForward(state, overrides, {
      adjusted_gross_income: yr1Comp.form_1040_out.adjusted_gross_income,
      taxable_income: yr1Comp.form_1040_out.taxable_income,
      federal_income_tax: yr1Comp.form_1040_out.federal_income_tax,
      total_state_tax: yr1Comp.total_state_tax,
      effective_tax_rate: yr1Comp.form_1040_out.effective_tax_rate,
    });
    setState(nextState);
    setSelectedYear(nextState.setup.anchor_actuals_year);
    setShowRollModal(false);
    setActiveTab('horizon');
  };

  const handleAdoptScenario = (scenario: ScenarioDefinition) => {
    setState((prev) => ({
      ...prev,
      setup: scenario.setup,
      years: scenario.years,
    }));
  };

  const handleUpdateScheduleView = (nextScheduleView: ScheduleViewConfig) => {
    setState((prev) => ({
      ...prev,
      schedule_view: nextScheduleView,
    }));
  };

  const activePnlState: PnlBalanceSheetState = useMemo(() => {
    if (state.pnl_balance_sheet) return state.pnl_balance_sheet;
    const yr2026 = state.years.find((y) => y.tax_year === 2026) ?? state.years[1];
    return createInitialPnlBalanceSheetState(
      yr2026,
      computed[0]?.scorp_out.stock_basis_ending ?? 0,
      state.setup
    );
  }, [state.pnl_balance_sheet, state.years, state.setup, computed]);

  const handleUpdatePnlState = (
    updater: (prev: PnlBalanceSheetState) => PnlBalanceSheetState
  ) => {
    setState((prev) => {
      const yr2026 = prev.years.find((y) => y.tax_year === 2026) ?? prev.years[1];
      const base =
        prev.pnl_balance_sheet ??
        createInitialPnlBalanceSheetState(
          yr2026,
          computed[0]?.scorp_out.stock_basis_ending ?? 0,
          prev.setup
        );
      const nextPnl = updater(base);

      // Keep matching cadence_forecaster balance sheet fields in sync when edited from 1120-S Schedule L
      let nextCadence = prev.cadence_forecaster;
      if (nextCadence && nextCadence.projection_year === nextPnl.projection_year) {
        const bsPatch: Partial<CadenceForecasterState['balance_sheet']> = {};
        const prevBs = base.balance_sheet;
        const currBs = nextPnl.balance_sheet;
        if (currBs.operating_cash_beg !== prevBs.operating_cash_beg) {
          bsPatch.operating_cash_beg = currBs.operating_cash_beg;
        }
        if (currBs.operating_cash_ye_override !== prevBs.operating_cash_ye_override) {
          bsPatch.operating_cash_ye_override = currBs.operating_cash_ye_override;
        }
        if (currBs.cc_ap_ye !== prevBs.cc_ap_ye) {
          bsPatch.cc_ap_ye = currBs.cc_ap_ye;
        }
        if (currBs.pension_payable_ye !== prevBs.pension_payable_ye) {
          bsPatch.pension_payable_ye = currBs.pension_payable_ye;
        }
        if (Object.keys(bsPatch).length > 0) {
          nextCadence = {
            ...nextCadence,
            balance_sheet: {
              ...nextCadence.balance_sheet,
              ...bsPatch,
            },
          };
        }
      }

      return {
        ...prev,
        pnl_balance_sheet: nextPnl,
        cadence_forecaster: nextCadence,
      };
    });
  };

  const activeCadenceState: CadenceForecasterState = useMemo(() => {
    if (state.cadence_forecaster) return state.cadence_forecaster;
    return createInitialCadenceForecasterState(
      computed[0]?.scorp_out.stock_basis_ending ?? 0,
      [],
      state.setup
    );
  }, [state.cadence_forecaster, state.setup, computed]);

  const handleUpdateCadenceState = (
    updater: (prev: CadenceForecasterState) => CadenceForecasterState
  ) => {
    setState((prev) => {
      const base =
        prev.cadence_forecaster ??
        createInitialCadenceForecasterState(
          computed[0]?.scorp_out.stock_basis_ending ?? 0,
          [],
          prev.setup
        );
      return {
        ...prev,
        cadence_forecaster: updater(base),
      };
    });
  };

  const handleSyncGlCapitalContributionsByYear = (byYear: Record<number, number>) => {
    const entries = Object.entries(byYear)
      .map(([yrStr, amt]) => [Number(yrStr), Math.round(Math.max(0, amt))] as const)
      .filter(([yr]) => Number.isFinite(yr));
    if (entries.length === 0) return;

    const mapByYear = new Map<number, number>(entries);
    setState((prev) => {
      const nextYears = prev.years.map((yr) => {
        if (yr.is_locked_actuals) return yr;
        if (!mapByYear.has(yr.tax_year)) return yr;
        const addedAmt = mapByYear.get(yr.tax_year) ?? 0;
        return {
          ...yr,
          scorp_1120s: {
            ...yr.scorp_1120s,
            capital_contributions: addedAmt,
            capital_contributions_source: 'gl_import' as const,
          },
        };
      });

      const nextPnlBalanceSheet =
        prev.pnl_balance_sheet && mapByYear.has(prev.pnl_balance_sheet.projection_year)
          ? {
              ...prev.pnl_balance_sheet,
              balance_sheet: {
                ...prev.pnl_balance_sheet.balance_sheet,
                capital_contributions_ytd:
                  mapByYear.get(prev.pnl_balance_sheet.projection_year) ??
                  prev.pnl_balance_sheet.balance_sheet.capital_contributions_ytd,
              },
            }
          : prev.pnl_balance_sheet;

      return {
        ...prev,
        years: nextYears,
        pnl_balance_sheet: nextPnlBalanceSheet,
      };
    });
  };

  const activeProjectionYear =
    state.pnl_balance_sheet?.projection_year ??
    state.cadence_forecaster?.projection_year ??
    state.setup.current_tax_year;

  const activePlanningGoals = useMemo(
    () => resolvePlanningGoals(state.planning_goals, state.setup, activeProjectionYear),
    [state.planning_goals, state.setup, activeProjectionYear]
  );

  const handleUpdatePlanningGoals = (
    updater: (prev: PlanningGoalGuardrail[]) => PlanningGoalGuardrail[]
  ) => {
    setState((prev) => {
      const projYear =
        prev.pnl_balance_sheet?.projection_year ??
        prev.cadence_forecaster?.projection_year ??
        prev.setup.current_tax_year;
      return {
        ...prev,
        planning_goals: updater(resolvePlanningGoals(prev.planning_goals, prev.setup, projYear)),
      };
    });
  };

  const applyProjected2026Years = (
    prev: PlannerState,
    pnlSnapshot: PnlBalanceSheetState,
    pnlComp: ComputedPnlBalanceSheet
  ): TaxYearRecord[] => {
    const targetYear = pnlSnapshot.projection_year || 2026;
    const { primaryStateCode, secondaryStateCode, hasSecondaryState } = getSetupStates(prev.setup);
    const resolvedTarget = resolveStateApportionmentForYear(prev.setup, targetYear);
    const activeCodes =
      resolvedTarget.activeStates.length > 0
        ? resolvedTarget.activeStates
        : primaryStateCode
        ? hasSecondaryState && secondaryStateCode
          ? [primaryStateCode, secondaryStateCode]
          : [primaryStateCode]
        : [];
    const hasSecond = Boolean(
      prev.setup.multi_state_active || hasSecondaryState || activeCodes.length >= 2
    );

    const targetTotalRev = Math.round(Math.max(0, pnlComp.totalRevenue.projected));
    const caRev = hasSecond
      ? Math.min(targetTotalRev, Math.round(Math.max(0, pnlComp.lines.ca_revenue.projected)))
      : targetTotalRev;
    const azRev = hasSecond ? Math.max(0, targetTotalRev - caRev) : 0;
    const totalRev = caRev + azRev;
    const caApp = totalRev > 0 ? caRev / totalRev : 0;
    const azApp = totalRev > 0 ? azRev / totalRev : 0;

    const targetTotalW2 = Math.round(Math.max(0, pnlComp.totalCompensation.projected));
    const billW2 = Math.min(
      targetTotalW2,
      Math.round(Math.max(0, pnlComp.lines.bill_officer_w2.projected))
    );
    const debraW2 = Math.max(0, targetTotalW2 - billW2);
    const totalW2 = billW2 + debraW2;
    const dbpContrib = Math.round(Math.max(0, pnlComp.lines.dbp_contribution.projected));
    const emp401kProjected = Math.round(Math.max(0, pnlComp.lines.employer_401k.projected));
    const sehiProjected = Math.round(Math.max(0, pnlComp.lines.sehi_medicare.projected));
    const drawsTotal = Math.round(Math.max(0, pnlComp.projectedDrawsTotal));
    const capContrib = Math.round(Math.max(0, pnlComp.projectedCapitalContributionsTotal));
    const nondedMeals = Math.round(Math.max(0, pnlComp.mealsNondeductible50.projected));
    const schedKInterest = Math.round(Math.max(0, pnlComp.scheduleKInterest.projected));

    const pCode = activeCodes[0] || primaryStateCode || prev.years[0]?.state_filings[0]?.state_code || 'HOME';
    const sCode = activeCodes[1] || secondaryStateCode || prev.years[0]?.state_filings[1]?.state_code || 'OTHER';
    const nextBreakdown = hasSecond
      ? activeCodes.map((code, idx) => ({
          state_code: code,
          apportionment_percent:
            idx === 0
              ? Number((caApp * 100).toFixed(2))
              : idx === 1
              ? Number((azApp * 100).toFixed(2))
              : 0,
        }))
      : primaryStateCode
      ? [{ state_code: primaryStateCode, apportionment_percent: 100 }]
      : [];

    const rawOpExExclPayroll = Math.round(
      Math.max(0, pnlComp.totalOperatingExpensesExclPayroll.projected)
    );
    const payrollTaxesProjected = Math.round(
      Math.max(0, pnlComp.lines.payroll_taxes.projected)
    );
    // Absorb at most +/-$1 of cent-rounding sum drift into OpEx so rounded pre-PTE & post-PTE K-1 OBI tie to $0
    const targetPrePteObi = Math.round(pnlComp.prePteOrdinaryBusinessIncome.projected);
    const impliedObi =
      totalRev -
      totalW2 -
      sehiProjected -
      payrollTaxesProjected -
      dbpContrib -
      emp401kProjected -
      rawOpExExclPayroll;
    const obiCentDrift = impliedObi - targetPrePteObi;
    const opExExclPayroll =
      Math.abs(obiCentDrift) <= 2 && rawOpExExclPayroll + obiCentDrift >= 0
        ? rawOpExExclPayroll + obiCentDrift
        : rawOpExExclPayroll;

    return prev.years.map((yr) => {
      if (yr.tax_year !== targetYear) return yr;
      return {
        ...yr,
        form_1040: {
          ...yr.form_1040,
          w2_wages_total: totalW2,
          health_insurance_premiums: sehiProjected,
          sehi_medicare_override: sehiProjected,
        },
        scorp_1120s: {
          ...yr.scorp_1120s,
          ca_revenue: caRev,
          az_revenue: azRev,
          gross_receipts_revenue: totalRev,
          operating_expenses: opExExclPayroll,
          operating_expenses_override:
            prev.setup.assumptions.opex_scaling_mode === 'revenue_proportional'
              ? opExExclPayroll
              : null,
          payroll_taxes_input: payrollTaxesProjected,
          use_detailed_1120s_deductions: false,
          bill_w2_wages: billW2,
          debra_w2_wages: debraW2,
          officer_w2_wages: totalW2,
          scorp_distributions_total: drawsTotal,
          capital_contributions: capContrib,
          capital_contributions_source:
            capContrib > 0
              ? yr.scorp_1120s.capital_contributions_source ?? 'gl_import'
              : yr.scorp_1120s.capital_contributions_source,
          schedule_k_interest_income: schedKInterest,
          schedule_k_nondeductible_expenses: nondedMeals,
          state_sourcing_breakdown: nextBreakdown,
          auto_sync_k1: true,
        },
        dbp_and_retirement: {
          ...yr.dbp_and_retirement,
          dbp_actual_contribution: dbpContrib,
          dbp_max_deductible_contribution: Math.max(
            yr.dbp_and_retirement.dbp_max_deductible_contribution,
            dbpContrib
          ),
        },
        state_filings: yr.state_filings.map((sf) =>
          sf.state_code === pCode
            ? { ...sf, state_apportionment_factor: hasSecond ? caApp : 1 }
            : hasSecond && sf.state_code === sCode
            ? { ...sf, state_apportionment_factor: azApp }
            : hasSecond && activeCodes.includes(sf.state_code)
            ? { ...sf, state_apportionment_factor: 0 }
            : sf
        ),
      };
    });
  };

  const syncSetupSplitFromPnlPush = (
    prevSetup: SetupConfig,
    pnlSnapshot: PnlBalanceSheetState,
    pnlComp: ComputedPnlBalanceSheet
  ): SetupConfig => {
    const targetYear = pnlSnapshot.projection_year || 2026;
    const { primaryStateCode, secondaryStateCode, hasSecondaryState } = getSetupStates(prevSetup);
    const resolved = resolveStateApportionmentForYear(prevSetup, targetYear);
    const activeCodes =
      resolved.activeStates.length > 0
        ? resolved.activeStates
        : primaryStateCode
        ? hasSecondaryState && secondaryStateCode
          ? [primaryStateCode, secondaryStateCode]
          : [primaryStateCode]
        : [];
    const hasSecond = Boolean(
      prevSetup.multi_state_active || hasSecondaryState || activeCodes.length >= 2
    );
    const targetTotalRev = Math.round(Math.max(0, pnlComp.totalRevenue.projected));
    const caRev = hasSecond
      ? Math.min(targetTotalRev, Math.round(Math.max(0, pnlComp.lines.ca_revenue.projected)))
      : targetTotalRev;
    const azRev = hasSecond ? Math.max(0, targetTotalRev - caRev) : 0;
    const totalRev = caRev + azRev;
    if (totalRev <= 0 || !hasSecond || activeCodes.length < 2) return prevSetup;
    const pCode = activeCodes[0];
    const sCode = activeCodes[1];
    const nextPrimaryPct = Math.round((caRev / totalRev) * 1000) / 10;
    const nextSecondaryPct = Math.round((100 - nextPrimaryPct) * 10) / 10;
    const splitMap: Record<string, number> = {};
    for (const code of activeCodes) {
      if (code === pCode) splitMap[code] = nextPrimaryPct;
      else if (code === sCode) splitMap[code] = nextSecondaryPct;
      else splitMap[code] = 0;
    }
    return updateYearStateApportionmentSplit(prevSetup, targetYear, splitMap);
  };

  const computePushImpact = (
    prevState: PlannerState,
    nextSetup: SetupConfig,
    nextYears: TaxYearRecord[],
    targetYear: number
  ): PushToHorizonImpact => {
    const prevComputedYear = computed.find((c) => c.tax_year === targetYear);
    const nextComputed = calculateSixYearPlan(nextSetup, nextYears);
    const nextComputedYear = nextComputed.find((c) => c.tax_year === targetYear);
    const prevK1 = prevComputedYear?.scorp_out.ordinary_business_income_1120s ?? 0;
    const newK1 = nextComputedYear?.scorp_out.ordinary_business_income_1120s ?? 0;
    const prevAllInTax = prevComputedYear?.total_all_in_tax ?? 0;
    const newAllInTax = nextComputedYear?.total_all_in_tax ?? 0;
    void prevState;
    return {
      taxYear: targetYear,
      prevK1,
      newK1,
      k1Delta: newK1 - prevK1,
      prevAllInTax,
      newAllInTax,
      taxDelta: newAllInTax - prevAllInTax,
    };
  };

  const handleSaveGuardrailAck = (ack: GuardrailAcknowledgment) => {
    setState((prev) => ({
      ...prev,
      guardrail_acknowledgments: {
        ...(prev.guardrail_acknowledgments ?? {}),
        [ack.key]: ack,
      },
    }));
  };

  const handleReopenGuardrailAck = (ackKey: string) => {
    setState((prev) => {
      const nextAcks = { ...(prev.guardrail_acknowledgments ?? {}) };
      delete nextAcks[ackKey];
      return {
        ...prev,
        guardrail_acknowledgments: nextAcks,
      };
    });
  };

  const handleSaveFormsCheckAck = (ack: FormsCheckAcknowledgment) => {
    setState((prev) => ({
      ...prev,
      forms_checklist_acknowledgments: {
        ...(prev.forms_checklist_acknowledgments ?? {}),
        [ack.id]: ack,
      },
    }));
  };

  const handleReopenFormsCheckAck = (itemId: string) => {
    setState((prev) => {
      const nextAcks = { ...(prev.forms_checklist_acknowledgments ?? {}) };
      delete nextAcks[itemId];
      return {
        ...prev,
        forms_checklist_acknowledgments: nextAcks,
      };
    });
  };

  const handleResetAllFormsChecks = () => {
    setState((prev) => ({
      ...prev,
      forms_checklist_acknowledgments: {},
    }));
  };

  const handlePushCadenceTo2026Schedule = (
    pnlSnapshot: PnlBalanceSheetState,
    pnlComp: ComputedPnlBalanceSheet
  ): PushToHorizonImpact => {
    const targetYear = pnlSnapshot.projection_year || state.setup.current_tax_year || 2026;
    const nextSetup = syncSetupSplitFromPnlPush(state.setup, pnlSnapshot, pnlComp);
    const nextYears = applyProjected2026Years({ ...state, setup: nextSetup }, pnlSnapshot, pnlComp);
    const impact = computePushImpact(state, nextSetup, nextYears, targetYear);
    setState((prev) => {
      const baseCadence =
        prev.cadence_forecaster ??
        createInitialCadenceForecasterState(
          computed[0]?.scorp_out.stock_basis_ending ?? 0,
          [],
          prev.setup
        );
      const updatedSetup = syncSetupSplitFromPnlPush(prev.setup, pnlSnapshot, pnlComp);
      const pushedAt = new Date().toISOString();
      return reconcileDerivedPlannerState({
        ...prev,
        setup: updatedSetup,
        years: applyProjected2026Years({ ...prev, setup: updatedSetup }, pnlSnapshot, pnlComp),
        pnl_balance_sheet: {
          ...pnlSnapshot,
          last_pushed_at: pushedAt,
        },
        cadence_forecaster: markGlImportProposalsPushed(
          {
            ...baseCadence,
            balance_sheet: {
              ...baseCadence.balance_sheet,
              capital_contributions_ytd: pnlSnapshot.balance_sheet.capital_contributions_ytd,
              capital_contributions_remaining:
                pnlSnapshot.balance_sheet.capital_contributions_remaining,
            },
            last_pushed_at: pushedAt,
          },
          Object.keys(baseCadence.gl_import_review?.proposals ?? {}) as GlImportProposalKey[],
          pushedAt
        ),
      });
    });
    return impact;
  };

  const handlePushSelectedLinesToHorizon = (
    lineKeys: GlImportProposalKey[],
    pnlSnapshot: PnlBalanceSheetState,
    pnlComp: ComputedPnlBalanceSheet
  ): PushToHorizonImpact => {
    const targetYear = pnlSnapshot.projection_year || state.setup.current_tax_year || 2026;
    const currentProposals = state.cadence_forecaster?.gl_import_review?.proposals;
    const { nextSetup, nextYears } = applySelectedGlLinesToHorizonPlan(
      state.setup,
      state.years,
      lineKeys,
      pnlSnapshot,
      pnlComp,
      currentProposals
    );
    const impact = computePushImpact(state, nextSetup, nextYears, targetYear);
    setState((prev) => {
      const baseCadence =
        prev.cadence_forecaster ??
        createInitialCadenceForecasterState(
          computed[0]?.scorp_out.stock_basis_ending ?? 0,
          [],
          prev.setup
        );
      const res = applySelectedGlLinesToHorizonPlan(
        prev.setup,
        prev.years,
        lineKeys,
        pnlSnapshot,
        pnlComp,
        baseCadence.gl_import_review?.proposals
      );
      const pushedAt = new Date().toISOString();
      return reconcileDerivedPlannerState({
        ...prev,
        setup: res.nextSetup,
        years: res.nextYears,
        pnl_balance_sheet: {
          ...pnlSnapshot,
          last_pushed_at: pushedAt,
        },
        cadence_forecaster: markGlImportProposalsPushed(
          {
            ...baseCadence,
            last_pushed_at: pushedAt,
          },
          lineKeys,
          pushedAt
        ),
      });
    });
    return impact;
  };

  const cadenceHorizonSync = useMemo(() => {
    const cad = state.cadence_forecaster;
    if (!cad || cad.transactions.length === 0 || !state.setup.has_scorp) return null;
    const projYear = cad.projection_year || state.setup.current_tax_year || 2026;
    const y25 = computed.find((c) => c.tax_year === 2025) ?? computed[0];
    const yProj = computed.find((c) => c.tax_year === projYear);
    if (!yProj || yProj.is_locked_actuals) return null;
    const fc = computeCadenceForecast(cad, y25, yProj, state.setup);
    const { hasSecondaryState } = getSetupStates(state.setup);
    const hasSecond = Boolean(
      state.setup.multi_state_active ||
        hasSecondaryState ||
        fc.pnlComputed.lines.az_revenue.projected > 0
    );
    const rev = aggregateCadenceStateRevenue(fc, hasSecond);
    const horizonTotal = Math.round(yProj.scorp_in.gross_receipts_revenue);
    const horizonCa = Math.round(yProj.scorp_in.ca_revenue);
    const horizonAz = Math.round(yProj.scorp_in.az_revenue);
    const hasDrift =
      Math.abs(rev.horizonTotal - horizonTotal) >= 1 ||
      Math.abs(rev.horizonCa - horizonCa) >= 1 ||
      (hasSecond && Math.abs(rev.horizonAz - horizonAz) >= 1);
    if (!hasDrift) return null;
    return {
      drift: {
        taxYear: projYear,
        cadenceTotal: rev.horizonTotal,
        cadenceCa: rev.horizonCa,
        cadenceAz: rev.horizonAz,
        horizonTotal,
        horizonCa,
        horizonAz,
      },
      pnlSnapshot: fc.synthesizedPnlState,
      pnlComp: fc.pnlComputed,
    };
  }, [state.cadence_forecaster, state.setup, computed]);

  const triggerJsonDownload = (jsonText: string, filename: string) => {
    const blob = new Blob([jsonText], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportProfilesJsonText = (
    rawText: string,
    filename = 'profile-snapshot.json'
  ): { ok: boolean; message: string; staged?: boolean } => {
    try {
      const parsed = parseAndValidateProfileSnapshot(rawText);
      setPendingSnapshotImport({ parsed, filename });
      setImportNotice(null);
      return {
        ok: true,
        staged: true,
        message: `Validated snapshot "${parsed.profiles[0]?.name ?? filename}".`,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to import JSON file.';
      setImportNotice({ type: 'error', text: msg });
      return { ok: false, message: msg };
    }
  };

  const handleConfirmSnapshotImport = (mode: SnapshotImportMode, customName?: string) => {
    if (!pendingSnapshotImport) return;
    const { parsed, filename } = pendingSnapshotImport;
    const targetId = workspaceMode === 'my_profile' ? myActiveProfile.id : undefined;
    const effectiveMode: SnapshotImportMode =
      workspaceMode === 'my_profile' ? mode : 'new_profile';

    // Capture a full pre-import backup before modifying profileStore so the user can restore in one click
    const backupRecord: PreImportBackupRecord = {
      created_at: new Date().toISOString(),
      previous_profile_name: activeProfile.name,
      imported_filename: filename,
      import_mode: effectiveMode,
      workspace_mode: workspaceMode,
      selected_year: selectedYear,
      store: JSON.parse(JSON.stringify(profileStore)) as MultiProfileStore,
    };
    savePreImportBackup(backupRecord);
    setPreImportBackup(backupRecord);

    const result = applyImportedSnapshotToStore(
      parsed,
      profileStore,
      effectiveMode,
      targetId,
      customName
    );
    // Immediately persist to localStorage, bump importRevision to remount views cleanly, and switch workspace
    saveMultiProfileStore(result.nextStore);
    setProfileStore(result.nextStore);
    if (workspaceMode !== 'my_profile') {
      saveWorkspaceProfileMode('my_profile');
      setWorkspaceMode('my_profile');
    }
    const importedActive = getActiveProfile(result.nextStore);
    setSelectedYear(importedActive.state.setup.anchor_actuals_year);
    setImportRevision((prev) => prev + 1);
    setPendingSnapshotImport(null);

    const msg =
      result.mode === 'overwrite_active'
        ? `Overwrote "${result.importedNames[0]}" from ${filename} — Setup, Seven-Year Horizon, DBP & Cadence Forecast recalculated. Website Sample & Blank User untouched.`
        : result.importedCount === 1
        ? `Imported "${result.importedNames[0]}" as a new isolated profile — Setup, Seven-Year Horizon, DBP & Cadence Forecast recalculated. Existing My Profile, Website Sample & Blank User untouched.`
        : `Imported ${result.importedCount} isolated profiles (${result.importedNames.join(', ')}) and recalculated all schedules.`;
    setImportNotice({ type: 'ok', text: msg, canUndoImport: true });
  };

  const handleRestorePreImportBackup = () => {
    const backup = preImportBackup ?? loadPreImportBackup();
    if (!backup) return;
    const restoredStore = JSON.parse(JSON.stringify(backup.store)) as MultiProfileStore;
    saveMultiProfileStore(restoredStore);
    setProfileStore(restoredStore);
    saveWorkspaceProfileMode(backup.workspace_mode);
    setWorkspaceMode(backup.workspace_mode);
    setSelectedYear(backup.selected_year);
    setImportRevision((prev) => prev + 1);
    clearPreImportBackup();
    setPreImportBackup(null);
    setImportNotice({
      type: 'ok',
      text: `Restored pre-import workspace ("${backup.previous_profile_name}") — all profiles and schedules reverted to exact pre-import state.`,
    });
  };

  const handleLoadAuditFixture = () => {
    const jsonText = buildDeterministicAuditFixtureJson();
    handleImportProfilesJsonText(jsonText, AUDIT_FIXTURE_FILENAME);
  };

  const handleDownloadAuditFixture = () => {
    const jsonText = buildDeterministicAuditFixtureJson();
    triggerJsonDownload(jsonText, AUDIT_FIXTURE_FILENAME);
    setImportNotice({
      type: 'ok',
      text: `Downloaded deterministic QA audit fixture (${AUDIT_FIXTURE_FILENAME}).`,
    });
  };

  const handleRestoreWebsiteSample = () => {
    const { nextStore, sampleProfile, replaced } = upsertWebsiteSampleInStore(profileStore);
    saveMultiProfileStore(nextStore);
    setProfileStore(nextStore);
    if (workspaceMode !== 'my_profile') {
      saveWorkspaceProfileMode('my_profile');
      setWorkspaceMode('my_profile');
    }
    setSelectedYear(sampleProfile.state.setup.anchor_actuals_year);
    setImportRevision((prev) => prev + 1);
    setImportNotice({
      type: 'ok',
      text: replaced
        ? `Replaced Website Sample ("${sampleProfile.name}") with a fresh built-in synthetic showcase and switched to it. All other saved profiles remain untouched.`
        : `Restored Website Sample ("${sampleProfile.name}") into the workspace list and switched to it. All other saved profiles remain untouched.`,
    });
  };

  const handleImportJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      handleImportProfilesJsonText(text, file.name);
    } catch (err) {
      setImportNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to read JSON file.',
      });
    }
  };

  const handleResetBaseline = () => {
    const fresh = createInitialBaselineState();
    fresh.cadence_forecaster = createInitialCadenceForecasterState(0, [], fresh.setup);
    setState(fresh);
    setSelectedYear(fresh.setup.anchor_actuals_year);
    setImportNotice(null);
    setActiveTab('horizon');
  };

  // V5-05: Unchecked-by-default opt-in for including raw ledger transactions in local backup JSON exports
  const [includeRawLedgerTransactions, setIncludeRawLedgerTransactions] = useState(false);
  const [jsonExportMenuOpen, setJsonExportMenuOpen] = useState(false);
  const jsonExportMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!jsonExportMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (jsonExportMenuRef.current && !jsonExportMenuRef.current.contains(e.target as Node)) {
        setJsonExportMenuOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setJsonExportMenuOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [jsonExportMenuOpen]);

  const handleExportSingleProfile = (profile: TaxProfileRecord) => {
    const filename = buildDeidentifiedSnapshotFilename();
    triggerJsonDownload(
      serializeSingleProfileBackup(profile, undefined, {
        includeRawLedgerTransactions,
      }),
      filename
    );
    setImportNotice({
      type: 'ok',
      text: `Exported de-identified snapshot ${filename} (${DEIDENTIFIED_EXPORT_BADGE}; ${
        includeRawLedgerTransactions
          ? 'raw ledger transactions included for local backup'
          : 'raw ledger transactions stripped'
      }).`,
    });
  };

  const handleExportAllProfiles = () => {
    const stamp = new Date().toISOString().slice(0, 10);
    const filename = `deidentified-tax-plan-all-profiles-${stamp}.json`;
    triggerJsonDownload(
      serializeAllProfilesBackup(profileStore, {
        includeRawLedgerTransactions,
      }),
      filename
    );
    setImportNotice({
      type: 'ok',
      text: `Exported de-identified bundle ${filename} (${DEIDENTIFIED_EXPORT_BADGE}; ${
        includeRawLedgerTransactions
          ? 'raw ledger transactions included for local backup'
          : 'raw ledger transactions stripped'
      }).`,
    });
  };

  // Optional Local-Only Identity Overlay (strictly in-memory React state — NEVER persisted to localStorage or Export JSON)
  const [localIdentityOverlay, setLocalIdentityOverlay] = useState<LocalIdentityOverlay | null>(
    null
  );
  const [overlayMenuOpen, setOverlayMenuOpen] = useState(false);
  const overlayMenuRef = useRef<HTMLDivElement | null>(null);
  const overlayInputRef = useRef<HTMLInputElement | null>(null);

  const overlayIdentity = useMemo(
    () =>
      resolveOverlayDisplayIdentity(
        state.setup,
        activeProfile.entity_name || activeProfile.name,
        state.setup.business_ein || activeProfile.entity_ein || '',
        localIdentityOverlay
      ),
    [state.setup, activeProfile.entity_name, activeProfile.name, activeProfile.entity_ein, localIdentityOverlay]
  );

  useEffect(() => {
    if (!overlayMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (overlayMenuRef.current && !overlayMenuRef.current.contains(e.target as Node)) {
        setOverlayMenuOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOverlayMenuOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [overlayMenuOpen]);

  const handleDownloadIdentityOverlayTemplate = () => {
    setOverlayMenuOpen(false);
    triggerJsonDownload(buildIdentityOverlayTemplateJson(), IDENTITY_OVERLAY_TEMPLATE_FILENAME);
    setImportNotice({
      type: 'ok',
      text: `Downloaded ${IDENTITY_OVERLAY_TEMPLATE_FILENAME}. Populate fields locally and load in browser memory only (never saved to Export JSON).`,
    });
  };

  const handleLoadIdentityOverlayFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    setOverlayMenuOpen(false);
    if (!file) return;
    try {
      const rawText = await file.text();
      const { overlay, populatedFieldCount } = parseIdentityOverlayJson(rawText);
      if (populatedFieldCount === 0) {
        setLocalIdentityOverlay(null);
        setImportNotice({
          type: 'ok',
          text: `Loaded ${file.name} with no populated fields — keeping neutral display labels.`,
        });
        return;
      }
      setLocalIdentityOverlay(overlay);
      setImportNotice({
        type: 'ok',
        text: `Loaded local identity overlay from ${file.name} (${populatedFieldCount} ${
          populatedFieldCount === 1 ? 'field' : 'fields'
        }) in browser memory only — never written to Export JSON.`,
      });
    } catch (err) {
      setImportNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to parse local identity overlay JSON.',
      });
    }
  };

  const handleClearIdentityOverlay = () => {
    setOverlayMenuOpen(false);
    setLocalIdentityOverlay(null);
    setImportNotice({
      type: 'ok',
      text: 'Cleared local identity overlay — reverted display and PDF headers to baseline/neutral labels.',
    });
  };

  const [exportingShadowReturn, setExportingShadowReturn] = useState(false);
  const [isPrintingScreen, setIsPrintingScreen] = useState(false);
  const [isExportingAllScreens, setIsExportingAllScreens] = useState(false);
  const [printExportTimestamp, setPrintExportTimestamp] = useState<string | null>(null);
  const [pdfMenuOpen, setPdfMenuOpen] = useState(false);
  const printCleanupRef = useRef<(() => void) | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);
  const pdfMenuRef = useRef<HTMLDivElement | null>(null);
  const allScreensStageRefs = useRef<Partial<Record<WorkspaceTab, HTMLDivElement | null>>>({});

  useEffect(() => {
    if (!pdfMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (pdfMenuRef.current && !pdfMenuRef.current.contains(e.target as Node)) {
        setPdfMenuOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPdfMenuOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [pdfMenuOpen]);

  useEffect(() => {
    return () => {
      if (printCleanupRef.current) {
        printCleanupRef.current();
        printCleanupRef.current = null;
      }
      document.body.classList.remove('print-screen-mode');
    };
  }, []);

  const waitForNextPaint = (): Promise<void> =>
    new Promise((resolve) => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => resolve());
      });
    });

  const handleExportScreenPdf = async (mode: 'auto' | 'download' | 'print' = 'auto') => {
    if (isPrintingScreen || isExportingAllScreens) return;
    setPdfMenuOpen(false);

    const stamp = new Date().toLocaleString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });

    const pdfMeta = {
      profileName: overlayIdentity.isOverlayActive
        ? overlayIdentity.profileHeaderTitle
        : activeProfile.name,
      ein:
        (overlayIdentity.isOverlayActive && overlayIdentity.entityEin) ||
        state.setup.business_ein?.trim() ||
        undefined,
      website: state.setup.business_website?.trim() || undefined,
      addressLine: overlayIdentity.addressLine || undefined,
      cpaFirmName: overlayIdentity.cpaFirmName || undefined,
      screenTitle: TAB_LABELS[activeTab],
      activeTabId: activeTab,
      selectedYear,
      windowLabel: `${state.setup.forecast_years[0]}–${state.setup.forecast_years[state.setup.forecast_years.length - 1]}`,
      sandboxLabel:
        workspaceMode === 'test_persona'
          ? 'Test Persona Sandbox'
          : workspaceMode === 'blank_user'
          ? 'Blank User Sandbox'
          : null,
      exportedAtLabel: stamp,
    };

    let restored = false;
    let printListenersCleanup: (() => void) | null = null;
    const restoreUiState = () => {
      if (restored) return;
      restored = true;
      if (printListenersCleanup) {
        printListenersCleanup();
        printListenersCleanup = null;
      }
      document.body.classList.remove('print-screen-mode');
      setIsPrintingScreen(false);
      printCleanupRef.current = null;
    };

    setPrintExportTimestamp(stamp);
    setIsPrintingScreen(true);
    document.body.classList.add('print-screen-mode');
    printCleanupRef.current = restoreUiState;

    const runVectorDownload = (reason: 'direct' | 'iframe_blocked' | 'print_unavailable') => {
      const container = mainRef.current;
      if (!container) {
        throw new Error('Active screen container was not ready for PDF export.');
      }
      const result = exportActiveScreenToVectorPdf(container, pdfMeta);
      if (reason === 'direct') {
        setImportNotice({
          type: 'ok',
          text: `Downloaded landscape PDF "${result.filename}" (${result.pageCount} ${
            result.pageCount === 1 ? 'page' : 'pages'
          }).`,
        });
      } else if (reason === 'iframe_blocked') {
        setImportNotice({
          type: 'ok',
          text: `Native print dialog is blocked in this embedded preview — downloaded landscape PDF "${result.filename}" (${result.pageCount} ${
            result.pageCount === 1 ? 'page' : 'pages'
          }) directly.`,
        });
      } else {
        setImportNotice({
          type: 'ok',
          text: `Browser print dialog was blocked or unavailable — downloaded landscape PDF "${result.filename}" (${result.pageCount} ${
            result.pageCount === 1 ? 'page' : 'pages'
          }) directly.`,
        });
      }
    };

    let deferRestoreToAfterPrint = false;

    try {
      // Wait two animation frames so React renders all expanded collapsible sections before capture/print
      await waitForNextPaint();

      if (mode === 'download') {
        runVectorDownload('direct');
        return;
      }

      const inEmbeddedIframe = (() => {
        try {
          return window.self !== window.top;
        } catch {
          return true;
        }
      })();

      const canCallNativePrint = typeof window.print === 'function';
      if (!canCallNativePrint) {
        runVectorDownload('print_unavailable');
        return;
      }

      let beforePrintFired = false;
      let afterPrintFired = false;
      const onBeforePrint = () => {
        beforePrintFired = true;
      };
      const onAfterPrint = () => {
        afterPrintFired = true;
        restoreUiState();
      };

      const printMql =
        typeof window.matchMedia === 'function' ? window.matchMedia('print') : null;
      const onMqlChange = (e: MediaQueryListEvent) => {
        if (e.matches) {
          beforePrintFired = true;
        } else if (beforePrintFired) {
          afterPrintFired = true;
          restoreUiState();
        }
      };

      window.addEventListener('beforeprint', onBeforePrint, { once: true });
      window.addEventListener('afterprint', onAfterPrint, { once: true });
      printMql?.addEventListener?.('change', onMqlChange);
      printListenersCleanup = () => {
        window.removeEventListener('beforeprint', onBeforePrint);
        window.removeEventListener('afterprint', onAfterPrint);
        printMql?.removeEventListener?.('change', onMqlChange);
      };

      let printThrew = false;
      const t0 = performance.now();
      try {
        window.print();
      } catch {
        printThrew = true;
      }
      const elapsedMs = performance.now() - t0;

      // Give asynchronous print previews a brief tick to signal beforeprint / print media
      if (!printThrew && !beforePrintFired && !afterPrintFired && elapsedMs < 200) {
        await new Promise((resolve) => window.setTimeout(resolve, 120));
      }

      const isActivelyPrinting = Boolean(printMql?.matches);
      const nativePrintTriggered =
        !printThrew &&
        (beforePrintFired || afterPrintFired || isActivelyPrinting || elapsedMs >= 250);

      if (!nativePrintTriggered) {
        // Sandboxed preview iframe or popup/print blocker silently ignored window.print():
        // fall back immediately to direct vector landscape PDF download while expanded DOM is live.
        runVectorDownload(inEmbeddedIframe ? 'iframe_blocked' : 'print_unavailable');
        return;
      }

      // Native print dialog opened successfully. If it is still open asynchronously, wait for afterprint.
      if (!afterPrintFired && isActivelyPrinting) {
        deferRestoreToAfterPrint = true;
      }
    } catch (err) {
      setImportNotice({
        type: 'error',
        text:
          err instanceof Error
            ? `Screen PDF export failed: ${err.message}`
            : 'Screen PDF export failed. Please try again.',
      });
    } finally {
      if (!deferRestoreToAfterPrint) {
        restoreUiState();
      }
    }
  };

  const handleExportJson = () => {
    handleExportSingleProfile(activeProfile);
  };

  const handleExportShadowReturn = async () => {
    if (exportingShadowReturn) return;
    setExportingShadowReturn(true);
    try {
      const targetYear =
        selectedYear === 2025 ? state.setup.current_tax_year : selectedYear;
      const filename = await exportShadowTaxReturnXlsx({
        setup: state.setup,
        years: state.years,
        computed,
        selectedYear: targetYear,
        pnlState: activePnlState,
      });
      setImportNotice({
        type: 'ok',
        text: `Downloaded ${filename} (8 formula-driven tabs).`,
      });
    } catch (err) {
      setImportNotice({
        type: 'error',
        text:
          err instanceof Error
            ? `Excel export failed: ${err.message}`
            : 'Excel export failed.',
      });
    } finally {
      setExportingShadowReturn(false);
    }
  };

  const handleSwitchWorkspaceMode = (mode: WorkspaceProfileMode) => {
    setWorkspaceMode(mode);
    setImportNotice(null);
  };

  const handleResetSandboxMode = (mode: 'test_persona' | 'blank_user') => {
    if (mode === 'test_persona') {
      setTestPersonaRecord(buildFreshTestPersonaRecord());
    } else {
      setBlankUserRecord(buildFreshBlankUserRecord());
    }
  };

  const handleSwitchProfile = (profileId: string) => {
    setWorkspaceMode('my_profile');
    setProfileStore((prev) => switchActiveProfileInStore(prev, profileId));
    setImportNotice(null);
  };

  const handleCreateProfile = (options: NewProfileOptions) => {
    setWorkspaceMode('my_profile');
    setProfileStore((prev) => addProfileToStore(prev, options));
    setImportNotice({ type: 'ok', text: `Created profile "${options.name}".` });
    setActiveTab('setup');
  };

  const handleDuplicateProfile = (profileId: string) => {
    setWorkspaceMode('my_profile');
    setProfileStore((prev) => duplicateProfileInStore(prev, profileId, undefined, true));
  };

  const handleRenameProfile = (
    profileId: string,
    updates: { name: string; entity_name?: string; entity_ein?: string; notes?: string }
  ) => {
    setProfileStore((prev) => renameProfileInStore(prev, profileId, updates));
  };

  const handleDeleteProfile = (profileId: string) => {
    setProfileStore((prev) => deleteProfileFromStore(prev, profileId));
  };

  const navSections: {
    title: string;
    items: {
      id: WorkspaceTab;
      label: string;
      icon: React.FC<{ className?: string }>;
      visible: boolean;
      count?: number;
      pendingCount?: number;
    }[];
  }[] = useMemo(
    () => [
      {
        title: 'Workspace',
        items: [
          { id: 'setup', label: 'Setup & Profile', icon: SlidersHorizontal, visible: true },
        ],
      },
      {
        title: 'Planning & Strategy',
        items: [
          { id: 'horizon', label: 'Seven-Year Horizon', icon: CalendarRange, visible: true },
          {
            id: 'dbp',
            label: 'DBP & Retirement',
            icon: Landmark,
            visible:
              state.setup.has_dbp || state.setup.has_401k_or_ira || state.setup.has_annuity,
          },
          {
            id: 'cadence_forecaster',
            label: 'Transaction Cadence Forecast',
            icon: CalendarClock,
            visible: state.setup.has_scorp,
          },
        ],
      },
      {
        title: 'Tax Forms & Verification',
        items: [
          { id: 'form1040', label: 'Form 1040', icon: FileSpreadsheet, visible: true },
          {
            id: 'scorp',
            label: 'S-Corp (1120-S)',
            icon: Building2,
            visible: state.setup.has_scorp,
          },
          {
            id: 'multistate',
            label: 'Multi-State & PTE',
            icon: MapPin,
            visible:
              state.setup.multi_state_active ||
              state.setup.residency_change_active ||
              state.setup.has_pte,
          },
          {
            id: 'forms',
            label: 'IRS Forms Map',
            icon: Compass,
            visible: true,
            count: formsMap.length,
            pendingCount: formsChecklistPendingCount,
          },
          { id: 'scenarios', label: 'Scenarios & AI', icon: GitCompareArrows, visible: true },
        ],
      },
    ],
    [state.setup, formsMap.length, formsChecklistPendingCount]
  );

  const navItems = useMemo(
    () => navSections.flatMap((section) => section.items),
    [navSections]
  );

  const exportableAllScreenTabs = useMemo(() => {
    const visibleIds = new Set(navItems.filter((item) => item.visible).map((item) => item.id));
    return ALL_SCREENS_EXPORT_ORDER.filter((tabId) => visibleIds.has(tabId));
  }, [navItems]);

  const handleExportAllScreensPdf = async () => {
    if (isPrintingScreen || isExportingAllScreens) return;
    setPdfMenuOpen(false);

    const stamp = new Date().toLocaleString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });

    setPrintExportTimestamp(stamp);
    setIsExportingAllScreens(true);

    try {
      // Allow React to mount all active screens in expanded print mode before DOM extraction
      await waitForNextPaint();
      await new Promise((resolve) => window.setTimeout(resolve, 60));

      const sections: MultiScreenPdfSection[] = [];
      for (const tabId of exportableAllScreenTabs) {
        const containerEl = allScreensStageRefs.current[tabId];
        if (containerEl) {
          sections.push({
            tabId,
            title: TAB_LABELS[tabId],
            containerEl,
          });
        }
      }

      if (sections.length === 0) {
        throw new Error('Could not stage workspace screens for combined PDF export.');
      }

      const result = exportAllScreensToVectorPdf(sections, {
        profileName: overlayIdentity.isOverlayActive
          ? overlayIdentity.profileHeaderTitle
          : activeProfile.name,
        ein:
          (overlayIdentity.isOverlayActive && overlayIdentity.entityEin) ||
          state.setup.business_ein?.trim() ||
          undefined,
        website: state.setup.business_website?.trim() || undefined,
        addressLine: overlayIdentity.addressLine || undefined,
        cpaFirmName: overlayIdentity.cpaFirmName || undefined,
        selectedYear,
        windowLabel: `${state.setup.forecast_years[0]}–${state.setup.forecast_years[state.setup.forecast_years.length - 1]}`,
        sandboxLabel:
          workspaceMode === 'test_persona'
            ? 'Test Persona Sandbox'
            : workspaceMode === 'blank_user'
            ? 'Blank User Sandbox'
            : null,
        exportedAtLabel: stamp,
      });

      setImportNotice({
        type: 'ok',
        text: `Downloaded combined PDF "${result.filename}" (${result.sectionCount} screens · ${result.pageCount} pages).`,
      });
    } catch (err) {
      setImportNotice({
        type: 'error',
        text: `Export All Screens PDF failed: ${
          err instanceof Error ? err.message : 'Unable to generate combined PDF.'
        }`,
      });
    } finally {
      allScreensStageRefs.current = {};
      setIsExportingAllScreens(false);
    }
  };

  // Redirect away from a tab if the active profile or module checklist hides it
  useEffect(() => {
    const activeItem = navItems.find((i) => i.id === activeTab);
    if (!activeItem || !activeItem.visible) {
      setActiveTab('horizon');
    }
  }, [activeTab, navItems]);

  const handleSelectNav = (tab: WorkspaceTab) => {
    setActiveTab(tab);
    setMobileMenuOpen(false);
  };

  const sidebarContent = (
    <div className="flex flex-col h-full bg-white border-r border-slate-200">
      <div className="h-14 px-5 flex items-center justify-between border-b border-slate-200 shrink-0">
        <button
          type="button"
          onClick={() => handleSelectNav('horizon')}
          className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap"
        >
          Rolling Tax Planner
        </button>
        <button
          type="button"
          onClick={() => setMobileMenuOpen(false)}
          aria-label="Close navigation"
          className="lg:hidden p-1 text-slate-500 hover:text-slate-800"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="px-4 py-3 border-b border-slate-100 text-xs text-slate-500 font-mono tabular-nums">
        Window {state.setup.forecast_years[0]}–{state.setup.forecast_years[state.setup.forecast_years.length - 1]}
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-4" aria-label="Primary modules">
        {navSections.map((section) => {
          const visibleItems = section.items.filter((item) => item.visible);
          if (visibleItems.length === 0) return null;
          return (
            <div key={section.title} className="space-y-0.5">
              <div className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                {section.title}
              </div>
              {visibleItems.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleSelectNav(item.id)}
                    className={`w-full flex items-center justify-between px-3 py-2 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-teal-50 text-teal-900'
                        : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 truncate">
                      <Icon
                        className={`w-4 h-4 shrink-0 ${active ? 'text-teal-800' : 'text-slate-400'}`}
                      />
                      <span className="truncate">{item.label}</span>
                    </span>
                    <span className="flex items-center gap-1.5 shrink-0">
                      {item.pendingCount !== undefined && item.pendingCount > 0 && (
                        <span
                          title={`${item.pendingCount} pending verification ${
                            item.pendingCount === 1 ? 'check' : 'checks'
                          } in Check These Things`}
                          className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300 font-mono text-[10px] font-semibold leading-none"
                        >
                          {item.pendingCount}
                        </span>
                      )}
                      {item.count !== undefined && (
                        <span className="font-mono text-[11px] text-slate-400">{item.count}</span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          );
        })}
      </nav>

      <div className="p-3 border-t border-slate-200 space-y-1.5">
        <button
          type="button"
          onClick={() => {
            setMobileMenuOpen(false);
            setProfilesModalMode('list');
          }}
          className="w-full flex items-center justify-between gap-2 px-3 py-2 text-xs font-semibold text-teal-900 bg-teal-50/70 hover:bg-teal-100/70 border border-teal-200/80 rounded-md transition-colors whitespace-nowrap"
        >
          <span className="flex items-center gap-2">
            <FolderKanban className="w-3.5 h-3.5 text-teal-800" />
            Profiles Manager
          </span>
          <span className="font-mono text-[11px] text-teal-800">
            {profileStore.profiles.length}
          </span>
        </button>
        <button
          type="button"
          onClick={handleExportShadowReturn}
          disabled={exportingShadowReturn}
          className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium text-emerald-900 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-md transition-colors whitespace-nowrap disabled:opacity-60"
        >
          <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
          <span className="truncate">
            {exportingShadowReturn ? 'Generating Excel…' : 'Shadow Tax Return (.xlsx)'}
          </span>
        </button>
        <button
          type="button"
          onClick={handleExportJson}
          title={DEIDENTIFIED_EXPORT_BADGE}
          className="w-full flex items-center justify-between gap-2 px-3 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap"
        >
          <span className="flex items-center gap-2">
            <Download className="w-3.5 h-3.5 text-slate-400" />
            Export Profile JSON
          </span>
          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[9px] font-semibold text-emerald-800">
            <ShieldCheck className="w-2.5 h-2.5" />
            De-ID
          </span>
        </button>
        <label
          title="Unchecked by default: raw cadence_forecaster.transactions are stripped from de-identified JSON exports while preserving P&L rollups, 7-year horizon figures, state apportionment, and CPA lever notes."
          className="flex items-start gap-2 px-3 py-1.5 text-[11px] leading-snug text-slate-500 hover:text-slate-700 cursor-pointer select-none"
        >
          <input
            type="checkbox"
            checked={includeRawLedgerTransactions}
            onChange={(e) => setIncludeRawLedgerTransactions(e.target.checked)}
            className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-teal-700 focus:ring-teal-700 shrink-0"
          />
          <span>Include raw ledger transactions (local backup only)</span>
        </label>
        <button
          type="button"
          onClick={() => importInputRef.current?.click()}
          className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap"
        >
          <Upload className="w-3.5 h-3.5 text-slate-400" />
          Import Profile / Backup
        </button>
        <button
          type="button"
          onClick={handleResetBaseline}
          className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap"
        >
          <RotateCcw className="w-3.5 h-3.5 text-slate-400" />
          Reset Sample Baseline
        </button>
        {importNotice && (
          <div
            className={`px-3 pt-1 text-[11px] leading-snug ${
              importNotice.type === 'error' ? 'text-red-700' : 'text-emerald-700'
            }`}
          >
            {importNotice.text}
          </div>
        )}
      </div>
    </div>
  );

  return (
    <PrintExportContext.Provider
      value={{ isPrintingScreen, exportTimestamp: printExportTimestamp }}
    >
    <div className="min-h-screen flex bg-slate-50 text-slate-900">
      <input
        ref={importInputRef}
        type="file"
        accept="application/json,.json"
        onChange={handleImportJson}
        className="hidden"
      />
      <input
        ref={overlayInputRef}
        type="file"
        accept="application/json,.json"
        onChange={handleLoadIdentityOverlayFile}
        className="hidden"
      />
      {/* Desktop Fixed Sidebar */}
      <aside className="no-print hidden lg:block w-64 shrink-0 fixed inset-y-0 left-0 z-30">
        {sidebarContent}
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="no-print fixed inset-0 z-40 lg:hidden flex">
          <div className="w-64 max-w-[80vw] h-full shadow-xl">{sidebarContent}</div>
          <div
            className="flex-1 bg-slate-900/40"
            onClick={() => setMobileMenuOpen(false)}
          />
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex-1 lg:pl-64 print:pl-0 flex flex-col min-w-0">
        {/* Unified Sticky Top Shell: Testing Mode Safety Banner + Main Header */}
        <div className="no-print sticky top-0 z-[35]">
          {workspaceMode !== 'my_profile' && (
            <div
              role="status"
              aria-live="polite"
              className="bg-amber-50 border-b border-amber-300 px-4 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-950"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-amber-200/80 text-[10px] font-bold uppercase tracking-wider text-amber-950">
                  {workspaceMode === 'test_persona' ? 'Test Persona' : 'Blank User'}
                </span>
                <span className="font-semibold text-amber-950">
                  Testing Mode Active — Your saved profile is untouched
                </span>
                <span className="hidden sm:inline text-amber-800/90">
                  ({workspaceMode === 'test_persona'
                    ? [
                        [state.setup.primary_name, state.setup.spouse_name]
                          .map((s) => s?.trim())
                          .filter(Boolean)
                          .join(' & '),
                        state.setup.home_state,
                        state.setup.business_name?.trim(),
                      ]
                        .filter(Boolean)
                        .join(' · ') || 'Synthetic test persona'
                    : 'Empty $0 day-one onboarding baseline'})
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => handleResetSandboxMode(workspaceMode)}
                  className="px-2.5 py-1 text-[11px] font-medium text-amber-900 bg-white border border-amber-300 rounded hover:bg-amber-100/70 transition-colors whitespace-nowrap"
                >
                  Reset Sandbox
                </button>
                <button
                  type="button"
                  onClick={() => handleSwitchWorkspaceMode('my_profile')}
                  className="px-3 py-1 text-[11px] font-semibold text-white bg-teal-800 rounded hover:bg-teal-900 transition-colors whitespace-nowrap"
                >
                  Return to My Profile
                </button>
              </div>
            </div>
          )}

          {/* Top Bar: Profile Switcher + Breadcrumb on Left, Primary CTA on Right */}
          <header className="h-14 bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                aria-label="Open navigation"
                className="lg:hidden p-1.5 text-slate-600 hover:text-slate-900 rounded-md"
              >
                <Menu className="w-5 h-5" />
              </button>

              <ProfileSwitcher
                profiles={profileStore.profiles}
                activeProfile={activeProfile}
                displayNameOverride={
                  overlayIdentity.isOverlayActive ? overlayIdentity.profileHeaderTitle : undefined
                }
                hasIdentityOverlay={overlayIdentity.isOverlayActive}
                onSwitchProfile={handleSwitchProfile}
                onOpenNewProfile={() => setProfilesModalMode('create')}
                onOpenManageProfiles={() => setProfilesModalMode('list')}
              />

              <div className="hidden md:flex items-center gap-2 text-xs text-slate-500 truncate pl-2 border-l border-slate-200">
                <span className="font-mono text-slate-700 whitespace-nowrap">
                  {state.setup.forecast_years[0]}–{state.setup.forecast_years[state.setup.forecast_years.length - 1]}
                </span>
                <span aria-hidden="true">/</span>
                <span className="font-semibold text-slate-900 truncate">
                  {TAB_LABELS[activeTab]}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <div ref={pdfMenuRef} className="relative inline-flex items-stretch">
                <button
                  type="button"
                  onClick={() => void handleExportScreenPdf('auto')}
                  disabled={isPrintingScreen || isExportingAllScreens}
                  title="Export the currently active screen as a searchable landscape PDF with all sections expanded (falls back to direct .pdf download if browser/iframe blocks print)"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-l-md hover:bg-slate-50 hover:border-slate-300 disabled:opacity-60 transition-colors whitespace-nowrap"
                >
                  <Printer className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                  <span className="hidden sm:inline">
                    {isPrintingScreen ? 'Exporting PDF…' : 'Export Screen PDF'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setPdfMenuOpen((v) => !v)}
                  disabled={isPrintingScreen || isExportingAllScreens}
                  aria-label="Export Screen PDF options"
                  aria-expanded={pdfMenuOpen}
                  aria-haspopup="menu"
                  title="Choose single-screen PDF, All Screens combined PDF, or native browser print"
                  className="inline-flex items-center justify-center px-1.5 py-1.5 text-slate-600 bg-white border border-l-0 border-slate-200 rounded-r-md hover:bg-slate-50 hover:text-slate-900 hover:border-slate-300 disabled:opacity-60 transition-colors"
                >
                  <ChevronDown className="w-3.5 h-3.5" />
                </button>

                {pdfMenuOpen && (
                  <div
                    role="menu"
                    className="absolute right-0 top-full mt-1.5 w-64 rounded-lg border border-slate-200 bg-white shadow-lg py-1 z-40"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => void handleExportAllScreensPdf()}
                      className="w-full px-3 py-2 text-left text-xs text-slate-800 hover:bg-teal-50/70 flex items-start gap-2.5 transition-colors"
                    >
                      <Layers className="w-3.5 h-3.5 text-teal-800 mt-0.5 shrink-0" />
                      <div>
                        <div className="font-semibold text-teal-900">
                          Export All Screens PDF (.pdf)
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5 leading-snug">
                          Combined multi-section PDF ({exportableAllScreenTabs.length} active
                          screens + Table of Contents)
                        </div>
                      </div>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => void handleExportScreenPdf('download')}
                      className="w-full px-3 py-2 text-left text-xs text-slate-800 hover:bg-slate-50 flex items-start gap-2.5 border-t border-slate-100 transition-colors"
                    >
                      <FileDown className="w-3.5 h-3.5 text-slate-600 mt-0.5 shrink-0" />
                      <div>
                        <div className="font-semibold text-slate-900">
                          Download Active Screen PDF (.pdf)
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5 leading-snug">
                          Direct vector PDF of the current tab only
                        </div>
                      </div>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => void handleExportScreenPdf('print')}
                      className="w-full px-3 py-2 text-left text-xs text-slate-800 hover:bg-slate-50 flex items-start gap-2.5 border-t border-slate-100 transition-colors"
                    >
                      <Printer className="w-3.5 h-3.5 text-slate-500 mt-0.5 shrink-0" />
                      <div>
                        <div className="font-semibold text-slate-900">
                          Print / Save Active Screen (Native)
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5 leading-snug">
                          Uses browser print dialog (auto-downloads .pdf if blocked)
                        </div>
                      </div>
                    </button>
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => void handleExportAllScreensPdf()}
                disabled={isPrintingScreen || isExportingAllScreens}
                title={`Export all ${exportableAllScreenTabs.length} active workspace screens into one combined multi-section landscape PDF with Table of Contents`}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-teal-900 bg-teal-50/80 border border-teal-200 rounded-md hover:bg-teal-100 hover:border-teal-300 disabled:opacity-60 transition-colors whitespace-nowrap"
              >
                <Layers className="w-3.5 h-3.5 text-teal-800 shrink-0" />
                <span className="hidden lg:inline">
                  {isExportingAllScreens ? 'Building All PDF…' : 'Export All Screens PDF'}
                </span>
                <span className="hidden sm:inline lg:hidden">
                  {isExportingAllScreens ? 'Building…' : 'All PDF'}
                </span>
              </button>
              <div ref={jsonExportMenuRef} className="relative inline-flex items-stretch">
                <button
                  type="button"
                  onClick={handleExportJson}
                  title={
                    includeRawLedgerTransactions
                      ? `${DEIDENTIFIED_EXPORT_BADGE} · Local backup mode: raw ledger transactions will be included`
                      : `${DEIDENTIFIED_EXPORT_BADGE} · Raw ledger transactions stripped by default`
                  }
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-l-md hover:bg-slate-50 hover:border-slate-300 transition-colors whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                  <span className="hidden sm:inline">Export JSON</span>
                  <span
                    title={DEIDENTIFIED_EXPORT_BADGE}
                    className={`hidden xl:inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border text-[10px] font-medium ${
                      includeRawLedgerTransactions
                        ? 'bg-amber-50 border-amber-200 text-amber-800'
                        : 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    }`}
                  >
                    <ShieldCheck
                      className={`w-3 h-3 shrink-0 ${
                        includeRawLedgerTransactions ? 'text-amber-700' : 'text-emerald-700'
                      }`}
                    />
                    {includeRawLedgerTransactions ? 'De-ID + Raw' : 'De-Identified'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setJsonExportMenuOpen((v) => !v)}
                  aria-label="Export JSON options"
                  aria-expanded={jsonExportMenuOpen}
                  aria-haspopup="menu"
                  title="Configure de-identified JSON export options"
                  className="inline-flex items-center justify-center px-1.5 py-1.5 text-slate-600 bg-white border border-l-0 border-slate-200 rounded-r-md hover:bg-slate-50 hover:text-slate-900 hover:border-slate-300 transition-colors"
                >
                  <ChevronDown className="w-3.5 h-3.5" />
                </button>

                {jsonExportMenuOpen && (
                  <div
                    role="menu"
                    className="absolute right-0 top-full mt-1.5 w-80 rounded-lg border border-slate-200 bg-white shadow-lg p-3 z-40 space-y-2.5"
                  >
                    <div className="flex items-start gap-2 text-[11px] text-emerald-900 bg-emerald-50/70 border border-emerald-200/80 rounded-md px-2.5 py-2">
                      <ShieldCheck className="w-3.5 h-3.5 text-emerald-700 shrink-0 mt-0.5" />
                      <span>{DEIDENTIFIED_EXPORT_BADGE}</span>
                    </div>
                    <label className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={includeRawLedgerTransactions}
                        onChange={(e) => setIncludeRawLedgerTransactions(e.target.checked)}
                        className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-teal-700 focus:ring-teal-700 shrink-0"
                      />
                      <div>
                        <div className="font-medium text-slate-800 leading-snug">
                          Include raw ledger transactions (local backup only)
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5 leading-snug">
                          Unchecked by default: omits raw transaction rows while preserving P&amp;L
                          rollups, 7-year horizon figures, state apportionment, and CPA lever notes.
                        </div>
                      </div>
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setJsonExportMenuOpen(false);
                        handleExportJson();
                      }}
                      className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-teal-800 rounded-md hover:bg-teal-900 transition-colors"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Download De-Identified JSON
                    </button>
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => importInputRef.current?.click()}
                title="Import a profile JSON snapshot"
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 hover:border-slate-300 transition-colors whitespace-nowrap"
              >
                <Upload className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                <span className="hidden sm:inline">Import JSON</span>
              </button>

              {/* V5-04: Compact Local Identity Overlay Control (In-Memory Only) */}
              <div ref={overlayMenuRef} className="relative">
                <button
                  type="button"
                  onClick={() => setOverlayMenuOpen((v) => !v)}
                  aria-haspopup="menu"
                  aria-expanded={overlayMenuOpen}
                  title={
                    hasActiveIdentityOverlay(localIdentityOverlay)
                      ? 'Local Identity Overlay active in memory only (never persisted to Export JSON)'
                      : 'Optional Local Identity Overlay — load real names/entity headers in memory only for screen & CPA PDF exports'
                  }
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
                    hasActiveIdentityOverlay(localIdentityOverlay)
                      ? 'bg-indigo-50 text-indigo-900 border-indigo-300 hover:bg-indigo-100/80'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50 hover:border-slate-300'
                  }`}
                >
                  <UserCheck
                    className={`w-3.5 h-3.5 shrink-0 ${
                      hasActiveIdentityOverlay(localIdentityOverlay)
                        ? 'text-indigo-700'
                        : 'text-slate-500'
                    }`}
                  />
                  <span className="hidden 2xl:inline">
                    {hasActiveIdentityOverlay(localIdentityOverlay)
                      ? 'Identity Overlay: On'
                      : 'Identity Overlay'}
                  </span>
                  <ChevronDown className="w-3 h-3 opacity-70 shrink-0" />
                </button>

                {overlayMenuOpen && (
                  <div
                    role="menu"
                    className="absolute right-0 top-full mt-1.5 w-80 rounded-lg border border-slate-200 bg-white shadow-lg py-1.5 z-40"
                  >
                    <div className="px-3 py-2 border-b border-slate-100">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-900">
                          Local Identity Overlay
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-slate-100 text-[10px] font-medium text-slate-600">
                          In-Memory Only
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 mt-1 leading-snug">
                        Populates real names &amp; entity headers on screen and CPA PDF exports without writing PII into browser storage or Export JSON.
                      </p>
                      <div className="mt-1.5 inline-flex items-center gap-1 text-[10px] font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded px-1.5 py-0.5">
                        <ShieldCheck className="w-3 h-3 shrink-0" />
                        {DEIDENTIFIED_EXPORT_BADGE}
                      </div>
                    </div>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={handleDownloadIdentityOverlayTemplate}
                      className="w-full px-3 py-2 text-left text-xs text-slate-800 hover:bg-slate-50 flex items-start gap-2.5 transition-colors"
                    >
                      <Download className="w-3.5 h-3.5 text-slate-500 mt-0.5 shrink-0" />
                      <div>
                        <div className="font-semibold text-slate-900">
                          Download Overlay Template
                        </div>
                        <div className="text-[11px] text-slate-500 font-mono">
                          {IDENTITY_OVERLAY_TEMPLATE_FILENAME}
                        </div>
                      </div>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setOverlayMenuOpen(false);
                        overlayInputRef.current?.click();
                      }}
                      className="w-full px-3 py-2 text-left text-xs text-slate-800 hover:bg-teal-50/70 flex items-start gap-2.5 border-t border-slate-100 transition-colors"
                    >
                      <Upload className="w-3.5 h-3.5 text-teal-800 mt-0.5 shrink-0" />
                      <div>
                        <div className="font-semibold text-teal-900">
                          Load Local Overlay JSON
                        </div>
                        <div className="text-[11px] text-slate-500">
                          Session memory only · never persisted to exports
                        </div>
                      </div>
                    </button>

                    {hasActiveIdentityOverlay(localIdentityOverlay) && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={handleClearIdentityOverlay}
                        className="w-full px-3 py-2 text-left text-xs text-red-700 hover:bg-red-50 flex items-center gap-2.5 border-t border-slate-100 transition-colors font-medium"
                      >
                        <X className="w-3.5 h-3.5 shrink-0" />
                        Clear Overlay (Revert to Neutral Labels)
                      </button>
                    )}
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => setShowRollModal(true)}
                className="px-3.5 py-1.5 text-xs font-medium text-white bg-teal-800 rounded-md hover:bg-teal-900 transition-colors whitespace-nowrap"
              >
                Roll Window Forward
              </button>
            </div>
          </header>

          {/* Active In-Memory Local Identity Overlay Strip (Session Only, Never Exported) */}
          {overlayIdentity.isOverlayActive && (
            <div
              role="status"
              className="bg-indigo-50/90 border-b border-indigo-200 px-4 sm:px-6 py-1.5 flex flex-wrap items-center justify-between gap-2 text-xs text-indigo-950"
            >
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 min-w-0">
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-indigo-200/70 text-[10px] font-bold uppercase tracking-wide text-indigo-950 shrink-0">
                  Local Identity Overlay
                </span>
                <span className="font-semibold text-slate-900 truncate">
                  {overlayIdentity.profileHeaderTitle}
                </span>
                {overlayIdentity.entityEin && (
                  <span className="font-mono text-[11px] text-slate-700">
                    EIN {overlayIdentity.entityEin}
                  </span>
                )}
                {overlayIdentity.addressLine && (
                  <span className="hidden md:inline text-[11px] text-slate-600 truncate">
                    · {overlayIdentity.addressLine}
                  </span>
                )}
                {overlayIdentity.cpaFirmName && (
                  <span className="hidden lg:inline text-[11px] text-teal-900 font-medium">
                    · CPA: {overlayIdentity.cpaFirmName}
                  </span>
                )}
                <span className="text-[10px] text-indigo-800/80">
                  (In-memory only · excluded from Export JSON)
                </span>
              </div>
              <button
                type="button"
                onClick={handleClearIdentityOverlay}
                className="inline-flex items-center gap-1 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-950 bg-white border border-indigo-300 rounded hover:bg-indigo-100/70 transition-colors whitespace-nowrap shrink-0"
              >
                <X className="w-3 h-3" />
                Clear Overlay
              </button>
            </div>
          )}

          {/* Inline Snapshot Export / Import Toast Alert */}
          {importNotice && (
            <div
              role={importNotice.type === 'error' ? 'alert' : 'status'}
              className={`px-4 sm:px-6 py-2 border-b text-xs flex flex-wrap items-center justify-between gap-3 ${
                importNotice.type === 'error'
                  ? 'bg-red-50 border-red-200 text-red-900'
                  : 'bg-emerald-50 border-emerald-200 text-emerald-900'
              }`}
            >
              <span className="font-medium">{importNotice.text}</span>
              <div className="flex items-center gap-3 shrink-0">
                {importNotice.canUndoImport && preImportBackup && (
                  <button
                    type="button"
                    onClick={handleRestorePreImportBackup}
                    className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold text-emerald-950 bg-white border border-emerald-300 rounded hover:bg-emerald-100 transition-colors"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Restore Previous State
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setImportNotice(null)}
                  aria-label="Dismiss notification"
                  className="text-[11px] font-semibold underline shrink-0"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Active Module Viewport (keyed by workspaceMode + activeProfile.id + importRevision to guarantee zero state bleed) */}
        <main
          ref={mainRef}
          key={`${workspaceMode}:${activeProfile.id}:${importRevision}`}
          className={
            activeTab === 'cadence_forecaster' || activeTab === 'dbp'
              ? 'flex-1 px-3 py-4 sm:px-4 sm:py-5 lg:px-5 lg:py-5 max-w-[1600px] w-full mx-auto'
              : activeTab === 'horizon'
              ? 'flex-1 px-3 py-4 sm:px-4 sm:py-5 lg:px-5 lg:py-6 max-w-[1520px] w-full mx-auto'
              : 'flex-1 p-4 sm:p-6 lg:p-8 max-w-[1280px] w-full mx-auto'
          }
        >
          {/* Print-Only Header Banner (Page 1 of Export Screen PDF) */}
          <div className="print-screen-banner">
            <div className="min-w-0">
              <div className="text-[13px] font-bold text-slate-950 tracking-tight leading-tight">
                {overlayIdentity.isOverlayActive
                  ? overlayIdentity.profileHeaderTitle
                  : activeProfile.name}
                {((overlayIdentity.isOverlayActive && overlayIdentity.entityEin) ||
                  state.setup.business_ein?.trim()) ? (
                  <span className="ml-2 font-mono font-normal text-[10px] text-slate-600">
                    EIN{' '}
                    {(overlayIdentity.isOverlayActive && overlayIdentity.entityEin) ||
                      state.setup.business_ein?.trim()}
                  </span>
                ) : null}
              </div>
              {(overlayIdentity.addressLine || overlayIdentity.cpaFirmName) && (
                <div className="text-[10px] text-slate-600 mt-0.5">
                  {[
                    overlayIdentity.addressLine || null,
                    overlayIdentity.cpaFirmName ? `CPA Firm: ${overlayIdentity.cpaFirmName}` : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              )}
              <div className="text-[10px] text-slate-600 mt-0.5">
                <span className="font-semibold text-slate-800">{TAB_LABELS[activeTab]}</span>
                {' · '}
                Active Tax Year: <span className="font-mono font-semibold text-slate-900">{selectedYear}</span>
                {' · '}
                Window:{' '}
                <span className="font-mono text-slate-800">
                  {state.setup.forecast_years[0]}–{state.setup.forecast_years[state.setup.forecast_years.length - 1]}
                </span>
                {workspaceMode !== 'my_profile' && (
                  <>
                    {' · '}
                    <span className="font-semibold text-amber-800">
                      {workspaceMode === 'test_persona' ? 'Test Persona Sandbox' : 'Blank User Sandbox'}
                    </span>
                  </>
                )}
              </div>
            </div>
            <div className="text-right shrink-0 text-[10px] text-slate-600 font-mono tabular-nums">
              <div>Exported {printExportTimestamp ?? new Date().toLocaleDateString('en-US')}</div>
              {state.setup.business_website?.trim() && (
                <div className="text-[9px] text-slate-500">{state.setup.business_website.trim()}</div>
              )}
            </div>
          </div>
          {activeTab === 'horizon' && (
            <HorizonView
              setup={state.setup}
              years={state.years}
              computed={computed}
              issues={issues}
              guardrailAcknowledgments={state.guardrail_acknowledgments ?? {}}
              archivedYears={state.archived_years}
              selectedYear={selectedYear}
              scheduleView={state.schedule_view}
              onUpdateSetup={handleUpdateSetup}
              onUpdateScheduleView={handleUpdateScheduleView}
              onUpdateYear={handleUpdateYear}
              onSaveGuardrailAck={handleSaveGuardrailAck}
              onReopenGuardrailAck={handleReopenGuardrailAck}
              onSelectYear={(yr, nav) => {
                setSelectedYear(yr);
                if (nav) setActiveTab(nav);
              }}
              onNavigate={setActiveTab}
              onOpenCpaPackage={() => setShowHorizonCpaModal(true)}
              onExportShadowReturn={handleExportShadowReturn}
              exportingShadowReturn={exportingShadowReturn}
              cadenceRevenueDrift={cadenceHorizonSync?.drift ?? null}
              onSyncFromCadence={
                cadenceHorizonSync
                  ? () => {
                      handlePushCadenceTo2026Schedule(
                        cadenceHorizonSync.pnlSnapshot,
                        cadenceHorizonSync.pnlComp
                      );
                    }
                  : undefined
              }
            />
          )}

          {activeTab === 'setup' && (
            <SetupView
              setup={state.setup}
              years={state.years}
              workspaceMode={workspaceMode}
              onSwitchWorkspaceMode={handleSwitchWorkspaceMode}
              onResetSandboxMode={handleResetSandboxMode}
              onUpdateSetup={handleUpdateSetup}
              onReprojectForecast={handleReprojectForecast}
              identityOverlay={localIdentityOverlay}
              onDownloadIdentityOverlayTemplate={handleDownloadIdentityOverlayTemplate}
              onTriggerLoadIdentityOverlay={() => overlayInputRef.current?.click()}
              onClearIdentityOverlay={handleClearIdentityOverlay}
            />
          )}

          {activeTab === 'cadence_forecaster' && (
            <TransactionCadenceView
              setup={state.setup}
              cadenceState={activeCadenceState}
              planningGoals={activePlanningGoals}
              issues={issues}
              guardrailAcknowledgments={state.guardrail_acknowledgments ?? {}}
              year2025Computed={computed.find((c) => c.tax_year === 2025) ?? computed[0]}
              year2026Computed={
                computed.find((c) => c.tax_year === state.setup.current_tax_year) ?? computed[1]
              }
              computedYears={computed}
              onUpdateCadenceState={handleUpdateCadenceState}
              onSyncGlCapitalContributionsByYear={handleSyncGlCapitalContributionsByYear}
              onUpdatePlanningGoals={handleUpdatePlanningGoals}
              onPushTo2026Schedule={handlePushCadenceTo2026Schedule}
              onPushSelectedLinesToHorizon={handlePushSelectedLinesToHorizon}
              onNavigate={setActiveTab}
              onExportShadowReturn={handleExportShadowReturn}
              exportingShadowReturn={exportingShadowReturn}
              identityOverlay={localIdentityOverlay}
            />
          )}

          {activeTab === 'form1040' && (
            <Form1040View
              setup={state.setup}
              years={state.years}
              computed={computed}
              selectedYear={selectedYear}
              onSelectYear={setSelectedYear}
              onUpdateYear={handleUpdateYear}
              onUpdateSetup={handleUpdateSetup}
            />
          )}

          {activeTab === 'scorp' && (
            <SCorpView
              setup={state.setup}
              years={state.years}
              computed={computed}
              selectedYear={selectedYear}
              onSelectYear={setSelectedYear}
              onUpdateYear={handleUpdateYear}
              pnlState={activePnlState}
              onUpdatePnlState={handleUpdatePnlState}
            />
          )}

          {activeTab === 'dbp' && (
            <DbpView
              setup={state.setup}
              years={state.years}
              computed={computed}
              selectedYear={selectedYear}
              onSelectYear={setSelectedYear}
              onUpdateYear={handleUpdateYear}
              onUpdateSetup={handleUpdateSetup}
              onApplyPresetState={(nextSetup, nextYears) =>
                setState((prev) =>
                  reconcileDerivedPlannerState({
                    ...prev,
                    setup: nextSetup,
                    years: nextYears,
                  })
                )
              }
            />
          )}

          {activeTab === 'multistate' && (
            <MultiStateView
              setup={state.setup}
              years={state.years}
              computed={computed}
              selectedYear={selectedYear}
              onSelectYear={setSelectedYear}
              onUpdateYear={handleUpdateYear}
              onUpdateSetup={handleUpdateSetup}
            />
          )}

          {activeTab === 'forms' && (
            <FormsMapView
              forms={formsMap}
              checklistItems={formsChecklist}
              acknowledgments={state.forms_checklist_acknowledgments ?? {}}
              onSaveAck={handleSaveFormsCheckAck}
              onReopenAck={handleReopenFormsCheckAck}
              onResetAllAcks={handleResetAllFormsChecks}
            />
          )}

          {activeTab === 'scenarios' && (
            <ScenariosAiView
              state={state}
              baselineComputed={computed}
              issues={issues}
              onAdoptScenario={handleAdoptScenario}
            />
          )}
        </main>
      </div>

      {/* Annual Roll Forward Modal */}
      {showRollModal && state.years.length >= 2 && (
        <RollForwardModal
          year1={state.years[0]}
          year2={state.years[1]}
          year1Computed={computed[0]}
          year2Computed={computed[1]}
          lastCurrentYear={state.years[state.years.length - 1].tax_year}
          nextYear6={state.years[state.years.length - 1].tax_year + 1}
          windowLength={state.years.length}
          onExportBackup={() => handleExportSingleProfile(activeProfile)}
          onClose={() => setShowRollModal(false)}
          onConfirmRoll={handleConfirmRoll}
        />
      )}

      {/* Horizon Direct CPA Print Package Modal */}
      {showHorizonCpaModal && (() => {
        const y25 = computed.find((c) => c.tax_year === 2025) ?? computed[0];
        const y26 =
          computed.find((c) => c.tax_year === activePnlState.projection_year) ??
          computed.find((c) => c.tax_year === state.setup.current_tax_year) ??
          computed[1];
        const syncedHorizonPnlState = reconcilePnlStateToHorizonRevenue(
          activePnlState,
          y26,
          state.setup
        );
        const horizonPnlComp = calculatePnlBalanceSheet(
          syncedHorizonPnlState,
          y25,
          y26,
          state.setup,
          { respectStateRetirementRemaining: Boolean(syncedHorizonPnlState.last_pushed_at) }
        );
        const entityName =
          state.setup.business_name?.trim() ||
          y26?.scorp_in.entity_name ||
          y25?.scorp_in.entity_name ||
          'Business Entity';
        const entityEin =
          state.setup.business_ein?.trim() ||
          y26?.scorp_in.entity_ein ||
          y25?.scorp_in.entity_ein ||
          '';
        const evaluatedGoals = evaluateAllPlanningGoals(
          activePlanningGoals,
          horizonPnlComp,
          syncedHorizonPnlState,
          state.setup,
          y26
        );
        const horizonReportMeta = {
          moduleName: 'Seven-Year Tax Horizon & CPA Package',
          sourceMode: 'Working P&L Projection + Seven-Year Tax Engine',
          activeGoals: evaluatedGoals,
        };
        const handleDownloadHorizonCsv = () => {
          const csv = buildCpaProjectionCsv(
            state.setup,
            syncedHorizonPnlState,
            horizonPnlComp,
            entityName,
            entityEin,
            horizonReportMeta,
            computed
          );
          const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          const safeEntity =
            entityName.replace(/[^a-z0-9]+/gi, '_').replace(/^_+|_+$/g, '') || 'CPA_Report';
          a.download = `${safeEntity}_${syncedHorizonPnlState.projection_year}_CPA_Horizon_Package.csv`;
          a.click();
          URL.revokeObjectURL(url);
        };
        return (
          <CpaPrintPackageModal
            setup={state.setup}
            pnlState={syncedHorizonPnlState}
            computed={horizonPnlComp}
            computedYears={computed}
            entityName={entityName}
            entityEin={entityEin}
            identityOverlay={localIdentityOverlay}
            reportMeta={horizonReportMeta}
            issues={issues}
            guardrailAcknowledgments={state.guardrail_acknowledgments ?? {}}
            onDownloadCsv={handleDownloadHorizonCsv}
            onExportShadowReturn={handleExportShadowReturn}
            exportingShadowReturn={exportingShadowReturn}
            onClose={() => setShowHorizonCpaModal(false)}
          />
        );
      })()}

      {/* Multi-Profile Manager & New Profile Modal */}
      {profilesModalMode !== null && (
        <ProfilesManagerModal
          profiles={profileStore.profiles}
          activeProfileId={activeProfile.id}
          initialMode={profilesModalMode}
          onClose={() => setProfilesModalMode(null)}
          onSwitchProfile={handleSwitchProfile}
          onCreateProfile={handleCreateProfile}
          onDuplicateProfile={handleDuplicateProfile}
          onRenameProfile={handleRenameProfile}
          onDeleteProfile={handleDeleteProfile}
          onExportSingleProfile={handleExportSingleProfile}
          onExportAllProfiles={handleExportAllProfiles}
          includeRawLedgerTransactions={includeRawLedgerTransactions}
          onIncludeRawLedgerTransactionsChange={setIncludeRawLedgerTransactions}
          onImportProfilesJson={handleImportProfilesJsonText}
          onLoadAuditFixture={handleLoadAuditFixture}
          onDownloadAuditFixture={handleDownloadAuditFixture}
          onRestoreWebsiteSample={handleRestoreWebsiteSample}
          preImportBackupLabel={
            preImportBackup
              ? `before ${preImportBackup.imported_filename} · "${preImportBackup.previous_profile_name}"`
              : null
          }
          onRestorePreImportBackup={preImportBackup ? handleRestorePreImportBackup : undefined}
        />
      )}

      {/* V3 Profile JSON Snapshot Restore Confirmation Modal */}
      {pendingSnapshotImport !== null && (
        <ImportSnapshotModal
          parsed={pendingSnapshotImport.parsed}
          filename={pendingSnapshotImport.filename}
          activeProfile={activeProfile}
          workspaceMode={workspaceMode}
          existingProfileNames={profileStore.profiles.map((p) => p.name)}
          onConfirm={handleConfirmSnapshotImport}
          onCancel={() => setPendingSnapshotImport(null)}
        />
      )}
      {/* Offscreen Read-Only Multi-Screen Staging Container (mounted ONLY during Export All Screens PDF) */}
      {isExportingAllScreens && (
        <PrintExportContext.Provider
          value={{ isPrintingScreen: true, exportTimestamp: printExportTimestamp }}
        >
          <div
            className="no-print fixed left-[-100000px] top-0 w-[1280px] pointer-events-none opacity-[0.001] -z-10"
            data-all-screens-pdf-stage="true"
          >
            {exportableAllScreenTabs.map((tabId) => {
              const noop = () => {};
              const noopPushImpact = (): PushToHorizonImpact => ({
                taxYear: state.setup.current_tax_year,
                prevK1: 0,
                newK1: 0,
                k1Delta: 0,
                prevAllInTax: 0,
                newAllInTax: 0,
                taxDelta: 0,
              });
              return (
                <div
                  key={`pdf-stage-${workspaceMode}-${activeProfile.id}-${tabId}`}
                  ref={(el) => {
                    allScreensStageRefs.current[tabId] = el;
                  }}
                >
                  {tabId === 'setup' && (
                    <SetupView
                      setup={state.setup}
                      years={state.years}
                      workspaceMode={workspaceMode}
                      onSwitchWorkspaceMode={noop}
                      onResetSandboxMode={noop}
                      onUpdateSetup={noop}
                      onReprojectForecast={noop}
                    />
                  )}
                  {tabId === 'horizon' && (
                    <HorizonView
                      setup={state.setup}
                      years={state.years}
                      computed={computed}
                      issues={issues}
                      guardrailAcknowledgments={state.guardrail_acknowledgments ?? {}}
                      archivedYears={state.archived_years}
                      selectedYear={selectedYear}
                      scheduleView={state.schedule_view}
                      onUpdateSetup={noop}
                      onUpdateScheduleView={noop}
                      onUpdateYear={noop}
                      onSaveGuardrailAck={noop}
                      onReopenGuardrailAck={noop}
                      onSelectYear={noop}
                      onNavigate={noop}
                      onOpenCpaPackage={noop}
                      onExportShadowReturn={noop}
                      exportingShadowReturn={false}
                      cadenceRevenueDrift={cadenceHorizonSync?.drift ?? null}
                    />
                  )}
                  {tabId === 'dbp' && (
                    <DbpView
                      setup={state.setup}
                      years={state.years}
                      computed={computed}
                      selectedYear={selectedYear}
                      onSelectYear={noop}
                      onUpdateYear={noop}
                      onUpdateSetup={noop}
                      onApplyPresetState={noop}
                    />
                  )}
                  {tabId === 'cadence_forecaster' && (
                    <TransactionCadenceView
                      setup={state.setup}
                      cadenceState={activeCadenceState}
                      planningGoals={activePlanningGoals}
                      issues={issues}
                      guardrailAcknowledgments={state.guardrail_acknowledgments ?? {}}
                      year2025Computed={computed.find((c) => c.tax_year === 2025) ?? computed[0]}
                      year2026Computed={
                        computed.find((c) => c.tax_year === state.setup.current_tax_year) ??
                        computed[1]
                      }
                      computedYears={computed}
                      onUpdateCadenceState={noop}
                      onSyncGlCapitalContributionsByYear={noop}
                      onUpdatePlanningGoals={noop}
                      onPushTo2026Schedule={noopPushImpact}
                      onPushSelectedLinesToHorizon={noopPushImpact}
                      onNavigate={noop}
                      onExportShadowReturn={noop}
                      exportingShadowReturn={false}
                    />
                  )}
                  {tabId === 'scorp' && (
                    <SCorpView
                      setup={state.setup}
                      years={state.years}
                      computed={computed}
                      selectedYear={selectedYear}
                      onSelectYear={noop}
                      onUpdateYear={noop}
                      pnlState={activePnlState}
                      onUpdatePnlState={noop}
                    />
                  )}
                  {tabId === 'multistate' && (
                    <MultiStateView
                      setup={state.setup}
                      years={state.years}
                      computed={computed}
                      selectedYear={selectedYear}
                      onSelectYear={noop}
                      onUpdateYear={noop}
                      onUpdateSetup={noop}
                    />
                  )}
                  {tabId === 'form1040' && (
                    <Form1040View
                      setup={state.setup}
                      years={state.years}
                      computed={computed}
                      selectedYear={selectedYear}
                      onSelectYear={noop}
                      onUpdateYear={noop}
                      onUpdateSetup={noop}
                    />
                  )}
                  {tabId === 'forms' && (
                    <FormsMapView
                      forms={formsMap}
                      checklistItems={formsChecklist}
                      acknowledgments={state.forms_checklist_acknowledgments ?? {}}
                      onSaveAck={noop}
                      onReopenAck={noop}
                      onResetAllAcks={noop}
                    />
                  )}
                  {tabId === 'scenarios' && (
                    <ScenariosAiView
                      state={state}
                      baselineComputed={computed}
                      issues={issues}
                      onAdoptScenario={noop}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </PrintExportContext.Provider>
      )}
    </div>
    </PrintExportContext.Provider>
  );
}

export default App;
