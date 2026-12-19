import { SetMetadata } from "@nestjs/common";

export const LOG_VIEW_KEY = "sensitive_access_log";

export type LogViewMeta = {
  /** The part of the system, shown in the owner's review. */
  area: "HR" | "PAYROLL";
  /** What kind of record: "Employee", "PayRun"… */
  entityType: string;
  /** How it reads in the log: "a staff record", "the payroll list"… */
  what: string;
  /** Default VIEW (one record). LIST is a list screen; EXPORT is a download. */
  action?: "VIEW" | "LIST" | "EXPORT";
  /** The route parameter that holds the record's id, if there is one. */
  idParam?: string;
  /** Pulls a name out of the response, so the log can say whose record it was. */
  nameFrom?: (body: unknown) => string | undefined;
};

/**
 * Put on a route that shows staff or payroll details. When the request succeeds, a line goes into the access log: who looked, at what,
 * and when. A failure to write that line never stops the person reading.
 */
export const LogView = (meta: LogViewMeta) => SetMetadata(LOG_VIEW_KEY, meta);
