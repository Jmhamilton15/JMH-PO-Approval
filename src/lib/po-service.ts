import { Prisma } from "../generated/prisma/client";
import { audit } from "./audit";
import { prisma, Tx } from "./db";
import { computeRoute, DoaConfig, REVIEWER_ROLE, ROLE_LABELS, RouteStep, SpendType, toCents } from "./doa";
import { appToday, canAct, covers, reviewersLeft } from "./sod";
import { attachmentProblems, storeAttachments, UploadFile } from "./attachments";
import { detectSplit, SPLIT_WINDOW_DAYS, SplitCheck } from "./split";
import { isPureReduction, linesTotal, sameLines, SimpleLine } from "./change";
import { codeLabel, CodeKind, findCode, KIND_LABEL } from "./site-codes";

type Actor = { id: string; name: string };

export async function activeDoa(tx: Tx | typeof prisma = prisma) {
  const v = await tx.doaVersion.findFirst({ where: { status: "ACTIVE" }, orderBy: { versionNo: "desc" } });
  if (!v) throw new Error("No active DOA version");
  const config = structuredClone(v.config as unknown as DoaConfig);
  // The extra-review amount lives on the site, not in the DOA version, so it is laid over the DOA here.
  const sites = await tx.site.findMany({ select: { code: true, reviewAbove: true } });
  for (const s of sites) {
    const rules = (config.sites[s.code] ??= { optionalRoles: [], limitOverrides: {} });
    rules.reviewAbove = s.reviewAbove === null ? undefined : Number(s.reviewAbove);
  }
  return { ...v, config };
}

/**
 * Direct material POs to the same vendor for the same project are assessed as one purchase.
 * Rejected and cancelled POs are left out.
 */
export async function relatedDirectPos(
  tx: Tx | typeof prisma,
  q: { siteId: string; vendorId: string; projectCode: string | null; excludeId?: string },
) {
  if (!q.projectCode) return [];
  return tx.purchaseOrder.findMany({
    where: {
      siteId: q.siteId,
      vendorId: q.vendorId,
      projectCode: { equals: q.projectCode, mode: "insensitive" },
      spendType: "DIRECT",
      status: { in: ["PENDING", "APPROVED"] },
      ...(q.excludeId ? { id: { not: q.excludeId } } : {}),
    },
    select: { id: true, reqNumber: true, poNumber: true, total: true, status: true },
  });
}

export interface LineInput {
  qty: number;
  uom: string;
  partNo?: string;
  description: string;
  unitPrice: number;
}

export interface PoInput {
  siteId: string;
  vendorId: string;
  /** Free text, unless the site has loaded a GL account list (then it must be on the list). */
  glAccount: string;
  /** Chosen by the requester; the first approver confirms or changes it. */
  spendType: string;
  /** Legal services, which also need FT Legal. */
  isLegal?: boolean;
  costCenter: string;
  projectCode?: string;
  justification: string;
  fobPoint?: string;
  freightTerms?: string;
  paymentTerms?: string;
  shipVia?: string;
  quoteRef?: string;
  neededBy?: string;
  /** Requester's explanation when the PO is flagged as a possible split purchase. */
  splitReason?: string;
  /** When vendorId is "NEW": a vendor not yet set up. The PO is flagged as a new-vendor purchase. */
  newVendorName?: string;
  /** "Buy again": the PO this requisition was copied from. */
  copiedFromId?: string;
  /** Hide from the rest of the site: only the requester, approval chain, delegates and DOA Administrators see it. */
  confidential?: boolean;
  lines: LineInput[];
}

/** Thrown when a possible split needs the requester's explanation before submission. */
export class SplitReasonRequired extends Error {
  constructor(public detail: SplitCheck) {
    super("This looks like it could be a split purchase. Explain why these POs are separate.");
  }
}

const MAX_LINES = 100;

export function validatePoInput(input: PoInput): string[] {
  const errs: string[] = [];
  if (!input.siteId) errs.push("Site is required");
  if (!input.vendorId) errs.push("Vendor is required");
  if (input.vendorId === "NEW" && !input.newVendorName?.trim()) errs.push("Enter the new vendor's name");
  if (!input.glAccount?.trim()) errs.push("GL account is required");
  if (input.spendType !== "DIRECT" && input.spendType !== "INDIRECT") errs.push("Choose direct material or indirect");
  if (!input.costCenter?.trim()) errs.push("Cost center is required");
  if (!input.justification?.trim()) errs.push("Business justification is required");
  if (!input.lines.length) errs.push("Add at least one line");
  if (input.lines.length > MAX_LINES) errs.push(`At most ${MAX_LINES} lines per requisition`);
  const tooLong = (v: string | undefined, max: number) => (v?.length ?? 0) > max;
  if (tooLong(input.justification, 4000)) errs.push("Business justification is too long (4,000 characters at most)");
  for (const k of ["glAccount", "costCenter", "projectCode", "fobPoint", "freightTerms", "paymentTerms", "shipVia", "quoteRef", "newVendorName"] as const)
    if (tooLong(input[k], 200)) errs.push(`${k} is too long (200 characters at most)`);
  input.lines.slice(0, MAX_LINES).forEach((l, i) => {
    // Number.isFinite also rejects NaN and Infinity, which would otherwise reach the database.
    if (!(Number.isFinite(l.qty) && l.qty > 0 && l.qty <= 1e9)) errs.push(`Line ${i + 1}: quantity must be more than zero`);
    if (!(Number.isFinite(l.unitPrice) && l.unitPrice >= 0 && l.unitPrice <= 1e10)) errs.push(`Line ${i + 1}: unit price must be zero or more`);
    if (tooLong(l.description, 1000) || tooLong(l.partNo, 100) || tooLong(l.uom, 20)) errs.push(`Line ${i + 1}: text is too long`);
    if (!l.description?.trim()) errs.push(`Line ${i + 1}: description is required`);
    if (!l.uom?.trim()) errs.push(`Line ${i + 1}: unit of measure is required`);
  });
  return errs;
}

