import { audit } from "./audit";
import { prisma } from "./db";

type Actor = { id: string; name: string; roles: { role: string; siteId?: string | null }[] };

export const VENDOR_APPROVER_ROLE = "VENDOR_MASTER";
export const canReviewVendors = (a: Actor) => a.roles.some((r) => r.role === VENDOR_APPROVER_ROLE);
export const canRequestVendors = (a: Actor) =>
  a.roles.some((r) => ["BUYER", "LOCAL_PURCHASING_MGR", "SITE_PURCHASING_MGR", VENDOR_APPROVER_ROLE].includes(r.role));

/** Rules for reviewing a vendor request. Pure so it can be unit tested. */
export function vendorReviewProblems(v: { status: string; requestedById: string | null }, actorId: string, isReviewer: boolean): string[] {
  const errs: string[] = [];
  if (!isReviewer) errs.push("Only the Vendor Master role can approve vendors");
  if (v.status !== "PENDING") errs.push("This vendor is not waiting for approval");
  if (v.requestedById === actorId) errs.push("You requested this vendor, so someone else must approve it");
  return errs;
}

export async function requestVendor(
  actor: Actor,
  input: { number: string; name: string; isIntercompany: boolean; address: string; taxId: string; reason: string },
) {
  if (!canRequestVendors(actor)) throw new Error("Only purchasing roles can request a new vendor");
  if (!input.number.trim() || !input.name.trim()) throw new Error("Vendor number and name are required");
  if (!input.reason.trim()) throw new Error("Say why this vendor is needed");
  return prisma.$transaction(async (tx) => {
    if (await tx.vendor.findUnique({ where: { number: input.number.trim() } })) throw new Error("That vendor number already exists");
    const dup = await tx.vendor.findFirst({ where: { name: { equals: input.name.trim(), mode: "insensitive" } } });
    const v = await tx.vendor.create({
      data: {
        number: input.number.trim(), name: input.name.trim(), isIntercompany: input.isIntercompany,
        address: input.address.trim() || null, taxId: input.taxId.trim() || null, requestReason: input.reason.trim(),
        status: "PENDING", requestedById: actor.id, requestedAt: new Date(),
      },
    });
    await audit(tx, {
      actorId: actor.id, actor: actor.name, entity: "Vendor", entityId: v.id, action: "VENDOR_REQUESTED",
      data: { number: v.number, name: v.name, intercompany: v.isIntercompany, reason: input.reason.trim(), possibleDuplicateOf: dup?.number ?? null },
    });
  });
}

export async function reviewVendor(actor: Actor, id: string, approve: boolean, note: string) {
  return prisma.$transaction(async (tx) => {
    const v = await tx.vendor.findUniqueOrThrow({ where: { id } });
    const errs = vendorReviewProblems(v, actor.id, canReviewVendors(actor));
    if (errs.length) throw new Error(errs.join(". "));
    if (!approve && !note.trim()) throw new Error("Give a reason to reject");
    await tx.vendor.update({
      where: { id },
      data: { status: approve ? "APPROVED" : "REJECTED", reviewedById: actor.id, reviewedAt: new Date(), statusNote: note.trim() || null },
    });
    await audit(tx, {
      actorId: actor.id, actor: actor.name, entity: "Vendor", entityId: id, action: approve ? "VENDOR_APPROVED" : "VENDOR_REJECTED",
      data: { number: v.number, name: v.name, note: note.trim() || null },
    });
  });
}

/** Blocking takes effect at once (it only reduces risk). Open POs keep their approval; new POs can't use the vendor. */
export async function blockVendor(actor: Actor, id: string, reason: string) {
  if (!canReviewVendors(actor)) throw new Error("Only the Vendor Master role can block vendors");
  if (!reason.trim()) throw new Error("Give a reason to block");
  return prisma.$transaction(async (tx) => {
    const v = await tx.vendor.findUniqueOrThrow({ where: { id } });
    if (v.status !== "APPROVED") throw new Error("Only an approved vendor can be blocked");
    await tx.vendor.update({ where: { id }, data: { status: "BLOCKED", statusNote: reason.trim(), reviewedById: actor.id, reviewedAt: new Date() } });
    await audit(tx, { actorId: actor.id, actor: actor.name, entity: "Vendor", entityId: id, action: "VENDOR_BLOCKED", data: { number: v.number, name: v.name, reason: reason.trim() } });
  });
}

/** Unblocking goes back through approval by someone other than the person asking. */
export async function requestReactivation(actor: Actor, id: string, reason: string) {
  if (!canRequestVendors(actor)) throw new Error("Only purchasing roles can request reactivation");
  if (!reason.trim()) throw new Error("Say why the vendor should be reactivated");
  return prisma.$transaction(async (tx) => {
    const v = await tx.vendor.findUniqueOrThrow({ where: { id } });
    if (!["BLOCKED", "REJECTED"].includes(v.status)) throw new Error("Only a blocked or rejected vendor can be reactivated");
    await tx.vendor.update({ where: { id }, data: { status: "PENDING", requestReason: reason.trim(), requestedById: actor.id, requestedAt: new Date(), reviewedById: null, reviewedAt: null, statusNote: null } });
    await audit(tx, { actorId: actor.id, actor: actor.name, entity: "Vendor", entityId: id, action: "VENDOR_REACTIVATION_REQUESTED", data: { number: v.number, reason: reason.trim() } });
  });
}
