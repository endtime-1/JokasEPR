"use client";

import type { ReactNode } from "react";
import { AuthProvider } from "./auth-context";
import { BusinessProvider } from "./business-context";
import { ConfirmProvider, ToastProvider } from "./ui";

export function Providers({ children }: { children: ReactNode }) {
  return (
    <ToastProvider>
      <ConfirmProvider>
        <AuthProvider>
          <BusinessProvider>{children}</BusinessProvider>
        </AuthProvider>
      </ConfirmProvider>
    </ToastProvider>
  );
}
