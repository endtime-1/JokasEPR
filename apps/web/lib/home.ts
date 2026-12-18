// Where a person starts: their own main area, not a dashboard they may not be allowed to open.
// The first match wins. People are placed by what they DO (record or manage something) before what they can only look at,
// so a farm worker lands in Poultry, an accountant in Finance, a storekeeper in Inventory, and the owner in the Executive dashboard.

type Who = { permissions: string[]; hasGlobalAccess?: boolean };

// [permission, page]. "Work" permissions first: the person's job.
const BY_WORK: ReadonlyArray<readonly [string, string]> = [
  ["executive.read", "/dashboard"],
  ["poultry.record", "/poultry"],
  ["poultry.manage", "/poultry"],
  ["feed.manage", "/feed-production"],
  ["soya.manage", "/soya-processing"],
  ["sales.manage", "/sales"],
  ["egg-sales.manage", "/egg-sales"],
  ["procurement.manage", "/procurement"],
  ["market-planning.manage", "/market-planning"],
  ["market-planning.submit", "/market-planning"],
  ["hr.manage", "/hr"],
  ["maintenance.manage", "/maintenance"],
  ["quality.manage", "/quality"],
  ["audit.read", "/audit"],
  ["fin.dashboard.view", "/fin"],
  ["inventory.manage", "/inventory"]
];

// Then what they can look at.
const BY_VIEW: ReadonlyArray<readonly [string, string]> = [
  ["poultry.read", "/poultry"],
  ["feed.read", "/feed-production"],
  ["soya.read", "/soya-processing"],
  ["sales.read", "/sales"],
  ["egg-sales.read", "/egg-sales"],
  ["procurement.read", "/procurement"],
  ["market-planning.read", "/market-planning"],
  ["hr.read", "/hr"],
  ["hr.attendance.scan", "/hr/attendance/scan"],
  ["maintenance.read", "/maintenance"],
  ["quality.read", "/quality"],
  ["inventory.read", "/inventory"],
  ["identity.read", "/identity/users"],
  ["platform.read", "/platform"]
];

/** The page a person should start on. Everyone can open their own profile, so it is the last resort. */
export function homeFor(who: Who | null | undefined): string {
  if (!who) return "/profile";
  if (who.hasGlobalAccess) return "/dashboard";
  const has = (permission: string) => who.permissions.includes(permission);
  // A till operator has finance access but only for the till: start them there, not on the books.
  if (has("fin.pos.view") && !has("fin.accounting.view") && !has("fin.sales.view")) return "/fin/pos";
  for (const [permission, page] of BY_WORK) if (has(permission)) return page;
  for (const [permission, page] of BY_VIEW) if (has(permission)) return page;
  return "/profile";
}