/**
 * If the site has a GL account or cost center list, the value must be on it, and is stored as
 * "code description". Sites without a list keep free text.
 */
async function pickFromSiteList(tx: Tx, site: { id: string; code: string }, kind: CodeKind, value: string) {
  const list = await tx.siteCode.findMany({ where: { siteId: site.id, kind }, select: { code: true, description: true } });
  if (!list.length) return value.trim();
  const hit = findCode(list, value);
  if (!hit) throw new Error(`${KIND_LABEL[kind]} "${value.trim()}" is not on site ${site.code}'s list. Pick one from the list.`);
  return codeLabel(hit);
}

/** Reviewers at the site who would add something to this route (see reviewersLeft). */
async function usefulReviewers(tx: Tx, site: { id: string; bu: string }, routeRoles: string[], excludeIds: string[]) {
  const reviewers = await tx.roleAssignment.findMany({ where: { role: REVIEWER_ROLE, siteId: site.id }, select: { userId: true } });
  if (!reviewers.length) return [];
  const others = routeRoles.filter((r) => r !== REVIEWER_ROLE);
  const assignments = await tx.roleAssignment.findMany({ where: { userId: { in: reviewers.map((r) => r.userId) }, role: { in: others } } });
  return reviewersLeft(reviewers.map((r) => r.userId), assignments, others, site.id, site.bu, excludeIds);
}

/**
 * Drops the extra-review step when no reviewer would add anything: nobody holds the role at the site,
 * or every reviewer raised the PO or is already a DOA approver on this route. A PO never waits on a
 * step no one can clear.
 */
async function staffedRoute(tx: Tx, route: RouteStep[], site: { id: string; bu: string }, excludeIds: string[]) {
  if (!route.some((s) => s.role === REVIEWER_ROLE)) return route;
  const left = await usefulReviewers(tx, site, route.map((s) => s.role), excludeIds);
  return left.length ? route : route.filter((s) => s.role !== REVIEWER_ROLE);
}

/**
 * Opens the next step. If it is the extra review and every reviewer has since signed the PO or will
 * sign it later as a DOA approver, the review is skipped (with the reason) and the step after it opens.
 */
async function openNext(
  tx: Tx, actor: Actor,
  po: { id: string; requesterId: string; reqNumber: string; site: { id: string; bu: string }; steps: { id: string; seq: number; role: string; status: string; revision: number; actedById: string | null; onBehalfOfId: string | null }[] },
  revision: number, alsoExclude: string[] = [],
) {
  const waiting = po.steps.filter((s) => s.status === "WAITING" && s.revision === revision).sort((a, b) => a.seq - b.seq);
  const next = waiting[0];
  if (!next) return null;
  if (next.role === REVIEWER_ROLE && waiting.length > 1) {
    const signed = po.steps
      .filter((s) => s.revision === revision && s.status === "APPROVED")
      .flatMap((s) => [s.actedById, s.onBehalfOfId])
      .filter((x): x is string => !!x);
    const left = await usefulReviewers(tx, po.site, waiting.slice(1).map((s) => s.role), [po.requesterId, ...alsoExclude, ...signed]);
    if (!left.length) {
      const reason = "Skipped: the extra reviewer has already signed this PO or is a DOA approver on it";
      await tx.approvalStep.update({ where: { id: next.id }, data: { status: "SKIPPED", comment: reason, actedAt: new Date() } });
      await audit(tx, { actorId: actor.id, actor: actor.name, entity: "PurchaseOrder", entityId: po.id, action: "REVIEW_SKIPPED", data: { reqNumber: po.reqNumber, step: next.seq, revision, reason } });
      await tx.approvalStep.update({ where: { id: waiting[1].id }, data: { status: "PENDING" } });
      return waiting[1];
    }
  }
  await tx.approvalStep.update({ where: { id: next.id }, data: { status: "PENDING" } });
  return next;
}

/** Line totals are always computed on the server, rounded to cents. */
export const lineExtended = (l: LineInput) => Math.round(l.qty * l.unitPrice * 100) / 100;

