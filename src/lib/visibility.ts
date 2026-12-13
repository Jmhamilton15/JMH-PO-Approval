// Who can see a PO. Pure so the rules can be unit tested.
//
// Normal PO: the requester, anyone with a role covering the PO's site (site roles at that site,
// BU roles for that site's BU, company-wide roles everywhere), and anyone on its approval chain.
// Confidential PO: only the requester, people on its approval chain (anyone holding a step's role
// for that site, and anyone who signed), their active delegates, and DOA Administrators.
// DOA Administrators see everything so audit and SOX review are never blocked.
import { type ActiveDelegation, type Assignment, covers, delegationActive } from "./sod";

export const ADMIN_ROLE = "DOA_ADMIN";
/** Grants visibility of a site's POs without any approval authority. */
export const MEMBER_ROLE = "SITE_MEMBER";

export interface Viewer {
  id: string;
  roles: Assignment[];
  /** Delegations where this person is the delegate. Their delegators' roles count while active. */
  delegations?: (ActiveDelegation & { delegatorRoles: Assignment[] })[];
}

export interface VisiblePo {
  siteId: string;
  siteBu: string;
  requesterId: string;
  confidential: boolean;
  steps: { role: string; status: string; actedById: string | null; onBehalfOfId?: string | null }[];
  /** Others involved, such as people who requested a change order. */
  involvedIds?: string[];
}

export const isAdmin = (v: Pick<Viewer, "roles">) => v.roles.some((r) => r.role === ADMIN_ROLE);

/** The viewer's own roles plus roles borrowed through an active delegation (not admin rights). */
export function effectiveRoles(v: Viewer, today = new Date()): Assignment[] {
  const borrowed = (v.delegations ?? [])
    .filter((d) => delegationActive(d, today))
    .flatMap((d) => d.delegatorRoles.filter((r) => r.role !== ADMIN_ROLE));
  return [...v.roles, ...borrowed];
}

export function canView(v: Viewer, po: VisiblePo, today = new Date()): boolean {
  if (isAdmin(v) || po.requesterId === v.id || po.involvedIds?.includes(v.id)) return true;
  if (po.steps.some((s) => s.actedById === v.id || s.onBehalfOfId === v.id)) return true;
  const roles = effectiveRoles(v, today).filter((r) => r.role !== ADMIN_ROLE && covers(r, po.siteId, po.siteBu));
  const chainRoles = new Set(po.steps.filter((s) => s.status !== "SKIPPED").map((s) => s.role));
  if (roles.some((r) => chainRoles.has(r.role))) return true;
  return !po.confidential && roles.length > 0;
}
