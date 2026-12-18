"use client";

import type { ReactNode } from "react";
import { AuthProvider } from "./auth-context";
import { ConfirmProvider, ToastProvider } from "./ui";

export function Providers({ children }: { children: ReactNode }) {
  return (
    <ToastProvider>
      <ConfirmProvider>
        <AuthProvider>{children}</AuthProvider>
      </ConfirmProvider>
    </ToastProvider>
  );
}