export async function submitPo(actor: Actor, input: PoInput, files: UploadFile[] = []) {
  const errs = [...validatePoInput(input), ...attachmentProblems(files)];
  if (errs.length) throw new Error(errs.join(". "));

  return prisma.$transaction(async (tx) => {
    // One query at a time: a transaction runs on a single database connection.
    const site = await tx.site.findUniqueOrThrow({ where: { id: input.siteId } });
    const glAccount = await pickFromSiteList(tx, site, "GL", input.glAccount);
    const costCenter = await pickFromSiteList(tx, site, "CC", input.costCenter);
    const vendor = input.vendorId === "NEW"
      ? await tx.vendor.create({ data: { number: `NEW-${Date.now().toString(36).toUpperCase()}`, name: input.newVendorName!.trim(), isNew: true } })
      : await tx.vendor.findUniqueOrThrow({ where: { id: input.vendorId } });
    const doa = await activeDoa(tx);
    const spendType = input.spendType as SpendType;
    const isLegal = !!input.isLegal;
    const projectCode = input.projectCode?.trim() || null;
    const total = toCents(input.lines.reduce((s, l) => s + lineExtended(l), 0)) / 100;

    const related = spendType === "DIRECT" ? await relatedDirectPos(tx, { siteId: site.id, vendorId: vendor.id, projectCode }) : [];
    const routingAmount = toCents(total + related.reduce((s, r) => s + Number(r.total), 0)) / 100;

    const routeInput = { spendType, amount: routingAmount, siteCode: site.code, isIntercompany: vendor.isIntercompany, isLegal };
    const route = await staffedRoute(tx, computeRoute(doa.config, routeInput), site, [actor.id]);

    const recent = await tx.purchaseOrder.findMany({
      where: {
        siteId: site.id,
        vendorId: vendor.id,
        spendType,
        status: { in: ["PENDING", "APPROVED"] },
        submittedAt: { gte: new Date(Date.now() - SPLIT_WINDOW_DAYS * 86_400_000) },
        id: { notIn: related.map((r) => r.id) },
      },
      select: { reqNumber: true, total: true },
    });
    const split = detectSplit(doa.config, routeInput, recent.map((p) => ({ reqNumber: p.reqNumber, total: Number(p.total) })));
    const splitReason = input.splitReason?.trim() || null;
    if (split && !splitReason) throw new SplitReasonRequired(split);
    if (!route.length) throw new Error("The DOA produced no approvers for this PO. Check the DOA settings for this site.");

    const copiedFrom = input.copiedFromId
      ? await tx.purchaseOrder.findUnique({ where: { id: input.copiedFromId }, select: { id: true, reqNumber: true, poNumber: true } })
      : null;
    const [{ nextval }] = await tx.$queryRaw<{ nextval: bigint }[]>`SELECT nextval('req_seq')`;
    const reqNumber = `REQ-${site.code}-${String(nextval).padStart(5, "0")}`;

    const po = await tx.purchaseOrder.create({
      data: {
        reqNumber,
        siteId: site.id,
        requesterId: actor.id,
        vendorId: vendor.id,
        glAccount,
        spendType,
        requestedSpendType: spendType,
        isIntercompany: vendor.isIntercompany,
        isLegal,
        requestedLegal: isLegal,
        costCenter,
        projectCode,
        justification: input.justification.trim(),
        fobPoint: input.fobPoint || null,
        freightTerms: input.freightTerms || null,
        paymentTerms: input.paymentTerms || null,
        shipVia: input.shipVia || null,
        quoteRef: input.quoteRef || null,
        neededBy: input.neededBy ? new Date(input.neededBy) : null,
        total: new Prisma.Decimal(total.toFixed(2)),
        routingAmount: new Prisma.Decimal(routingAmount.toFixed(2)),
        status: "PENDING",
        doaVersionId: doa.id,
        newVendor: vendor.isNew,
        copiedFromId: copiedFrom?.id ?? null,
        confidential: !!input.confidential,
        splitFlagged: !!split,
        splitDetail: split ? (split as object) : undefined,
        splitReason: split ? splitReason : null,
        lines: {
          create: input.lines.map((l, i) => ({
            lineNo: (i + 1) * 10,
            qty: new Prisma.Decimal(l.qty),
            uom: l.uom.trim(),
            partNo: l.partNo?.trim() || null,
            description: l.description.trim(),
            unitPrice: new Prisma.Decimal(l.unitPrice),
            extended: new Prisma.Decimal(lineExtended(l).toFixed(2)),
          })),
        },
        steps: {
          create: route.map((s, i) => ({
            seq: i + 1,
            role: s.role,
            limit: s.limit === null ? null : new Prisma.Decimal(s.limit),
            reason: s.reason,
            status: i === 0 ? "PENDING" : "WAITING",
          })),
        },
      },
    });

    await audit(tx, {
      actorId: actor.id,
      actor: actor.name,
      entity: "PurchaseOrder",
      entityId: po.id,
      action: "SUBMITTED",
      data: {
        reqNumber,
        total,
        routingAmount,
        aggregatedWith: related.map((r) => r.reqNumber),
        spendType,
        glAccount,
        vendor: vendor.number,
        intercompany: vendor.isIntercompany,
        legal: isLegal,
        ...(input.confidential ? { confidential: true } : {}),
        doaVersion: doa.versionNo,
        route: route.map((s) => s.role),
        newVendor: vendor.isNew ? vendor.name : null,
        copiedFrom: copiedFrom ? copiedFrom.poNumber ?? copiedFrom.reqNumber : null,
        possibleSplit: split ? { with: split.others.map((o) => o.reqNumber), combinedAmount: split.combinedAmount, reason: splitReason } : null,
      },
    });
    await storeAttachments(tx, actor, po.id, reqNumber, files);
    return po;
  });
}

