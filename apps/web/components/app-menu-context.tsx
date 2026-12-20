"use client";

import { createContext, useContext } from "react";
import type { ModuleNavGroup } from "./module-nav";

/**
 * When separate businesses are on, the shell shows one app at a time: the page menu that each app draws at the top of its
 * pages (ModuleNav) moves into the sidebar, and the sidebar lists only that app. ModuleNav hands its sections to the shell
 * through this context instead of drawing them.
 */
export type AppMenu = {
  /** True when the sidebar carries the app's menu and the page should not draw it again. */
  railed: boolean;
  groups: ModuleNavGroup[] | null;
  register: (groups: ModuleNavGroup[] | null) => void;
};

export const AppMenuContext = createContext<AppMenu>({ railed: false, groups: null, register: () => undefined });
export const useAppMenu = () => useContext(AppMenuContext);
