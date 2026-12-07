import { redirect } from "next/navigation";

// The point-of-sale screens are switched off: this business does not sell over a counter.
export default function PosRetiredPage() {
  redirect("/fin");
}