async function loadPoForAction(tx: Tx, poId: string) {
  return tx.purchaseOrder.findUniqueOrThrow({
    where: { id: poId },
    include: { steps: { orderBy: { seq: "asc" } }, site: true },
  });
}

export async function decisionFor(userId: string, poId: string, tx: Tx | typeof prisma = prisma) {
  const po = await tx.purchaseOrder.findUniqueOrThrow({ where: { id: poId }, include: { site: true, steps: { orderBy: { seq: "asc" } } } });
  const step = po.steps.find((s) => s.status === "PENDING");
  if (!step) return { step: null, decision: { ok: false as const, reason: "Nothing is waiting for approval" } };
  // For a change order, the person who raised the change is blocked as well as the original requester.
  const co = step.revision > 0 ? await tx.changeOrder.findFirst({ where: { poId, revision: step.revision } }) : null;
  if (co && co.requesterId === userId)
    return { step, decision: { ok: false as const, reason: "You raised this change order, so you cannot approve it" } };
  if (await tx.infoRequest.findFirst({ where: { stepId: step.id, answeredAt: null } }))
    return { step, decision: { ok: false as const, reason: "It is waiting for the requester to answer a question" } };
  // Sequential, because tx may be a transaction (one connection).
  const assignments = await tx.roleAssignment.findMany({ where: { role: step.role } });
  const delegations = await tx.delegation.findMany({ where: { delegateId: userId, revokedAt: null } });
  const priorSignerIds = po.steps
    .filter((s) => s.status === "APPROVED" && s.revision === step.revision)
    .flatMap((s) => [s.actedById, s.onBehalfOfId])
    .filter((x): x is string => !!x);
  const decision = canAct(
    userId,
    { role: step.role, status: step.status, siteId: po.siteId, siteBu: po.site.bu, requesterId: po.requesterId, priorSignerIds },
    assignments,
    delegations,
    new Date(),
  );
  return { step, decision };
}

export async function actOnPo(actor: Actor, poId: string, action: "APPROVE" | "REJECT", comment: string) {
  if (action === "REJECT" && !comment.trim()) throw new Error("A reason is required to reject");
  return prisma.$transaction(async (tx) => {
    const { step, decision } = await decisionFor(actor.id, poId, tx);
    if (!step || !decision.ok) throw new Error(decision.ok ? "Nothing to approve" : decision.reason);
    const review = step.role === REVIEWER_ROLE;
    if (review && action === "REJECT") throw new Error("The extra reviewer can't reject a PO. Send it back for information instead.");

    // Conditional update guards against two people acting on the same step at once.
    const updated = await tx.approvalStep.updateMany({
      where: { id: step.id, status: "PENDING" },
      data: {
        status: review ? "REVIEWED" : action === "APPROVE" ? "APPROVED" : "REJECTED",
        actedById: actor.id,
        onBehalfOfId: decision.onBehalfOfId,
        actedAt: new Date(),
        comment: comment.trim() || null,
      },
    });
    if (updated.count !== 1) throw new Error("This step was already acted on. Refresh the page.");

    const po = await loadPoForAction(tx, poId);
    const confirms = action === "APPROVE" && !review && step.revision === 0 && !po.classificationConfirmedAt;
    if (confirms) {
      await tx.purchaseOrder.update({ where: { id: poId }, data: { classificationConfirmedById: actor.id, classificationConfirmedAt: new Date() } });
    }
    if (step.revision > 0) {
      await finishChangeStep(tx, actor, po, step, action, decision.onBehalfOfId, comment);
      return;
    }
    let poNumber: string | null = null;
    if (action === "REJECT") {
      await tx.approvalStep.updateMany({ where: { poId, status: "WAITING" }, data: { status: "SKIPPED" } });
      await tx.purchaseOrder.update({ where: { id: poId }, data: { status: "REJECTED", closedAt: new Date() } });
    } else {
      const next = await openNext(tx, actor, po, 0);
      if (!next) {
        const [{ nextval }] = await tx.$queryRaw<{ nextval: bigint }[]>`SELECT nextval('po_seq')`;
        poNumber = `PO-${po.site.code}-${String(nextval).padStart(5, "0")}`;
        await tx.purchaseOrder.update({ where: { id: poId }, data: { status: "APPROVED", poNumber, closedAt: new Date() } });
      }
    }

    let onBehalfName: string | null = null;
    if (decision.onBehalfOfId) {
      onBehalfName = (await tx.user.findUnique({ where: { id: decision.onBehalfOfId } }))?.name ?? null;
    }
    await audit(tx, {
      actorId: actor.id,
      actor: actor.name,
      entity: "PurchaseOrder",
      entityId: poId,
      action: review ? "STEP_REVIEWED" : action === "APPROVE" ? "STEP_APPROVED" : "STEP_REJECTED",
      data: {
        reqNumber: po.reqNumber, step: step.seq, role: step.role, onBehalfOf: onBehalfName, comment: comment.trim() || null,
        ...(confirms ? { confirmedClassification: { spendType: po.spendType, legal: po.isLegal } } : {}),
      },
    });
    if (poNumber) {
      await audit(tx, { actorId: actor.id, actor: actor.name, entity: "PurchaseOrder", entityId: poId, action: "PO_APPROVED", data: { reqNumber: po.reqNumber, poNumber } });
    }
  });
}

