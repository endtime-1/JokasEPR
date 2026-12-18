"use client";

import Link from "next/link";
import type { ComponentProps } from "react";
import { useAuth } from "./auth-context";
import { mainAppFor } from "../lib/home";

/** A link out of Finance to the rest of the app, for this person: their own main area, never back into Finance. */
export function MainAppLink(props: Omit<ComponentProps<typeof Link>, "href">) {
  const { profile } = useAuth();
  return <Link href={mainAppFor(profile)} {...props} />;
}
