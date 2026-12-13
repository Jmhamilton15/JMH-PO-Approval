// Server helpers that load what the visibility rules need.
import { prisma } from "./db";
import { canView, type Viewer, type VisiblePo } from "./visibility";

type User = { id: string; roles: { role: string; siteId: string | null; bu: string | null }[] };

export async function viewerFor(u: User): Promise<Viewer> {
  const dels = await prisma.delegation.findMany({
    where: { delegateId: u.id, revokedAt: null },
    include: { delegator: { include: { roles: true } } },
  });
  return {
    id: u.id,
    roles: u.roles.map((r) => ({ userId: u.id, role: r.role, siteId: r.siteId, bu: r.bu })),
    delegations: dels.map((d) => ({
      ...d,
      delegatorRoles: d.delegator.roles.map((r) => ({ userId: d.delegatorId, role: r.role, siteId: r.siteId, bu: r.bu })),
    })),
  };
}

/** Fields a query must include for canView. */
export const VISIBILITY_INCLUDE = {
  site: true,
  steps: { select: { role: true, status: true, actedById: true, onBehalfOfId: true } },
  changeOrders: { select: { requesterId: true } },
} as const;

type Loaded = {
  siteId: string; requesterId: string; confidential: boolean; site: { bu: string }; steps: VisiblePo["steps"]; changeOrders: { requesterId: string }[];
};
export const toVisible = (p: Loaded): VisiblePo => ({
  siteId: p.siteId, siteBu: p.site.bu, requesterId: p.requesterId, confidential: p.confidential, steps: p.steps,
  involvedIds: p.changeOrders.map((c) => c.requesterId),
});

export const visibleTo = <T extends Loaded>(v: Viewer, pos: T[]) => pos.filter((p) => canView(v, toVisible(p)));

/** Ids of POs the viewer may see. Used where only ids are needed (audit, reports, attachments). */
export async function visiblePoIds(v: Viewer): Promise<Set<string>> {
  const pos = await prisma.purchaseOrder.findMany({ select: { id: true, siteId: true, requesterId: true, confidential: true, ...VISIBILITY_INCLUDE } });
  return new Set(visibleTo(v, pos).map((p) => p.id));
}

export async function canViewPo(v: Viewer, poId: string): Promise<boolean> {
  const p = await prisma.purchaseOrder.findUnique({ where: { id: poId }, select: { siteId: true, requesterId: true, confidential: true, ...VISIBILITY_INCLUDE } });
  return !!p && canView(v, toVisible(p));
}

/** For pages: a PO the user can't see behaves as if it doesn't exist. */
export async function userCanViewPo(u: User, poId: string) {
  return canViewPo(await viewerFor(u), poId);
}