export async function cancelPo(actor: Actor, poId: string, reason: string) {
  return prisma.$transaction(async (tx) => {
    const po = await loadPoForAction(tx, poId);
    if (po.requesterId !== actor.id) throw new Error("Only the requester can withdraw a PO");
    if (po.status !== "PENDING") throw new Error("Only a PO that is still pending can be withdrawn");
    await tx.approvalStep.updateMany({ where: { poId, status: { in: ["PENDING", "WAITING"] } }, data: { status: "SKIPPED" } });
    await tx.purchaseOrder.update({ where: { id: poId }, data: { status: "CANCELLED", closedAt: new Date() } });
    await audit(tx, { actorId: actor.id, actor: actor.name, entity: "PurchaseOrder", entityId: poId, action: "WITHDRAWN", data: { reqNumber: po.reqNumber, reason } });
  });
}

/** The first approver confirms the requester's direct/indirect and legal choice. Later approvers don't. */
export function needsClassificationCheck(po: { classificationConfirmedAt: Date | null }, step: { revision: number; role: string } | null) {
  // The extra reviewer has no approval authority, so the check waits for the first real approver.
  return !!step && step.revision === 0 && step.role !== REVIEWER_ROLE && !po.classificationConfirmedAt;
}

/**
 * The first approver changes the requester's classification instead of approving. The open route is
 * set aside and the PO re-routes from the start under the other DOA. The change counts as the
 * classification check, so later approvers are not asked again.
 */
export async function reclassifyPo(actor: Actor, poId: string, input: { spendType: string; isLegal: boolean; comment: string }) {
  if (input.spendType !== "DIRECT" && input.spendType !== "INDIRECT") throw new Error("Choose direct material or indirect");
  if (!input.comment.trim()) throw new Error("Say why the classification is changing");
  return prisma.$transaction(async (tx) => {
    const { step, decision } = await decisionFor(actor.id, poId, tx);
    if (!step || !decision.ok) throw new Error(decision.ok ? "Nothing to approve" : decision.reason);
    const po = await tx.purchaseOrder.findUniqueOrThrow({ where: { id: poId }, include: { site: true, steps: true } });
    if (!needsClassificationCheck(po, step)) throw new Error("The classification was already confirmed");
    const spendType = input.spendType as SpendType;
    if (spendType === po.spendType && input.isLegal === po.isLegal) throw new Error("Nothing changed. Approve to confirm the classification as it is.");

    const updated = await tx.approvalStep.updateMany({
      where: { id: step.id, status: "PENDING" },
      data: { status: "SKIPPED", actedById: actor.id, onBehalfOfId: decision.onBehalfOfId, actedAt: new Date(), comment: `Reclassified: ${input.comment.trim()}` },
    });
    if (updated.count !== 1) throw new Error("This step was already acted on. Refresh the page.");
    await tx.approvalStep.updateMany({ where: { poId, revision: 0, status: "WAITING" }, data: { status: "SKIPPED" } });

    const doa = await activeDoa(tx);
    const total = Number(po.total);
    const related = spendType === "DIRECT"
      ? await relatedDirectPos(tx, { siteId: po.siteId, vendorId: po.vendorId, projectCode: po.projectCode, excludeId: po.id })
      : [];
    const routingAmount = toCents(total + related.reduce((sum, r) => sum + Number(r.total), 0)) / 100;
    const route = await staffedRoute(
      tx,
      computeRoute(doa.config, { spendType, amount: routingAmount, siteCode: po.site.code, isIntercompany: po.isIntercompany, isLegal: input.isLegal }),
      po.site,
      [po.requesterId],
    );
    if (!route.length) throw new Error("The DOA produced no approvers for this PO. Check the DOA settings for this site.");
    const start = Math.max(0, ...po.steps.map((x) => x.seq));
    await tx.approvalStep.createMany({
      data: route.map((x, i) => ({
        poId, seq: start + i + 1, revision: 0, role: x.role,
        limit: x.limit === null ? null : new Prisma.Decimal(x.limit),
        reason: `Reclassified as ${spendType === "DIRECT" ? "direct material" : "indirect"}: ${x.reason.charAt(0).toLowerCase()}${x.reason.slice(1)}`,
        status: i === 0 ? "PENDING" : "WAITING",
      })),
    });
    await tx.purchaseOrder.update({
      where: { id: poId },
      data: {
        spendType, isLegal: input.isLegal, doaVersionId: doa.id,
        routingAmount: new Prisma.Decimal(routingAmount.toFixed(2)),
        classificationChanged: true, classificationConfirmedById: actor.id, classificationConfirmedAt: new Date(),
      },
    });
    const onBehalf = decision.onBehalfOfId ? (await tx.user.findUnique({ where: { id: decision.onBehalfOfId } }))?.name ?? null : null;
    await audit(tx, {
      actorId: actor.id, actor: actor.name, entity: "PurchaseOrder", entityId: poId, action: "RECLASSIFIED",
      data: {
        reqNumber: po.reqNumber, step: step.seq, role: step.role, onBehalfOf: onBehalf, comment: input.comment.trim(),
        from: { spendType: po.spendType, legal: po.isLegal }, to: { spendType, legal: input.isLegal },
        routingAmount, aggregatedWith: related.map((r) => r.reqNumber), doaVersion: doa.versionNo, route: route.map((x) => x.role),
      },
    });
  });
}

