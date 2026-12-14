import { audit } from "./audit";
import { prisma } from "./db";
import { BU_ROLES, DoaConfig, OPTIONAL_ROLES, ROLE_LABELS, SITE_ROLES, SiteRules, validateConfig } from "./doa";
import { canEditSiteCodes, CodeKind, diffCodes, parseCodeList } from "./site-codes";

type Actor = { id: string; name: string; roles: { role: string }[] };

const isDoaAdmin = (a: Actor) => a.roles.some((r) => r.role === "DOA_ADMIN");

/** Change control: any change to DOA limits starts as a pending version. */
export interface SiteRecord { code: string; name: string; bu: string; address: string; isNew: boolean }

export async function proposeDoa(actor: Actor, config: DoaConfig, changeNote: string, siteChange?: SiteRecord) {
  if (!isDoaAdmin(actor)) throw new Error("Only a DOA Administrator can propose DOA changes");
  if (!changeNote.trim()) throw new Error("Describe the change and the reason for it");
  const errs = validateConfig(config);
  if (errs.length) throw new Error(errs.join(". "));
  // The extra-review amount is a site setting, not part of the DOA, so it is never stored in a version.
  config = { ...config, sites: Object.fromEntries(Object.entries(config.sites).map(([c, r]) => [c, { optionalRoles: r.optionalRoles, limitOverrides: r.limitOverrides }])) };
  return prisma.$transaction(async (tx) => {
    if (await tx.doaVersion.findFirst({ where: { status: "PENDING" } }))
      throw new Error("A DOA change is already waiting for review. Approve or reject it first.");
    const last = await tx.doaVersion.findFirst({ orderBy: { versionNo: "desc" } });
    const v = await tx.doaVersion.create({
      data: {
        versionNo: (last?.versionNo ?? 0) + 1, status: "PENDING", config: config as object, changeNote: changeNote.trim(), proposedById: actor.id,
        siteChange: siteChange ? (siteChange as object) : undefined,
      },
    });
    await audit(tx, {
      actorId: actor.id, actor: actor.name, entity: "DoaVersion", entityId: v.id, action: siteChange ? "SITE_CHANGE_PROPOSED" : "DOA_PROPOSED",
      data: { versionNo: v.versionNo, changeNote, config, ...(siteChange ? { site: siteChange } : {}) },
    });
    return v;
  });
}

/** Problems with a proposed site record. Pure so it can be unit tested. */
export function siteProblems(site: SiteRecord, existingCodes: string[]): string[] {
  const errs: string[] = [];
  if (!/^[A-Za-z0-9-]{2,10}$/.test(site.code)) errs.push("Site code must be 2 to 10 letters, digits or dashes");
  if (site.isNew && existingCodes.includes(site.code)) errs.push(`Site ${site.code} already exists`);
  if (!site.isNew && !existingCodes.includes(site.code)) errs.push(`Site ${site.code} does not exist`);
  if (!site.name.trim()) errs.push("Site name is required");
  if (!site.bu.trim()) errs.push("Business unit is required");
  return errs;
}

/**
 * Add a site or change one: its record plus its DOA rules (optional roles, stricter local limits).
 * It goes in as a pending DOA version, so a second administrator must approve it before it applies.
 */
export async function proposeSiteChange(actor: Actor, site: SiteRecord, rules: SiteRules, changeNote: string) {
  if (!isDoaAdmin(actor)) throw new Error("Only a DOA Administrator can set up sites");
  const record = { ...site, code: site.code.trim().toUpperCase(), name: site.name.trim(), bu: site.bu.trim(), address: site.address.trim() };
  const codes = (await prisma.site.findMany({ select: { code: true } })).map((x) => x.code);
  const errs = siteProblems(record, codes);
  if (errs.length) throw new Error(errs.join(". "));
  const active = await prisma.doaVersion.findFirstOrThrow({ where: { status: "ACTIVE" } });
  const config = structuredClone(active.config as unknown as DoaConfig);
  config.sites[record.code] = {
    optionalRoles: rules.optionalRoles.filter((r) => OPTIONAL_ROLES.includes(r)),
    limitOverrides: rules.limitOverrides,
  };
  return proposeDoa(actor, config, changeNote, record);
}

