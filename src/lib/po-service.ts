import { Prisma } from "@prisma/client";
import { audit } from "./audit";
import { prisma, Tx } from "./db";
import { computeRoute, DoaConfig, ROLE_LABELS, SpendType, toCents } from "./doa";
import { canAct } from "./sod";
import { attachmentProblems, storeAttachments, UploadFile } from "./attachments";

type Actor = { id: string; name: string };

export async function activeDoa(tx: Tx | typeof prisma = prisma) {
  const v = await tx.doaVersion.findFirst({ where: { status: "ACTIVE" }, orderBy: { versionNo: "desc" } });
  if (!v) throw new Error("No active DOA version");
  return { ...v, config: v.config as unknown as DoaConfig };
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
  glAccountId: string;
  costCenter: string;
  projectCode?: string;
  justification: string;
  fobPoint?: string;
  freightTerms?: string;
  paymentTerms?: string;
  shipVia?: string;
  quoteRef?: string;
  neededBy?: string;
  lines: LineInput[];
}

export function validatePoInput(input: PoInput): string[] {
  const errs: string[] = [];
  if (!input.siteId) errs.push("Site is required");
  if (!input.vendorId) errs.push("Vendor is required");
  if (!input.glAccountId) errs.push("GL account is required");
  if (!input.costCenter?.trim()) errs.push("Cost center is required");
  if (!input.justification?.trim()) errs.push("Business justification is required");
  if (!input.lines.length) errs.push("Add at least one line");
  input.lines.forEach((l, i) => {
    if (!(l.qty > 0)) errs.push(`Line ${i + 1}: quantity must be more than zero`);
    if (!(l.unitPrice >= 0)) errs.push(`Line ${i + 1}: unit price must be zero or more`);
    if (!l.description?.trim()) errs.push(`Line ${i + 1}: description is required`);
    if (!l.uom?.trim()) errs.push(`Line ${i + 1}: unit of measure is required`);
  });
  return errs;
}

/** Line totals are always computed on the server, rounded to cents. */
export const lineExtended = (l: LineInput) => Math.round(l.qty * l.unitPrice * 100) / 100;

