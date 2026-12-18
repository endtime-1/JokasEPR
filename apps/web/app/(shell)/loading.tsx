import { Skeleton, SkeletonCard, SkeletonTable } from "../../components/ui";

// Shown inside the shell while a page is on its way, so the menu stays put and the page never goes blank.
export default function ShellLoading() {
  return (
    <div className="space-y-6" role="status" aria-live="polite" aria-label="Loading page">
      <div className="space-y-2">
        <Skeleton className="h-7 w-56" />
        <Skeleton className="h-4 w-80 max-w-full" />
      </div>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <SkeletonCard />
        <SkeletonCard />
        <SkeletonCard />
        <SkeletonCard />
      </div>
      <SkeletonTable rows={6} cols={5} />
    </div>
  );
}
