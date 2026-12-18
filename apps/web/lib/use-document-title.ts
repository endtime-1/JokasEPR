"use client";

import { useEffect } from "react";
import { APP_NAME } from "./crumbs";

/** Sets the browser-tab title while a page is open. Pass the part before the app name, e.g. "Invoices · Finance". */
export function useDocumentTitle(title: string | undefined) {
  useEffect(() => {
    if (!title) return;
    document.title = title.includes(APP_NAME) ? title : `${title} — ${APP_NAME}`;
  }, [title]);
}