export async function submitPo(actor: Actor, input: PoInput, files: UploadFile[] = []) {
  const errs = [...validatePoInput(input), ...attachmentProblems(files)];
  if (errs.length) throw new Error(errs.join(". "));

  return prisma.$transaction(async (tx) => {
    const [site, vendor, gl, doa] = await Promise.all([
      tx.site.findUniqueOrThrow({ where: { id: input.siteId } }),
      tx.vendor.findUniqueOrThrow({ where: { id: input.vendorId } }),
      tx.glAccount.findUniqueOrThrow({ where: { id: input.glAccountId } }),
      activeDoa(tx),
    ]);
    const spendType = gl.spendType as SpendType;
    const projectCode = input.projectCode?.trim() || null;
    const total = toCents(input.lines.reduce((s, l) => s + lineExtended(l), 0)) / 100;

    const related = spendType === "DIRECT" ? await relatedDirectPos(tx, { siteId: site.id, vendorId: vendor.id, projectCode }) : [];
    const routingAmount = toCents(total + related.reduce((s, r) => s + Number(r.total), 0)) / 100;

    const route = computeRoute(doa.config, {
      spendType,
      amount: routingAmount,
      siteCode: site.code,
      isIntercompany: vendor.isIntercompany,
      isLegal: gl.isLegal,
    });
    if (!route.length) throw new Error("The DOA produced no approvers for this PO. Check the DOA settings for this site.");

    const [{ nextval }] = await tx.$queryRaw<{ nextval: bigint }[]>`SELECT nextval('req_seq')`;
    const reqNumber = `REQ-${site.code}-${String(nextval).padStart(5, "0")}`;

    const po = await tx.purchaseOrder.create({
      data: {
        reqNumber,
        siteId: site.id,
        requesterId: actor.id,
        vendorId: vendor.id,
        glAccountId: gl.id,
        spendType,
        isIntercompany: vendor.isIntercompany,
        isLegal: gl.isLegal,
        costCenter: input.costCenter.trim(),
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
        glAccount: gl.number,
        vendor: vendor.number,
        intercompany: vendor.isIntercompany,
        legal: gl.isLegal,
        doaVersion: doa.versionNo,
        route: route.map((s) => s.role),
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
  const po = await tx.purchaseOrder.findUniqueOrThrow({ where: { id: poId }, include: { steps: { orderBy: { seq: "asc" } } } });
  const step = po.steps.find((s) => s.status === "PENDING");
  if (!step || po.status !== "PENDING") return { step: null, decision: { ok: false as const, reason: "Nothing is waiting for approval" } };
  const [assignments, delegations] = await Promise.all([
    tx.roleAssignment.findMany({ where: { role: step.role } }),
    tx.delegation.findMany({ where: { delegateId: userId, revokedAt: null } }),
  ]);
  const priorSignerIds = po.steps
    .filter((s) => s.status === "APPROVED")
    .flatMap((s) => [s.actedById, s.onBehalfOfId])
    .filter((x): x is string => !!x);
  const decision = canAct(
    userId,
    { role: step.role, status: step.status, siteId: po.siteId, requesterId: po.requesterId, priorSignerIds },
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

    // Conditional update guards against two people acting on the same step at once.
    const updated = await tx.approvalStep.updateMany({
      where: { id: step.id, status: "PENDING" },
      data: {
        status: action === "APPROVE" ? "APPROVED" : "REJECTED",
        actedById: actor.id,
        onBehalfOfId: decision.onBehalfOfId,
        actedAt: new Date(),
        comment: comment.trim() || null,
      },
    });
    if (updated.count !== 1) throw new Error("This step was already acted on. Refresh the page.");

    const po = await loadPoForAction(tx, poId);
    let poNumber: string | null = null;
    if (action === "REJECT") {
      await tx.approvalStep.updateMany({ where: { poId, status: "WAITING" }, data: { status: "SKIPPED" } });
      await tx.purchaseOrder.update({ where: { id: poId }, data: { status: "REJECTED", closedAt: new Date() } });
    } else {
      const next = po.steps.find((s) => s.status === "WAITING");
      if (next) {
        await tx.approvalStep.update({ where: { id: next.id }, data: { status: "PENDING" } });
      } else {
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
      action: action === "APPROVE" ? "STEP_APPROVED" : "STEP_REJECTED",
      data: { reqNumber: po.reqNumber, step: step.seq, role: step.role, onBehalfOf: onBehalfName, comment: comment.trim() || null },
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

/** People who could act on a PO's current step right now, for display. */
export async function eligibleApprovers(poId: string) {
  const po = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: poId }, include: { steps: true } });
  const step = po.steps.find((s) => s.status === "PENDING");
  if (!step) return [];
  const holders = await prisma.roleAssignment.findMany({
    where: { role: step.role, OR: [{ siteId: null }, { siteId: po.siteId }] },
    include: { user: true },
  });
  const out: { name: string; via?: string }[] = [];
  const signed = po.steps.flatMap((s) => (s.status === "APPROVED" ? [s.actedById, s.onBehalfOfId] : []));
  for (const h of holders) {
    if (h.userId === po.requesterId || signed.includes(h.userId)) continue;
    out.push({ name: h.user.name });
    const dels = await prisma.delegation.findMany({
      where: { delegatorId: h.userId, revokedAt: null, startsOn: { lte: new Date() }, endsOn: { gte: new Date(new Date().toISOString().slice(0, 10)) } },
      include: { delegate: true },
    });
    for (const d of dels) if (d.delegateId !== po.requesterId) out.push({ name: d.delegate.name, via: h.user.name });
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
    const po = await tx.purchaseOrder.findUniqueOrThrow({ where: { id: poId } });
    if (po.status !== "PENDING") throw new Error("Files can only be added while the PO is pending");
    if (po.requesterId !== actor.id) {
      const { decision } = await decisionFor(actor.id, poId, tx);
      if (!decision.ok) throw new Error("Only the requester or the current approver can add files");
    }
    await storeAttachments(tx, actor, po.id, po.reqNumber, files);
  });
}
