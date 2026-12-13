import { audit } from "./audit";
import { prisma } from "./db";
import { DoaConfig, ROLE_LABELS, SITE_ROLES, validateConfig } from "./doa";

type Actor = { id: string; name: string; roles: { role: string }[] };

const isDoaAdmin = (a: Actor) => a.roles.some((r) => r.role === "DOA_ADMIN");

/** Change control: any change to DOA limits starts as a pending version. */
export async function proposeDoa(actor: Actor, config: DoaConfig, changeNote: string) {
  if (!isDoaAdmin(actor)) throw new Error("Only a DOA Administrator can propose DOA changes");
  if (!changeNote.trim()) throw new Error("Describe the change and the reason for it");
  const errs = validateConfig(config);
  if (errs.length) throw new Error(errs.join(". "));
  return prisma.$transaction(async (tx) => {
    if (await tx.doaVersion.findFirst({ where: { status: "PENDING" } }))
      throw new Error("A DOA change is already waiting for review. Approve or reject it first.");
    const last = await tx.doaVersion.findFirst({ orderBy: { versionNo: "desc" } });
    const v = await tx.doaVersion.create({
      data: { versionNo: (last?.versionNo ?? 0) + 1, status: "PENDING", config: config as object, changeNote: changeNote.trim(), proposedById: actor.id },
    });
    await audit(tx, { actorId: actor.id, actor: actor.name, entity: "DoaVersion", entityId: v.id, action: "DOA_PROPOSED", data: { versionNo: v.versionNo, changeNote, config } });
    return v;
  });
}

/** The reviewer must be a different DOA Administrator from the proposer (maker-checker). */
export async function reviewDoa(actor: Actor, versionId: string, approve: boolean, comment: string) {
  if (!isDoaAdmin(actor)) throw new Error("Only a DOA Administrator can review DOA changes");
  return prisma.$transaction(async (tx) => {
    const v = await tx.doaVersion.findUniqueOrThrow({ where: { id: versionId } });
    if (v.status !== "PENDING") throw new Error("This change is not pending");
    if (v.proposedById === actor.id) throw new Error("You proposed this change, so a different administrator must review it");
    if (approve) {
      await tx.doaVersion.updateMany({ where: { status: "ACTIVE" }, data: { status: "SUPERSEDED" } });
    }
    await tx.doaVersion.update({
      where: { id: v.id },
      data: { status: approve ? "ACTIVE" : "REJECTED", reviewedById: actor.id, reviewedAt: new Date() },
    });
    await audit(tx, {
      actorId: actor.id,
      actor: actor.name,
      entity: "DoaVersion",
      entityId: v.id,
      action: approve ? "DOA_ACTIVATED" : "DOA_REJECTED",
      data: { versionNo: v.versionNo, comment },
    });
  });
}

export async function createDelegation(
  actor: { id: string; name: string },
  input: { delegateId: string; startsOn: string; endsOn: string; reason: string },
) {
  if (!input.delegateId) throw new Error("Choose a delegate");
  if (input.delegateId === actor.id) throw new Error("You cannot delegate to yourself");
  if (!input.startsOn || !input.endsOn || input.endsOn < input.startsOn) throw new Error("Enter a valid date range");
  if (!input.reason.trim()) throw new Error("Give a reason (e.g. business travel, leave)");
  return prisma.$transaction(async (tx) => {
    const delegate = await tx.user.findUniqueOrThrow({ where: { id: input.delegateId } });
    const d = await tx.delegation.create({
      data: {
        delegatorId: actor.id,
        delegateId: delegate.id,
        startsOn: new Date(input.startsOn),
        endsOn: new Date(input.endsOn),
        reason: input.reason.trim(),
      },
    });
    await audit(tx, {
      actorId: actor.id,
      actor: actor.name,
      entity: "Delegation",
      entityId: d.id,
      action: "DELEGATION_CREATED",
      data: { delegate: delegate.name, startsOn: input.startsOn, endsOn: input.endsOn, reason: input.reason.trim() },
    });
  });
}

export async function revokeDelegation(actor: { id: string; name: string }, id: string) {
  return prisma.$transaction(async (tx) => {
    const d = await tx.delegation.findUniqueOrThrow({ where: { id } });
    if (d.delegatorId !== actor.id) throw new Error("Only the person who gave a delegation can revoke it");
    if (d.revokedAt) return;
    await tx.delegation.update({ where: { id }, data: { revokedAt: new Date() } });
    await audit(tx, { actorId: actor.id, actor: actor.name, entity: "Delegation", entityId: id, action: "DELEGATION_REVOKED", data: {} });
  });
}

/** Rules for a role change request. Pure so they can be unit tested. */
export function roleChangeProblems(p: {
  action: string;
  role: string;
  siteId: string | null;
  subjectId: string;
  actorId: string;
  alreadyHeld: boolean;
}): string[] {
  const errs: string[] = [];
  if (!(p.role in ROLE_LABELS)) errs.push("Unknown role");
  if (SITE_ROLES.includes(p.role) && !p.siteId) errs.push(`${ROLE_LABELS[p.role]} is a site role, so choose a site`);
  if (!SITE_ROLES.includes(p.role) && p.siteId) errs.push(`${ROLE_LABELS[p.role]} covers every site, so leave the site blank`);
  if (p.subjectId === p.actorId) errs.push("You cannot request a change to your own access");
  if (p.action === "GRANT" && p.alreadyHeld) errs.push("This person already holds that role");
  if (p.action === "REVOKE" && !p.alreadyHeld) errs.push("This person does not hold that role");
  return errs;
}

