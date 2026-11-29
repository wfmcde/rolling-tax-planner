import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileCheck2,
  RotateCcw,
} from 'lucide-react';
import type {
  FilingFormRequirement,
  FormsCheckAcknowledgment,
  FormsCheckItem,
} from '../types/tax';
import { usePrintExport } from '../context/PrintExportContext';

interface FormsMapViewProps {
  forms: FilingFormRequirement[];
  checklistItems: FormsCheckItem[];
  acknowledgments: Record<string, FormsCheckAcknowledgment>;
  onSaveAck: (ack: FormsCheckAcknowledgment) => void;
  onReopenAck: (itemId: string) => void;
  onResetAllAcks: () => void;
}

export const FormsMapView: React.FC<FormsMapViewProps> = ({
  forms,
  checklistItems,
  acknowledgments,
  onSaveAck,
  onReopenAck,
  onResetAllAcks,
}) => {
  const { isPrintingScreen } = usePrintExport();
  const [categoryFilter, setCategoryFilter] = useState<string>('All');
  const [acknowledgedAccordionOpen, setAcknowledgedAccordionOpen] = useState(false);
  const [allAckCardExpanded, setAllAckCardExpanded] = useState(false);
  const [noteFormState, setNoteFormState] = useState<{
    itemId: string;
    note: string;
  } | null>(null);

  const categories = ['All', 'Individual', 'Entity', 'Retirement', 'State & PTE'];

  const effectiveCategoryFilter = isPrintingScreen ? 'All' : categoryFilter;
  const filtered =
    effectiveCategoryFilter === 'All'
      ? forms
      : forms.filter((f) => f.category === effectiveCategoryFilter);

  const pendingItems = useMemo(
    () => checklistItems.filter((item) => !acknowledgments[item.id]),
    [checklistItems, acknowledgments]
  );

  const acknowledgedItems = useMemo(
    () =>
      checklistItems
        .filter((item) => Boolean(acknowledgments[item.id]))
        .map((item) => ({
          item,
          ack: acknowledgments[item.id],
        })),
    [checklistItems, acknowledgments]
  );

  const pendingCount = pendingItems.length;
  const acknowledgedCount = acknowledgedItems.length;
  const totalCheckCount = checklistItems.length;

  const effectiveAckAccordionOpen = isPrintingScreen || acknowledgedAccordionOpen;
  const effectiveAllAckExpanded = isPrintingScreen || allAckCardExpanded;

  const handleQuickToggleCheck = (item: FormsCheckItem, checked: boolean) => {
    if (!checked) {
      if (noteFormState?.itemId === item.id) setNoteFormState(null);
      onReopenAck(item.id);
      return;
    }
    const todayIso = new Date().toISOString().slice(0, 10);
    const existing = acknowledgments[item.id];
    onSaveAck({
      id: item.id,
      acknowledged_at: existing?.acknowledged_at ?? todayIso,
      updated_at: existing ? todayIso : undefined,
      note: existing?.note ?? '',
      item_title: item.title,
    });
    if (noteFormState?.itemId === item.id) {
      setNoteFormState(null);
    }
  };

  const openNoteForm = (item: FormsCheckItem, existing?: FormsCheckAcknowledgment) => {
    setNoteFormState({
      itemId: item.id,
      note: existing?.note ?? '',
    });
  };

  const handleSaveNoteForm = (item: FormsCheckItem) => {
    if (!noteFormState || noteFormState.itemId !== item.id) return;
    const todayIso = new Date().toISOString().slice(0, 10);
    const existing = acknowledgments[item.id];
    onSaveAck({
      id: item.id,
      acknowledged_at: existing?.acknowledged_at ?? todayIso,
      updated_at: existing ? todayIso : undefined,
      note: noteFormState.note.trim(),
      item_title: item.title,
    });
    setNoteFormState(null);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            IRS &amp; State Filing Forms Map
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Module 1 §4 · Required federal returns, schedules, entity forms, retirement plan
            checkpoints, and state/PTE filings generated dynamically from active setup toggles.
          </p>
        </div>

        <div className="no-print no-print-screen inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto max-w-full">
          {categories.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCategoryFilter(cat)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                categoryFilter === cat
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>
      </div>

      {/* Check These Things — Verification & Acknowledgment Section */}
      {totalCheckCount > 0 &&
        (isPrintingScreen ? (
          /* Crisp Print / Landscape Vector PDF Table (zero interactive chrome) */
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-2.5 border-b border-slate-200 bg-slate-50 flex items-center justify-between gap-3">
              <h2 className="text-sm font-semibold text-slate-900">
                Check These Things — Pre-Filing Verification Checklist ({pendingCount} Pending ·{' '}
                {acknowledgedCount} Verified of {totalCheckCount})
              </h2>
            </div>
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                  <th className="py-2 px-3 font-semibold">Status</th>
                  <th className="py-2 px-3 font-semibold">Verification Item &amp; Form Ref</th>
                  <th className="py-2 px-3 font-semibold">Target Years</th>
                  <th className="py-2 px-3 font-semibold">Verification Details &amp; CPA Note</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {checklistItems.map((item) => {
                  const ack = acknowledgments[item.id];
                  const isVerified = Boolean(ack);
                  return (
                    <tr
                      key={item.id}
                      className={isVerified ? 'bg-white' : 'bg-amber-50/70'}
                    >
                      <td className="py-2 px-3 align-top whitespace-nowrap font-semibold">
                        {isVerified ? (
                          <span className="text-emerald-700">
                            [x] Verified ({ack.acknowledged_at})
                          </span>
                        ) : (
                          <span className="text-amber-800">[ ] Pending Review</span>
                        )}
                      </td>
                      <td className="py-2 px-3 align-top">
                        <div className="font-semibold text-slate-900">{item.title}</div>
                        <div className="font-mono text-[11px] text-slate-600 mt-0.5">
                          {item.form_ref} · {item.category}
                        </div>
                      </td>
                      <td className="py-2 px-3 align-top font-mono text-slate-700 whitespace-nowrap">
                        {item.target_years}
                      </td>
                      <td className="py-2 px-3 align-top text-slate-700">
                        <div>{item.details}</div>
                        {ack?.note ? (
                          <div className="mt-1 font-medium text-slate-900">
                            CPA / Review Note: {ack.note}
                          </div>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          /* Interactive On-Screen Card matching Six-Year Horizon Guardrail Acknowledgment pattern */
          <div
            className={`bg-white border rounded-lg overflow-hidden ${
              pendingCount > 0 ? 'border-amber-300' : 'border-slate-200'
            }`}
          >
            {pendingCount === 0 && !effectiveAllAckExpanded ? (
              <div className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 bg-emerald-50/40">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-700">
                  <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                  <span className="font-semibold text-slate-900">Check These Things</span>
                  <span className="text-emerald-800 font-medium">0 Pending</span>
                  <span className="text-slate-400" aria-hidden="true">
                    ·
                  </span>
                  <span className="text-slate-600">
                    All {acknowledgedCount} verification{' '}
                    {acknowledgedCount === 1 ? 'item' : 'items'} checked &amp; acknowledged
                  </span>
                </div>
                <div className="no-print no-print-screen flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      setNoteFormState(null);
                      setAllAckCardExpanded(false);
                      setAcknowledgedAccordionOpen(false);
                      onResetAllAcks();
                    }}
                    className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Reset Checks
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAllAckCardExpanded(true);
                      setAcknowledgedAccordionOpen(true);
                    }}
                    className="inline-flex items-center gap-1 text-xs font-medium text-teal-800 hover:text-teal-950 whitespace-nowrap"
                  >
                    <span>Expand log</span>
                    <ChevronDown className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ) : (
              <div className="p-4">
                <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
                  <div className="flex items-center gap-2">
                    {pendingCount > 0 ? (
                      <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
                    ) : (
                      <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                    )}
                    <h2 className="text-sm font-semibold text-slate-900">
                      Check These Things ({pendingCount} Pending Review
                      {acknowledgedCount > 0 ? ` · ${acknowledgedCount} Acknowledged` : ''})
                    </h2>
                  </div>
                  <div className="flex items-center gap-3">
                    <span
                      className={`text-xs font-medium ${
                        pendingCount > 0 ? 'text-amber-800' : 'text-emerald-800'
                      }`}
                    >
                      {pendingCount > 0
                        ? 'Action Required — items remain flagged until checked'
                        : 'All items verified & acknowledged'}
                    </span>
                    {acknowledgedCount > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setNoteFormState(null);
                          setAllAckCardExpanded(false);
                          setAcknowledgedAccordionOpen(false);
                          onResetAllAcks();
                        }}
                        className="no-print no-print-screen inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900"
                      >
                        <RotateCcw className="w-3 h-3" />
                        Reset All
                      </button>
                    )}
                    {pendingCount === 0 && (
                      <button
                        type="button"
                        onClick={() => setAllAckCardExpanded(false)}
                        className="no-print no-print-screen text-xs font-medium text-slate-600 hover:text-slate-900"
                      >
                        Collapse bar
                      </button>
                    )}
                  </div>
                </div>

                {/* Unchecked / Pending Items */}
                {pendingItems.length > 0 && (
                  <div className="divide-y divide-slate-100">
                    {pendingItems.map((item) => {
                      const isFormOpen = noteFormState?.itemId === item.id;
                      return (
                        <div key={item.id} className="py-3 space-y-2.5">
                          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                            <div className="flex items-start gap-2.5 min-w-0">
                              <input
                                id={`forms-check-${item.id}`}
                                type="checkbox"
                                checked={false}
                                onChange={(e) => handleQuickToggleCheck(item, e.target.checked)}
                                aria-label={`Mark "${item.title}" as checked and acknowledged`}
                                className="no-print no-print-screen mt-0.5 h-4 w-4 rounded border-amber-400 text-teal-800 focus:ring-teal-700 cursor-pointer shrink-0"
                              />
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-semibold text-slate-900">
                                  <span className="text-amber-800">Pending Check:</span>
                                  <label
                                    htmlFor={`forms-check-${item.id}`}
                                    className="cursor-pointer hover:text-teal-900"
                                  >
                                    {item.title}
                                  </label>
                                  <span className="font-mono text-[11px] font-medium text-slate-500">
                                    ({item.form_ref} · {item.target_years})
                                  </span>
                                </div>
                                <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                                  {item.details}
                                </p>
                                <p className="text-[11px] text-amber-900/90 mt-1 font-medium">
                                  Action: {item.action_hint}
                                </p>
                              </div>
                            </div>

                            <div className="no-print no-print-screen flex items-center gap-2 shrink-0 self-start">
                              <button
                                type="button"
                                onClick={() =>
                                  isFormOpen ? setNoteFormState(null) : openNoteForm(item)
                                }
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded hover:bg-slate-100 hover:border-slate-300 transition-colors whitespace-nowrap"
                              >
                                <FileCheck2 className="w-3.5 h-3.5 text-teal-700" />
                                Acknowledge
                              </button>
                            </div>
                          </div>

                          {isFormOpen && noteFormState && (
                            <div className="no-print no-print-screen ml-0 sm:ml-6 p-3 bg-slate-50 border border-slate-200 rounded-md space-y-2.5">
                              <div>
                                <label
                                  htmlFor={`forms-check-note-${item.id}`}
                                  className="block text-[11px] font-semibold text-slate-700 mb-1"
                                >
                                  Review / CPA Verification Note{' '}
                                  <span className="font-normal text-slate-500">(optional)</span>
                                </label>
                                <textarea
                                  id={`forms-check-note-${item.id}`}
                                  rows={2}
                                  value={noteFormState.note}
                                  onChange={(e) =>
                                    setNoteFormState({
                                      ...noteFormState,
                                      note: e.target.value,
                                    })
                                  }
                                  placeholder="Optional note (e.g., confirmed with CPA on filing calendar, custodian rollover coding verified)..."
                                  className="w-full text-xs bg-white border border-slate-300 rounded px-2.5 py-1.5 text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-teal-700"
                                />
                              </div>

                              <div className="flex items-center justify-end gap-2">
                                <button
                                  type="button"
                                  onClick={() => setNoteFormState(null)}
                                  className="px-2.5 py-1 text-xs font-medium text-slate-600 bg-white border border-slate-200 rounded hover:bg-slate-50"
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleSaveNoteForm(item)}
                                  className="px-3 py-1 text-xs font-medium text-white bg-teal-800 rounded hover:bg-teal-900"
                                >
                                  Check &amp; Acknowledge
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Collapsible "Verified / Acknowledged (N)" Accordion */}
                {acknowledgedItems.length > 0 && (
                  <div
                    className={
                      pendingItems.length > 0 ? 'mt-3 pt-3 border-t border-slate-200' : ''
                    }
                  >
                    <button
                      type="button"
                      onClick={() => setAcknowledgedAccordionOpen((prev) => !prev)}
                      aria-expanded={effectiveAckAccordionOpen}
                      className="w-full flex items-center justify-between gap-2 py-1 text-xs font-semibold text-slate-700 hover:text-slate-900"
                    >
                      <span className="inline-flex items-center gap-1.5">
                        {effectiveAckAccordionOpen ? (
                          <ChevronDown className="no-print no-print-screen w-3.5 h-3.5 text-slate-500" />
                        ) : (
                          <ChevronRight className="no-print no-print-screen w-3.5 h-3.5 text-slate-500" />
                        )}
                        <span>Verified &amp; Acknowledged ({acknowledgedItems.length})</span>
                      </span>
                      <span className="text-[11px] font-normal text-slate-500">
                        Saved in profile &amp; JSON snapshot
                      </span>
                    </button>

                    {effectiveAckAccordionOpen && (
                      <div className="mt-2 divide-y divide-slate-100 border border-slate-200 rounded-md bg-slate-50/60">
                        {acknowledgedItems.map(({ item, ack }) => {
                          const isEditingNote = noteFormState?.itemId === item.id;
                          return (
                            <div key={item.id} className="p-3 space-y-2">
                              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                                <div className="space-y-1 min-w-0">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                                    <span className="text-xs font-semibold text-slate-800">
                                      {item.title}
                                    </span>
                                    <span className="font-mono text-[10px] text-slate-500">
                                      ({item.form_ref})
                                    </span>
                                    <span className="text-[10px] font-mono text-emerald-800">
                                      Verified {ack.acknowledged_at}
                                      {ack.updated_at && ack.updated_at !== ack.acknowledged_at
                                        ? ` · Updated ${ack.updated_at}`
                                        : ''}
                                    </span>
                                  </div>
                                  <p className="text-[11px] text-slate-500">{item.details}</p>
                                  {!isEditingNote && ack.note && (
                                    <div className="text-xs text-slate-800 bg-white border border-slate-200 rounded px-2.5 py-1.5 mt-1">
                                      <span className="font-semibold text-slate-600 mr-1">
                                        Note:
                                      </span>
                                      {ack.note}
                                    </div>
                                  )}
                                </div>
                                <div className="no-print no-print-screen flex items-center gap-2 shrink-0">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      isEditingNote
                                        ? setNoteFormState(null)
                                        : openNoteForm(item, ack)
                                    }
                                    className="px-2 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 rounded hover:bg-slate-50 whitespace-nowrap"
                                  >
                                    {ack.note ? 'Edit Note' : 'Add Note'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (noteFormState?.itemId === item.id) {
                                        setNoteFormState(null);
                                      }
                                      onReopenAck(item.id);
                                    }}
                                    className="px-2 py-1 text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded hover:bg-amber-100 whitespace-nowrap"
                                  >
                                    Uncheck
                                  </button>
                                </div>
                              </div>

                              {isEditingNote && noteFormState && (
                                <div className="no-print no-print-screen p-2.5 bg-white border border-slate-200 rounded space-y-2">
                                  <label
                                    htmlFor={`forms-edit-note-${item.id}`}
                                    className="block text-[11px] font-semibold text-slate-700"
                                  >
                                    Update Verification Note
                                  </label>
                                  <textarea
                                    id={`forms-edit-note-${item.id}`}
                                    rows={2}
                                    value={noteFormState.note}
                                    onChange={(e) =>
                                      setNoteFormState({
                                        ...noteFormState,
                                        note: e.target.value,
                                      })
                                    }
                                    placeholder="Enter optional review or CPA confirmation note..."
                                    className="w-full text-xs bg-white border border-slate-300 rounded px-2.5 py-1.5 text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-teal-700"
                                  />
                                  <div className="flex items-center justify-end gap-2">
                                    <button
                                      type="button"
                                      onClick={() => setNoteFormState(null)}
                                      className="px-2.5 py-1 text-xs font-medium text-slate-600 bg-white border border-slate-200 rounded hover:bg-slate-50"
                                    >
                                      Cancel
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleSaveNoteForm(item)}
                                      className="px-3 py-1 text-xs font-medium text-white bg-teal-800 rounded hover:bg-teal-900"
                                    >
                                      Save Note
                                    </button>
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        ))}

      {/* Required Forms & Schedules Matrix */}
      {(() => {
        const cpaCount = filtered.filter((f) => f.prepared_by_role === 'cpa').length;
        const nonCpaCount = filtered.length - cpaCount;
        return (
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-2.5 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="font-semibold text-slate-900">
                Filing Responsibility Matrix ({filtered.length}{' '}
                {filtered.length === 1 ? 'form' : 'forms'})
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center px-2 py-0.5 rounded border border-teal-200 bg-teal-50 text-teal-900 font-medium text-[11px]">
                  CPA Prepared ({cpaCount})
                </span>
                {nonCpaCount > 0 && (
                  <span className="inline-flex items-center px-2 py-0.5 rounded border border-amber-300 bg-amber-50 text-amber-900 font-medium text-[11px]">
                    TPA / Plan Admin / Custodian — Not CPA Prepared ({nonCpaCount})
                  </span>
                )}
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse min-w-[920px]">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                    <th className="py-3 px-4 font-semibold">Form / Schedule</th>
                    <th className="py-3 px-3 font-semibold">Prepared By</th>
                    <th className="py-3 px-3 font-semibold">Jurisdiction</th>
                    <th className="py-3 px-3 font-semibold">Category</th>
                    <th className="py-3 px-3 font-semibold">Due Date</th>
                    <th className="py-3 px-3 font-semibold">Active Years</th>
                    <th className="py-3 px-4 font-semibold">Trigger &amp; CPA Scope Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {filtered.map((form) => {
                    const isCpaPrepared = form.prepared_by_role === 'cpa';
                    return (
                      <tr
                        key={`${form.jurisdiction}-${form.form_code}`}
                        className={
                          isCpaPrepared
                            ? 'hover:bg-slate-50/70'
                            : 'bg-amber-50/30 hover:bg-amber-50/60'
                        }
                      >
                        <td className="py-3 px-4 align-top">
                          <div className="font-mono font-semibold text-slate-900">
                            {form.form_code}
                          </div>
                          <div className="text-slate-600 mt-0.5">{form.title}</div>
                        </td>
                        <td className="py-3 px-3 align-top">
                          <span
                            className={`inline-block px-2 py-0.5 rounded border text-[11px] font-semibold leading-snug ${
                              isCpaPrepared
                                ? 'bg-teal-50 text-teal-900 border-teal-200'
                                : 'bg-amber-50 text-amber-900 border-amber-300'
                            }`}
                          >
                            {form.prepared_by_label}
                          </span>
                          {!isCpaPrepared && (
                            <div className="text-[10px] font-semibold text-amber-800 mt-1">
                              Not CPA Prepared
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-3 align-top text-slate-700 whitespace-nowrap">
                          {form.jurisdiction}
                        </td>
                        <td className="py-3 px-3 align-top text-slate-600 whitespace-nowrap">
                          {form.category}
                        </td>
                        <td className="py-3 px-3 align-top font-mono text-slate-700 whitespace-nowrap">
                          {form.due_date}
                        </td>
                        <td className="py-3 px-3 align-top font-mono text-slate-700">
                          {form.active_years.length >= 4 &&
                          form.active_years[form.active_years.length - 1] - form.active_years[0] ===
                            form.active_years.length - 1
                            ? `${form.active_years[0]}–${form.active_years[form.active_years.length - 1]}`
                            : form.active_years.join(', ')}
                        </td>
                        <td className="py-3 px-4 align-top">
                          <div className="font-medium text-slate-800">{form.driven_by}</div>
                          <p className="text-slate-500 mt-0.5 leading-relaxed">{form.notes}</p>
                          <div
                            className={
                              isCpaPrepared
                                ? 'text-[11px] text-slate-600 mt-1'
                                : 'text-[11px] font-medium text-amber-950 bg-amber-50/80 border border-amber-200 rounded px-2 py-1 mt-1.5 leading-snug'
                            }
                          >
                            <span className="font-semibold">CPA Scope:</span>{' '}
                            {form.cpa_scope_note}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        );
      })()}
    </div>
  );
};