/** The open question on a PO's current step, if any. */
export async function openInfoRequest(poId: string, tx: Tx | typeof prisma = prisma) {
  return tx.infoRequest.findFirst({ where: { poId, answeredAt: null, step: { status: "PENDING" } }, include: { askedBy: true, step: true } });
}

/** Who answers a question: the requester, or for a change order the person who raised the change. */
async function answererId(tx: Tx | typeof prisma, po: { id: string; requesterId: string }, revision: number) {
  if (!revision) return po.requesterId;
  const co = await tx.changeOrder.findFirst({ where: { poId: po.id, revision } });
  return co?.requesterId ?? po.requesterId;
}

/**
 * The current approver sends the PO back with a question instead of rejecting it. The approval
 * pauses (and reminders stop) until the requester answers; then the same step picks it up again.
 */
export async function requestInfo(actor: Actor, poId: string, question: string) {
  if (!question.trim()) throw new Error("Write the question for the requester");
  return prisma.$transaction(async (tx) => {
    const { step, decision } = await decisionFor(actor.id, poId, tx);
    if (!step || !decision.ok) throw new Error(decision.ok ? "Nothing is waiting for approval" : decision.reason);
    const po = await tx.purchaseOrder.findUniqueOrThrow({ where: { id: poId } });
    const ir = await tx.infoRequest.create({ data: { poId, stepId: step.id, question: question.trim(), askedById: actor.id } });
    const onBehalf = decision.onBehalfOfId ? (await tx.user.findUnique({ where: { id: decision.onBehalfOfId } }))?.name ?? null : null;
    await audit(tx, {
      actorId: actor.id, actor: actor.name, entity: "PurchaseOrder", entityId: poId, action: "INFO_REQUESTED",
      data: { reqNumber: po.reqNumber, poNumber: po.poNumber, revision: step.revision, step: step.seq, role: step.role, onBehalfOf: onBehalf, question: question.trim(), requestId: ir.id },
    });
    return ir;
  });
}

export async function answerInfo(actor: Actor, poId: string, answer: string, files: UploadFile[] = []) {
  if (!answer.trim()) throw new Error("Write your answer");
  const errs = attachmentProblems(files);
  if (errs.length) throw new Error(errs.join(". "));
  return prisma.$transaction(async (tx) => {
    const ir = await openInfoRequest(poId, tx);
    if (!ir) throw new Error("There is no open question on this PO");
    const po = await tx.purchaseOrder.findUniqueOrThrow({ where: { id: poId } });
    if ((await answererId(tx, po, ir.step.revision)) !== actor.id) throw new Error("Only the requester can answer this question");
    await tx.infoRequest.update({ where: { id: ir.id }, data: { answer: answer.trim(), answeredById: actor.id, answeredAt: new Date() } });
    await storeAttachments(tx, actor, po.id, po.reqNumber, files);
    await audit(tx, {
      actorId: actor.id, actor: actor.name, entity: "PurchaseOrder", entityId: poId, action: "INFO_PROVIDED",
      data: { reqNumber: po.reqNumber, poNumber: po.poNumber, step: ir.step.seq, role: ir.step.role, question: ir.question, askedBy: ir.askedBy.name, answer: answer.trim(), files: files.map((f) => f.name) },
    });
  });
}

/** People who could act on a PO's current step right now, for display. */
export async function eligibleApprovers(poId: string) {
  const po = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: poId }, include: { steps: true, site: true } });
  const step = po.steps.find((s) => s.status === "PENDING");
  if (!step) return [];
  const co = step.revision > 0 ? await prisma.changeOrder.findFirst({ where: { poId, revision: step.revision } }) : null;
  const blocked = [po.requesterId, co?.requesterId].filter(Boolean);
  const holders = (await prisma.roleAssignment.findMany({
    where: { role: step.role, OR: [{ siteId: null }, { siteId: po.siteId }] },
    include: { user: true },
  })).filter((h) => covers(h, po.siteId, po.site.bu));
  const out: { name: string; via?: string }[] = [];
  const signed = po.steps.flatMap((s) => (s.status === "APPROVED" && s.revision === step.revision ? [s.actedById, s.onBehalfOfId] : []));
  for (const h of holders) {
    if (blocked.includes(h.userId) || signed.includes(h.userId)) continue;
    out.push({ name: h.user.name });
    const dels = await prisma.delegation.findMany({
      where: { delegatorId: h.userId, revokedAt: null, startsOn: { lte: new Date(appToday()) }, endsOn: { gte: new Date(appToday()) } },
      include: { delegate: true },
    });
    for (const d of dels) if (!blocked.includes(d.delegateId)) out.push({ name: d.delegate.name, via: h.user.name });
  }
  return out;
}

