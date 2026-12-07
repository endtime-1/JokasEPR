import { redirect } from "next/navigation";

// QuickBooks is no longer used.
export default function QuickBooksRetiredPage() {
  redirect("/dashboard");
}
