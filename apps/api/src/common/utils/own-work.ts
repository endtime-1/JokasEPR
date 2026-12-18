import { ForbiddenException } from "@nestjs/common";
import { AuthenticatedUser, PERMISSIONS } from "@jokas/shared";

// Nobody approves work they entered or requested themselves, except company-wide
// users and people an administrator has given the "Own Work Approver" role.
// This lifts only that rule: they still need the right to approve in that area.
export function mayApproveOwnWork(user: Pick<AuthenticatedUser, "hasGlobalAccess" | "permissions">): boolean {
  return user.hasGlobalAccess || user.permissions.includes(PERMISSIONS.APPROVE_OWN_WORK);
}

export const OWN_WORK_HINT = "Ask a colleague to approve it, or ask an administrator to give you the Own Work Approver role.";

export function refuseOwnWork(user: AuthenticatedUser, isOwn: boolean, what: string): void {
  if (isOwn && !mayApproveOwnWork(user)) throw new ForbiddenException(`You cannot approve ${what}. ${OWN_WORK_HINT}`);
}
