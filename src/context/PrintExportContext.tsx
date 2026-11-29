import React, { createContext, useContext } from 'react';

export interface PrintExportContextValue {
  /** True while Export Screen PDF is preparing and invoking window.print() */
  isPrintingScreen: boolean;
  /** Formatted human-readable timestamp stamped at export time */
  exportTimestamp: string | null;
}

export const PrintExportContext = createContext<PrintExportContextValue>({
  isPrintingScreen: false,
  exportTimestamp: null,
});

export function usePrintExport(): PrintExportContextValue {
  return useContext(PrintExportContext);
}