/** The reviewer must be a different DOA Administrator from the proposer (maker-checker). */
export async function reviewDoa(actor: Actor, versionId: string, approve: boolean, comment: string) {
  if (!isDoaAdmin(actor)) throw new Error("Only a DOA Administrator can review DOA changes");
  return prisma.$transaction(async (tx) => {
    const v = await tx.doaVersion.findUniqueOrThrow({ where: { id: versionId } });
    if (v.status !== "PENDING") throw new Error("This change is not pending");
    if (v.proposedById === actor.id) throw new Error("You proposed this change, so a different administrator must review it");
    const site = v.siteChange as unknown as SiteRecord | null;
    if (approve) {
      await tx.doaVersion.updateMany({ where: { status: "ACTIVE" }, data: { status: "SUPERSEDED" } });
      if (site) {
        const existing = await tx.site.findUnique({ where: { code: site.code } });
        if (site.isNew && existing) throw new Error(`Site ${site.code} already exists`);
        if (!site.isNew && !existing) throw new Error(`Site ${site.code} no longer exists`);
        const data = { name: site.name, bu: site.bu, address: site.address };
        const saved = existing ? await tx.site.update({ where: { id: existing.id }, data }) : await tx.site.create({ data: { code: site.code, ...data } });
        await audit(tx, {
          actorId: actor.id, actor: actor.name, entity: "Site", entityId: saved.id, action: site.isNew ? "SITE_ADDED" : "SITE_UPDATED",
          data: { ...site, before: existing ? { name: existing.name, bu: existing.bu, address: existing.address } : null, versionNo: v.versionNo, proposedBy: v.proposedById },
        });
      }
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
  bu?: string | null;
  subjectId: string;
  actorId: string;
  alreadyHeld: boolean;
}): string[] {
  const errs: string[] = [];
  if (!(p.role in ROLE_LABELS)) errs.push("Unknown role");
  if (SITE_ROLES.includes(p.role) && !p.siteId) errs.push(`${ROLE_LABELS[p.role]} is a site role, so choose a site`);
  if (!SITE_ROLES.includes(p.role) && p.siteId) errs.push(`${ROLE_LABELS[p.role]} is not a site role, so leave the site blank`);
  if (BU_ROLES.includes(p.role) && !p.bu) errs.push(`${ROLE_LABELS[p.role]} approves for one business unit, so choose the BU`);
  if (!BU_ROLES.includes(p.role) && p.bu) errs.push(`${ROLE_LABELS[p.role]} is not a BU role, so leave the BU blank`);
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
  input: { action: "GRANT" | "REVOKE"; userId: string; role: string; siteId: string | null; bu?: string | null; reason: string },
) {
  if (!isDoaAdmin(actor)) throw new Error("Only a DOA Administrator can request role changes");
  if (!input.reason.trim()) throw new Error("Give a reason for the change");
  return prisma.$transaction(async (tx) => {
    const subject = await tx.user.findUniqueOrThrow({ where: { id: input.userId } });
    const bu = input.bu?.trim() || null;
    const held = await tx.roleAssignment.findFirst({ where: { userId: subject.id, role: input.role, siteId: input.siteId, bu } });
    const errs = roleChangeProblems({ ...input, bu, subjectId: subject.id, actorId: actor.id, alreadyHeld: !!held });
    if (errs.length) throw new Error(errs.join(". "));
    if (await tx.roleChange.findFirst({ where: { userId: subject.id, role: input.role, siteId: input.siteId, bu, status: "PENDING" } }))
      throw new Error("A change for this person and role is already waiting for review");
    const rc = await tx.roleChange.create({
      data: { action: input.action, userId: subject.id, role: input.role, siteId: input.siteId, bu, reason: input.reason.trim(), status: "PENDING", proposedById: actor.id },
    });
    await audit(tx, {
      actorId: actor.id, actor: actor.name, entity: "RoleChange", entityId: rc.id, action: "ROLE_CHANGE_REQUESTED",
      data: { change: input.action, person: subject.name, role: input.role, siteId: input.siteId, bu, reason: input.reason.trim() },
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
      const held = await tx.roleAssignment.findFirst({ where: { userId: rc.userId, role: rc.role, siteId: rc.siteId, bu: rc.bu } });
      if (rc.action === "GRANT" && !held) await tx.roleAssignment.create({ data: { userId: rc.userId, role: rc.role, siteId: rc.siteId, bu: rc.bu } });
      if (rc.action === "REVOKE" && held) await tx.roleAssignment.delete({ where: { id: held.id } });
    }
    await tx.roleChange.update({
      where: { id },
      data: { status: approve ? "APPLIED" : "REJECTED", reviewedById: actor.id, reviewedAt: new Date(), reviewComment: comment.trim() || null },
    });
    await audit(tx, {
      actorId: actor.id, actor: actor.name, entity: "RoleChange", entityId: id, action: approve ? "ROLE_CHANGE_APPLIED" : "ROLE_CHANGE_REJECTED",
      data: { change: rc.action, person: rc.user.name, role: rc.role, siteId: rc.siteId, bu: rc.bu, comment: comment.trim() || null },
    });
  });
}

export async function attestAccessReview(actor: Actor, period: string, note: string) {
  if (!isDoaAdmin(actor)) throw new Error("Only a DOA Administrator can record an access review");
  if (!period.trim() || !note.trim()) throw new Error("Enter the period and the result");
  return prisma.$transaction(async (tx) => {
    const roles = await tx.roleAssignment.findMany({ include: { user: true, site: true }, orderBy: { userId: "asc" } });
    const snapshot = roles.map((r) => ({ person: r.user.name, email: r.user.email, role: r.role, site: r.site?.code ?? null, bu: r.bu }));
    const rev = await tx.accessReview.create({ data: { reviewerId: actor.id, reviewer: actor.name, period: period.trim(), note: note.trim(), snapshot } });
    await audit(tx, { actorId: actor.id, actor: actor.name, entity: "AccessReview", entityId: rev.id, action: "ACCESS_REVIEW_COMPLETED", data: { period: period.trim(), note: note.trim(), roleHolders: snapshot.length } });
  });
}

/**
 * Replaces a site's GL account or cost center list. An empty list turns the field back to free text.
 * Takes effect at once; the audit trail records who changed it, why, and which codes changed.
 */
export async function replaceSiteCodes(
  actor: { id: string; name: string; roles: { role: string; siteId?: string | null }[] },
  siteCode: string, kind: CodeKind, text: string, changeNote: string,
) {
  if (kind !== "GL" && kind !== "CC") throw new Error("Unknown list");
  if (!changeNote.trim()) throw new Error("Say what is changing and why");
  if (changeNote.length > 1000) throw new Error("The reason is too long (1,000 characters at most)");
  const { rows, errors } = parseCodeList(text);
  if (errors.length) throw new Error(errors.slice(0, 5).join(". ") + (errors.length > 5 ? `. And ${errors.length - 5} more problems` : ""));
  return prisma.$transaction(async (tx) => {
    const site = await tx.site.findUnique({ where: { code: siteCode } });
    if (!site) throw new Error(`Site ${siteCode} not found`);
    if (!canEditSiteCodes(actor, site.id)) throw new Error(`Only site ${site.code}'s Site Controller or a DOA Administrator can change its lists`);
    const before = await tx.siteCode.findMany({ where: { siteId: site.id, kind }, select: { code: true, description: true } });
    const diff = diffCodes(before, rows);
    await tx.siteCode.deleteMany({ where: { siteId: site.id, kind } });
    if (rows.length) await tx.siteCode.createMany({ data: rows.map((r) => ({ siteId: site.id, kind, code: r.code, description: r.description })) });
    await audit(tx, {
      actorId: actor.id, actor: actor.name, entity: "Site", entityId: site.id,
      action: kind === "GL" ? "GL_LIST_REPLACED" : "COST_CENTER_LIST_REPLACED",
      data: { site: site.code, before: before.length, after: rows.length, ...diff, note: changeNote.trim() },
    });
    return { count: rows.length, ...diff };
  });
}

/**
 * Sets the amount above which a site's POs also go to its extra reviewer. It only adds a step on top
 * of the DOA, so it saves at once without a second administrator; the audit trail records it.
 * Who the reviewer is stays a role change, which does need a second administrator.
 */
export async function setReviewAmount(actor: Actor, siteCode: string, amount: number | null, changeNote: string) {
  if (!isDoaAdmin(actor)) throw new Error("Only a DOA Administrator can set the extra review amount");
  if (amount !== null && !(Number.isFinite(amount) && amount >= 0 && amount <= 1e10)) throw new Error("Enter an amount of zero or more, or leave it blank to turn extra review off");
  if (!changeNote.trim()) throw new Error("Say what is changing and why");
  if (changeNote.length > 1000) throw new Error("The reason is too long (1,000 characters at most)");
  return prisma.$transaction(async (tx) => {
    const site = await tx.site.findUnique({ where: { code: siteCode } });
    if (!site) throw new Error(`Site ${siteCode} not found`);
    const before = site.reviewAbove === null ? null : Number(site.reviewAbove);
    if (before === amount) throw new Error("Nothing changed");
    await tx.site.update({ where: { id: site.id }, data: { reviewAbove: amount === null ? null : amount.toFixed(2) } });
    await audit(tx, {
      actorId: actor.id, actor: actor.name, entity: "Site", entityId: site.id, action: "REVIEW_AMOUNT_SET",
      data: { site: site.code, before, after: amount, note: changeNote.trim() },
    });
  });
}