export const roleLabel = (r: string) => ROLE_LABELS[r] ?? r;

/** While a PO is pending, the requester or the approver it is waiting on can add supporting files. */
export async function addAttachments(actor: Actor, poId: string, files: UploadFile[]) {
  if (!files.length) throw new Error("Choose at least one file");
  const errs = attachmentProblems(files);
  if (errs.length) throw new Error(errs.join(". "));
  return prisma.$transaction(async (tx) => {
    const po = await tx.purchaseOrder.findUniqueOrThrow({ where: { id: poId }, include: { steps: { where: { status: "PENDING" } } } });
    if (!po.steps.length) throw new Error("Files can only be added while the PO or a change to it is pending approval");
    const co = po.steps[0].revision > 0 ? await tx.changeOrder.findFirst({ where: { poId, revision: po.steps[0].revision } }) : null;
    if (po.requesterId !== actor.id && co?.requesterId !== actor.id) {
      const { decision } = await decisionFor(actor.id, poId, tx);
      if (!decision.ok) throw new Error("Only the requester or the current approver can add files");
    }
    await storeAttachments(tx, actor, po.id, po.reqNumber, files);
  });
}

type PoForChange = Awaited<ReturnType<typeof loadPoForAction>>;

const toSimple = (l: { qty: unknown; uom: string; partNo: string | null; description: string; unitPrice: unknown }): SimpleLine => ({
  qty: Number(l.qty), uom: l.uom, partNo: l.partNo, description: l.description, unitPrice: Number(l.unitPrice),
});

async function applyChange(tx: Tx, po: { id: string }, revision: number, lines: SimpleLine[], newTotal: number, routingAmount: number) {
  await tx.poLine.deleteMany({ where: { poId: po.id } });
  await tx.poLine.createMany({
    data: lines.map((l, i) => ({
      poId: po.id,
      lineNo: (i + 1) * 10,
      qty: new Prisma.Decimal(l.qty),
      uom: l.uom,
      partNo: l.partNo || null,
      description: l.description,
      unitPrice: new Prisma.Decimal(l.unitPrice),
      extended: new Prisma.Decimal(lineExtended({ ...l, partNo: l.partNo ?? undefined }).toFixed(2)),
    })),
  });
  await tx.purchaseOrder.update({
    where: { id: po.id },
    data: { revision, total: new Prisma.Decimal(newTotal.toFixed(2)), routingAmount: new Prisma.Decimal(routingAmount.toFixed(2)) },
  });
}

async function finishChangeStep(
  tx: Tx, actor: Actor, po: PoForChange, step: { id: string; seq: number; role: string; revision: number },
  action: "APPROVE" | "REJECT", onBehalfOfId: string | null, comment: string,
) {
  const co = await tx.changeOrder.findFirstOrThrow({ where: { poId: po.id, revision: step.revision } });
  const onBehalf = onBehalfOfId ? (await tx.user.findUnique({ where: { id: onBehalfOfId } }))?.name ?? null : null;
  await audit(tx, {
    actorId: actor.id, actor: actor.name, entity: "PurchaseOrder", entityId: po.id,
    action: step.role === REVIEWER_ROLE ? "CHANGE_STEP_REVIEWED" : action === "APPROVE" ? "CHANGE_STEP_APPROVED" : "CHANGE_STEP_REJECTED",
    data: { poNumber: po.poNumber, revision: co.revision, step: step.seq, role: step.role, onBehalfOf: onBehalf, comment: comment.trim() || null },
  });
  if (action === "REJECT") {
    await tx.approvalStep.updateMany({ where: { poId: po.id, revision: co.revision, status: "WAITING" }, data: { status: "SKIPPED" } });
    await tx.changeOrder.update({ where: { id: co.id }, data: { status: "REJECTED", closedAt: new Date() } });
    return;
  }
  if (await openNext(tx, actor, po, co.revision, [co.requesterId])) return;
  await applyChange(tx, po, co.revision, co.proposedLines as unknown as SimpleLine[], Number(co.newTotal), Number(co.routingAmount));
  await tx.changeOrder.update({ where: { id: co.id }, data: { status: "APPROVED", closedAt: new Date() } });
  await audit(tx, {
    actorId: actor.id, actor: actor.name, entity: "PurchaseOrder", entityId: po.id, action: "CHANGE_APPROVED",
    data: { poNumber: po.poNumber, revision: co.revision, oldTotal: Number(co.oldTotal), newTotal: Number(co.newTotal) },
  });
}

export async function canRequestChange(userId: string, po: { requesterId: string; siteId: string; status: string }) {
  if (po.status !== "APPROVED") return false;
  if (po.requesterId === userId) return true;
  return !!(await prisma.roleAssignment.findFirst({ where: { userId, role: "BUYER", siteId: po.siteId } }));
}

