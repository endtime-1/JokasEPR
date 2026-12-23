import Link from "next/link";
import { Compass } from "lucide-react";

// An address that does not exist: say so plainly and offer the way back.
export default function NotFound() {
  return (
    <main className="grid min-h-screen place-items-center bg-canvas px-6 text-ink">
      <div className="max-w-md text-center">
        <span className="mx-auto grid h-16 w-16 place-items-center rounded-2xl bg-gradient-to-br from-brand to-brandDark text-white shadow-lg shadow-brand/30">
          <Compass aria-hidden className="h-8 w-8" />
        </span>
        <p className="mt-6 text-sm font-bold uppercase tracking-[0.18em] text-brand">Error 404</p>
        <h1 className="mt-2 font-display text-3xl font-extrabold tracking-tight">We could not find that page</h1>
        <p className="mt-3 text-sm leading-relaxed text-muted">
          The address may be mistyped, or the page may have moved. Go back to your apps and open it from there.
        </p>
        <Link href="/" className="app-button-primary mt-7 min-h-11 px-6">Back to my apps</Link>
      </div>
    </main>
  );
}
