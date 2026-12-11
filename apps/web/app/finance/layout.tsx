import { redirect } from "next/navigation";

// One finance: the old pages now lead to the new one. Their records are still in the database.
export default function FinanceLayout() {
  redirect("/fin");
}