export async function addPerson(actor: Actor, input: { name: string; email: string; title: string }) {
  if (!isDoaAdmin(actor)) throw new Error("Only a DOA Administrator can add people");
  if (!input.name.trim() || !input.email.trim()) throw new Error("Name and e-mail are required");
  return prisma.$transaction(async (tx) => {
    const u = await tx.user.create({ data: { name: input.name.trim(), email: input.email.trim().toLowerCase(), title: input.title.trim() } });
    await audit(tx, { actorId: actor.id, actor: actor.name, entity: "User", entityId: u.id, action: "USER_ADDED", data: { name: u.name, email: u.email, title: u.title } });
  });
}

export async function requestRoleChange(
  actor: Actor,
  input: { action: "GRANT" | "REVOKE"; userId: string; role: string; siteId: string | null; reason: string },
) {
  if (!isDoaAdmin(actor)) throw new Error("Only a DOA Administrator can request role changes");
  if (!input.reason.trim()) throw new Error("Give a reason for the change");
  return prisma.$transaction(async (tx) => {
    const subject = await tx.user.findUniqueOrThrow({ where: { id: input.userId } });
    const held = await tx.roleAssignment.findFirst({ where: { userId: subject.id, role: input.role, siteId: input.siteId } });
    const errs = roleChangeProblems({ ...input, subjectId: subject.id, actorId: actor.id, alreadyHeld: !!held });
    if (errs.length) throw new Error(errs.join(". "));
    if (await tx.roleChange.findFirst({ where: { userId: subject.id, role: input.role, siteId: input.siteId, status: "PENDING" } }))
      throw new Error("A change for this person and role is already waiting for review");
    const rc = await tx.roleChange.create({
      data: { action: input.action, userId: subject.id, role: input.role, siteId: input.siteId, reason: input.reason.trim(), status: "PENDING", proposedById: actor.id },
    });
    await audit(tx, {
      actorId: actor.id, actor: actor.name, entity: "RoleChange", entityId: rc.id, action: "ROLE_CHANGE_REQUESTED",
      data: { change: input.action, person: subject.name, role: input.role, siteId: input.siteId, reason: input.reason.trim() },
    });
  });
}

export async function reviewRoleChange(actor: Actor, id: string, approve: boolean, comment: string) {
  if (!isDoaAdmin(actor)) throw new Error("Only a DOA Administrator can review role changes");
  return prisma.$transaction(async (tx) => {
    const rc = await tx.roleChange.findUniqueOrThrow({ where: { id }, include: { user: true } });
    if (rc.status !== "PENDING") throw new Error("This change is not pending");
    if (rc.proposedById === actor.id) throw new Error("You requested this change, so a different administrator must review it");
    if (rc.userId === actor.id) throw new Error("You cannot approve a change to your own access");
    if (approve) {
      const held = await tx.roleAssignment.findFirst({ where: { userId: rc.userId, role: rc.role, siteId: rc.siteId } });
      if (rc.action === "GRANT" && !held) await tx.roleAssignment.create({ data: { userId: rc.userId, role: rc.role, siteId: rc.siteId } });
      if (rc.action === "REVOKE" && held) await tx.roleAssignment.delete({ where: { id: held.id } });
    }
    await tx.roleChange.update({
      where: { id },
      data: { status: approve ? "APPLIED" : "REJECTED", reviewedById: actor.id, reviewedAt: new Date(), reviewComment: comment.trim() || null },
    });
    await audit(tx, {
      actorId: actor.id, actor: actor.name, entity: "RoleChange", entityId: id, action: approve ? "ROLE_CHANGE_APPLIED" : "ROLE_CHANGE_REJECTED",
      data: { change: rc.action, person: rc.user.name, role: rc.role, siteId: rc.siteId, comment: comment.trim() || null },
    });
  });
}

export async function attestAccessReview(actor: Actor, period: string, note: string) {
  if (!isDoaAdmin(actor)) throw new Error("Only a DOA Administrator can record an access review");
  if (!period.trim() || !note.trim()) throw new Error("Enter the period and the result");
  return prisma.$transaction(async (tx) => {
    const roles = await tx.roleAssignment.findMany({ include: { user: true, site: true }, orderBy: { userId: "asc" } });
    const snapshot = roles.map((r) => ({ person: r.user.name, email: r.user.email, role: r.role, site: r.site?.code ?? null }));
    const rev = await tx.accessReview.create({ data: { reviewerId: actor.id, reviewer: actor.name, period: period.trim(), note: note.trim(), snapshot } });
    await audit(tx, { actorId: actor.id, actor: actor.name, entity: "AccessReview", entityId: rev.id, action: "ACCESS_REVIEW_COMPLETED", data: { period: period.trim(), note: note.trim(), roleHolders: snapshot.length } });
  });
}