/**
 * Change an approved PO. A pure reduction applies at once. Anything else re-routes through the DOA
 * at the new total (plus related project POs for direct material), and the PO keeps its current
 * approved terms until the change is approved.
 */
export async function requestChange(actor: Actor, poId: string, input: { reason: string; lines: LineInput[] }, files: UploadFile[] = []) {
  if (!input.reason.trim()) throw new Error("Give a reason for the change");
  const errs = [
    ...validatePoInput({ siteId: "x", vendorId: "x", glAccount: "x", spendType: "DIRECT", costCenter: "x", justification: "x", lines: input.lines }),
    ...attachmentProblems(files),
  ];
  if (errs.length) throw new Error(errs.join(". "));

  return prisma.$transaction(async (tx) => {
    const po = await tx.purchaseOrder.findUniqueOrThrow({
      where: { id: poId },
      include: { site: true, vendor: true, lines: { orderBy: { lineNo: "asc" } }, steps: true },
    });
    if (!(await canRequestChange(actor.id, po))) throw new Error("Only the requester or a site buyer can change an approved PO");
    if (await tx.changeOrder.findFirst({ where: { poId, status: "PENDING" } })) throw new Error("A change to this PO is already waiting for approval");

    const before = po.lines.map(toSimple);
    const after: SimpleLine[] = input.lines.map((l) => ({ qty: l.qty, uom: l.uom.trim(), partNo: l.partNo?.trim() || null, description: l.description.trim(), unitPrice: l.unitPrice }));
    if (sameLines(before, after)) throw new Error("Nothing changed");

    const oldTotal = Number(po.total);
    const newTotal = linesTotal(after);
    const revision = po.revision + 1;
    const doa = await activeDoa(tx);
    const related = po.spendType === "DIRECT" ? await relatedDirectPos(tx, { siteId: po.siteId, vendorId: po.vendorId, projectCode: po.projectCode, excludeId: po.id }) : [];
    const routingAmount = toCents(newTotal + related.reduce((s, r) => s + Number(r.total), 0)) / 100;
    const reduction = isPureReduction(before, after);

    const co = await tx.changeOrder.create({
      data: {
        poId, revision, reason: input.reason.trim(), status: reduction ? "APPLIED" : "PENDING",
        oldTotal: new Prisma.Decimal(oldTotal.toFixed(2)), newTotal: new Prisma.Decimal(newTotal.toFixed(2)),
        routingAmount: new Prisma.Decimal(routingAmount.toFixed(2)),
        previousLines: before as object[], proposedLines: after as object[],
        requesterId: actor.id, doaVersionId: doa.id, closedAt: reduction ? new Date() : null,
      },
    });

    let route: string[] = [];
    if (reduction) {
      await applyChange(tx, po, revision, after, newTotal, routingAmount);
    } else {
      const steps = await staffedRoute(tx, computeRoute(doa.config, {
        spendType: po.spendType as SpendType, amount: routingAmount, siteCode: po.site.code,
        isIntercompany: po.isIntercompany, isLegal: po.isLegal,
      }), po.site, [po.requesterId, actor.id]);
      const start = Math.max(0, ...po.steps.map((s) => s.seq));
      await tx.approvalStep.createMany({
        data: steps.map((s, i) => ({
          poId, seq: start + i + 1, revision, role: s.role,
          limit: s.limit === null ? null : new Prisma.Decimal(s.limit),
          reason: `Change order: ${s.reason.charAt(0).toLowerCase()}${s.reason.slice(1)}`,
          status: i === 0 ? "PENDING" : "WAITING",
        })),
      });
      route = steps.map((s) => s.role);
    }
    await audit(tx, {
      actorId: actor.id, actor: actor.name, entity: "PurchaseOrder", entityId: poId,
      action: reduction ? "CHANGE_APPLIED_REDUCTION" : "CHANGE_REQUESTED",
      data: { poNumber: po.poNumber, revision, reason: input.reason.trim(), oldTotal, newTotal, routingAmount, doaVersion: doa.versionNo, route },
    });
    await storeAttachments(tx, actor, po.id, po.reqNumber, files);
    return co;
  });
}

export async function withdrawChange(actor: Actor, poId: string) {
  return prisma.$transaction(async (tx) => {
    const co = await tx.changeOrder.findFirst({ where: { poId, status: "PENDING" } });
    if (!co) throw new Error("No change is pending");
    if (co.requesterId !== actor.id) throw new Error("Only the person who raised the change can withdraw it");
    await tx.approvalStep.updateMany({ where: { poId, revision: co.revision, status: { in: ["PENDING", "WAITING"] } }, data: { status: "SKIPPED" } });
    await tx.changeOrder.update({ where: { id: co.id }, data: { status: "WITHDRAWN", closedAt: new Date() } });
    await audit(tx, { actorId: actor.id, actor: actor.name, entity: "PurchaseOrder", entityId: poId, action: "CHANGE_WITHDRAWN", data: { revision: co.revision } });
  });
}
