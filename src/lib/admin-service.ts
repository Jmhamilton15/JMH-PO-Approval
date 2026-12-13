import { audit } from "./audit";
import { prisma } from "./db";
import { DoaConfig, validateConfig } from "./doa";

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
