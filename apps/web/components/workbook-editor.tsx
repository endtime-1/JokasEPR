"use client";

// The spreadsheet itself. It is loaded only on the workspace page, as it is large.
import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { createUniver, LocaleType, mergeLocales } from "@univerjs/presets";
import { UniverSheetsCorePreset } from "@univerjs/preset-sheets-core";
import coreEnUS from "@univerjs/preset-sheets-core/locales/en-US";
import { UniverSheetsFilterPreset } from "@univerjs/preset-sheets-filter";
import filterEnUS from "@univerjs/preset-sheets-filter/locales/en-US";
import { UniverSheetsSortPreset } from "@univerjs/preset-sheets-sort";
import sortEnUS from "@univerjs/preset-sheets-sort/locales/en-US";
import "@univerjs/preset-sheets-core/lib/index.css";
import "@univerjs/preset-sheets-filter/lib/index.css";
import "@univerjs/preset-sheets-sort/lib/index.css";
import type { WorkbookData } from "../lib/workbook";

export type EditorHandle = {
  /** The workbook as it stands now. */
  read(): WorkbookData;
  formulaAt(sheetId: string, row: number, column: number): string;
};

type Api = ReturnType<typeof createUniver>["univerAPI"];

const WorkbookEditor = forwardRef<EditorHandle, { initial: WorkbookData; openSheet?: number; onReady?: () => void }>(
  function WorkbookEditor({ initial, openSheet = 0, onReady }, ref) {
    const host = useRef<HTMLDivElement>(null);
    const api = useRef<Api | null>(null);

    useEffect(() => {
      if (!host.current) return;
      // A fresh box each time, so a second start never shares one with the first.
      const container = document.createElement("div");
      container.style.height = "100%";
      host.current.appendChild(container);
      const { univer, univerAPI } = createUniver({
        locale: LocaleType.EN_US,
        locales: { [LocaleType.EN_US]: mergeLocales(coreEnUS, filterEnUS, sortEnUS) },
        presets: [UniverSheetsCorePreset({ container }), UniverSheetsFilterPreset(), UniverSheetsSortPreset()],
      });
      const workbook = univerAPI.createWorkbook(initial as never);
      // Without this, month names in dates come out in Chinese.
      (workbook as unknown as { setNumfmtLocal?: (locale: string) => void }).setNumfmtLocal?.("en");
      const wanted = workbook.getSheets()[openSheet];
      if (openSheet && wanted) workbook.setActiveSheet(wanted);
      api.current = univerAPI;
      const ready = window.setTimeout(() => onReady?.(), 0);
      return () => {
        window.clearTimeout(ready);
        api.current = null;
        // Taking it apart in the middle of a React render is not allowed.
        window.setTimeout(() => { univer.dispose(); container.remove(); }, 0);
      };
      // The workbook is only read when the editor starts.
    }, [initial]);

    useImperativeHandle(ref, () => ({
      read() {
        const workbook = api.current?.getActiveWorkbook();
        if (!workbook) throw new Error("The workbook is not ready yet.");
        return workbook.save() as unknown as WorkbookData;
      },
      formulaAt(sheetId, row, column) {
        return api.current?.getActiveWorkbook()?.getSheetBySheetId(sheetId)?.getRange(row, column).getFormula() ?? "";
      },
    }), []);

    return <div ref={host} className="h-full w-full" />;
  },
);

export default WorkbookEditor;
