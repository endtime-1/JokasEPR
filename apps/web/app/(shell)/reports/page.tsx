"use client";

// The old report pages were replaced by the report books; saved links still work.
import { useEffect } from "react";
import { useRouter } from "next/navigation";

export default function Page() {
  const router = useRouter();
  useEffect(() => { router.replace(`/reports/books${window.location.search}`); }, [router]);
  return null;
}
