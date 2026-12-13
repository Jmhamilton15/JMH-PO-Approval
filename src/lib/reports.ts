// Audit reports as CSV. Each one answers a question auditors routinely ask for SOX testing.
import { prisma } from "./db";
import { esc } from "./csv";
import { ROLE_LABELS } from "./doa";

const csv = (header: string[], rows: unknown[][]) =>
  [header.map(esc).join(","), ...rows.map((r) => r.map(esc).join(","))].join("\r\n") + "\r\n";
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : "");
const role = (r: string) => ROLE_LABELS[r] ?? r;

export interface Range {
  from?: Date;
  to?: Date;
  /** POs the person running the report may see. Undefined = all (DOA Administrators). */
  poIds?: Set<string>;
}
const inScope = (r: Range) => (r.poIds ? { in: [...r.poIds] } : undefined);
const between = (r: Range) => (r.from || r.to ? { ...(r.from ? { gte: r.from } : {}), ...(r.to ? { lt: r.to } : {}) } : undefined);

/** Every approval decision: who approved what, at which DOA level, when, and on whose behalf. */
export async function approvalHistory(r: Range) {
  const steps = await prisma.approvalStep.findMany({
    where: { actedAt: between(r) ?? { not: null }, poId: inScope(r) },
    orderBy: { actedAt: "asc" },
    include: {
      actedBy: true, onBehalfOf: true,
      po: { include: { site: true, vendor: true, requester: true, doaVersion: true, changeOrders: { include: { requester: true } } } },
    },
  });
  return csv(
    ["acted_at", "req_number", "po_number", "revision", "site", "vendor", "spend_type", "po_total", "routing_amount", "step", "doa_role", "role_limit",
      "decision", "approver", "on_behalf_of", "comment", "requester", "change_requester", "doa_version", "intercompany", "legal", "new_vendor", "possible_split"],
    steps.map((s) => {
      const co = s.revision ? s.po.changeOrders.find((c) => c.revision === s.revision) : null;
      return [
        iso(s.actedAt), s.po.reqNumber, s.po.poNumber, s.revision, s.po.site.code, s.po.vendor.name, s.po.spendType,
        co ? co.newTotal : s.po.total, co ? co.routingAmount : s.po.routingAmount, s.seq, role(s.role), s.limit, s.status,
        s.actedBy?.name, s.onBehalfOf?.name, s.comment, s.po.requester.name, co ? co.requester.name : "", s.po.doaVersion.versionNo,
        s.po.isIntercompany ? "Y" : "N", s.po.isLegal ? "Y" : "N", s.po.newVendor ? "Y" : "N", s.po.splitFlagged ? "Y" : "N",
      ];
    }),
  );
}

/** Current access: every person, every DOA role, how it was granted, and active delegations. */
export async function accessList() {
  const [users, changes, delegations] = await Promise.all([
    prisma.user.findMany({ orderBy: { name: "asc" }, include: { roles: { include: { site: true } } } }),
    prisma.roleChange.findMany({ where: { status: "APPLIED", action: "GRANT" }, include: { proposedBy: true, reviewedBy: true }, orderBy: { reviewedAt: "desc" } }),
    prisma.delegation.findMany({ where: { revokedAt: null, endsOn: { gte: new Date(new Date().toISOString().slice(0, 10)) } }, include: { delegate: true } }),
  ]);
  const rows: unknown[][] = [];
  for (const u of users) {
    const dels = delegations.filter((d) => d.delegatorId === u.id).map((d) => `${d.delegate.name} ${d.startsOn.toISOString().slice(0, 10)} to ${d.endsOn.toISOString().slice(0, 10)}`).join("; ");
    if (!u.roles.length) rows.push([u.name, u.email, u.title, "(requester only)", "", "", "", "", dels]);
    for (const r of u.roles) {
      const grant = changes.find((c) => c.userId === u.id && c.role === r.role && c.siteId === r.siteId && (c.bu ?? null) === (r.bu ?? null));
      rows.push([u.name, u.email, u.title, role(r.role), r.site ? r.site.code : r.bu ? `${r.bu} BU` : "All sites",
        grant ? `${grant.proposedBy.name} / ${grant.reviewedBy?.name}` : "Initial load", grant ? iso(grant.reviewedAt) : "", grant?.reason ?? "", dels]);
    }
  }
  return csv(["name", "email", "title", "doa_role", "site", "granted_by_requester_approver", "granted_at", "grant_reason", "active_delegations_given"], rows);
}

/** Role grants and removals, with requester and approver. */
export async function accessChanges(r: Range) {
  const changes = await prisma.roleChange.findMany({
    where: { proposedAt: between(r) }, orderBy: { proposedAt: "asc" }, include: { user: true, site: true, proposedBy: true, reviewedBy: true },
  });
  return csv(
    ["requested_at", "change", "person", "doa_role", "site", "reason", "requested_by", "status", "reviewed_by", "reviewed_at", "review_comment"],
    changes.map((c) => [iso(c.proposedAt), c.action, c.user.name, role(c.role), c.site?.code ?? (c.bu ? `${c.bu} BU` : "All sites"), c.reason, c.proposedBy.name, c.status, c.reviewedBy?.name, iso(c.reviewedAt), c.reviewComment]),
  );
}

/** DOA versions with maker and checker, and what changed against the previous version. */
export async function doaHistory() {
  const versions = await prisma.doaVersion.findMany({ orderBy: { versionNo: "asc" }, include: { proposedBy: true, reviewedBy: true } });
  const rows: unknown[][] = [];
  let prev: Record<string, unknown> | null = null;
  for (const v of versions) {
    const cfg = v.config as { matrices: Record<string, { role: string; limit: number }[]>; sites: Record<string, unknown> };
    const diffs: string[] = [];
    if (prev) {
      const pm = (prev as typeof cfg).matrices;
      for (const st of Object.keys(cfg.matrices))
        for (const e of cfg.matrices[st]) {
          const o = pm[st]?.find((x) => x.role === e.role);
          if (o && o.limit !== e.limit) diffs.push(`${st} ${role(e.role)} ${o.limit} -> ${e.limit}`);
        }
      if (JSON.stringify((prev as typeof cfg).sites) !== JSON.stringify(cfg.sites)) diffs.push("site settings changed");
    }
    const sc = v.siteChange as { code: string; name: string; bu: string; isNew: boolean } | null;
    if (sc) diffs.unshift(`${sc.isNew ? "new site" : "site update"} ${sc.code} ${sc.name} (${sc.bu} BU)`);
    rows.push([v.versionNo, v.status, v.changeNote, diffs.join("; ") || (prev ? "no limit changes" : "initial version"),
      v.proposedBy.name, iso(v.proposedAt), v.reviewedBy?.name, iso(v.reviewedAt)]);
    if (v.status === "ACTIVE" || v.status === "SUPERSEDED") prev = cfg;
  }
  return csv(["version", "status", "change_note", "changes", "proposed_by", "proposed_at", "reviewed_by", "reviewed_at"], rows);
}

/** Items an auditor will want to look at: delegate approvals, splits, new vendors, change orders, rejections. */
export async function exceptions(r: Range) {
  const [pos, delegated] = await Promise.all([
    prisma.purchaseOrder.findMany({
      where: { id: inScope(r), submittedAt: between(r), OR: [{ splitFlagged: true }, { newVendor: true }, { changeOrders: { some: {} } }, { status: "REJECTED" }] },
      include: { vendor: true, requester: true, changeOrders: { include: { requester: true } } },
      orderBy: { submittedAt: "asc" },
    }),
    prisma.approvalStep.findMany({ where: { onBehalfOfId: { not: null }, actedAt: between(r), poId: inScope(r) }, include: { po: { include: { vendor: true } }, actedBy: true, onBehalfOf: true } }),
  ]);
  const rows: unknown[][] = [];
  for (const p of pos) {
    if (p.splitFlagged) rows.push([iso(p.submittedAt), "Possible split purchase", p.reqNumber, p.poNumber, p.vendor.name, p.total, p.requester.name, p.splitReason]);
    if (p.newVendor) rows.push([iso(p.submittedAt), "New vendor", p.reqNumber, p.poNumber, p.vendor.name, p.total, p.requester.name, ""]);
    if (p.status === "REJECTED") rows.push([iso(p.closedAt), "Rejected", p.reqNumber, p.poNumber, p.vendor.name, p.total, p.requester.name, ""]);
    for (const c of p.changeOrders)
      rows.push([iso(c.submittedAt), `Change order rev ${c.revision} (${c.status})`, p.reqNumber, p.poNumber, p.vendor.name, `${c.oldTotal} -> ${c.newTotal}`, c.requester.name, c.reason]);
  }
  for (const s of delegated)
    rows.push([iso(s.actedAt), "Approved by delegate", s.po.reqNumber, s.po.poNumber, s.po.vendor.name, s.po.total, s.actedBy?.name, `on behalf of ${s.onBehalfOf?.name} (${role(s.role)})`]);
  rows.sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  return csv(["date", "exception", "req_number", "po_number", "vendor", "amount", "person", "detail"], rows);
}

/** The full audit log with hashes, for independent verification of the chain. */
export async function auditLog(r: Range) {
  const all = await prisma.auditEvent.findMany({ where: { at: between(r) }, orderBy: { id: "asc" } });
  // Confidential or other-site PO events are left out for people who can't see those POs.
  // The hashes still chain over the full log, so a filtered export can't be verified on its own.
  const events = all.filter((e) => !r.poIds || e.entity !== "PurchaseOrder" || r.poIds.has(e.entityId));
  return csv(["id", "at", "actor", "entity", "entity_id", "action", "data", "prev_hash", "hash"],
    events.map((e) => [e.id, iso(e.at), e.actor, e.entity, e.entityId, e.action, JSON.stringify(e.data), e.prevHash, e.hash]));
}

/**
 * Direct vs indirect is chosen by the requester, so this lists every PO that was classified as direct
 * at any point (asked for or confirmed), plus any PO whose classification was changed. Reviewers check
 * that the cheaper-to-approve direct route was used only for direct material.
 */
export async function classificationReview(r: Range) {
  const pos = await prisma.purchaseOrder.findMany({
    where: {
      id: inScope(r),
      submittedAt: between(r),
      OR: [{ spendType: "DIRECT" }, { requestedSpendType: "DIRECT" }, { classificationChanged: true }],
    },
    orderBy: { submittedAt: "asc" },
    include: { site: true, vendor: true, requester: true, classificationConfirmedBy: true, lines: { orderBy: { lineNo: "asc" }, take: 1 } },
  });
  const events = await prisma.auditEvent.findMany({
    where: { entity: "PurchaseOrder", action: "RECLASSIFIED", entityId: { in: pos.map((p) => p.id) } },
  });
  return csv(
    ["submitted_at", "req_number", "po_number", "status", "site", "vendor", "gl_account", "cost_center", "project", "first_line", "total",
      "requester", "requested_type", "requested_legal", "final_type", "final_legal", "changed", "confirmed_or_changed_by", "confirmed_at", "change_reason"],
    pos.map((p) => {
      const ev = events.find((e) => e.entityId === p.id);
      return [
        iso(p.submittedAt), p.reqNumber, p.poNumber, p.status, p.site.code, p.vendor.name, p.glAccount, p.costCenter, p.projectCode,
        p.lines[0]?.description, p.total, p.requester.name, p.requestedSpendType, p.requestedLegal ? "Y" : "N", p.spendType, p.isLegal ? "Y" : "N",
        p.classificationChanged ? "Y" : "N", p.classificationConfirmedBy?.name, iso(p.classificationConfirmedAt),
        ev ? (ev.data as { comment?: string }).comment : "",
      ];
    }),
  );
}

export const REPORTS = {
  approvals: { title: "Approval history", fn: approvalHistory, dated: true, about: "Every approval and rejection: PO, DOA role and limit, approver, delegate, comment, DOA version." },
  exceptions: { title: "Exceptions", fn: exceptions, dated: true, about: "Possible splits with reasons, new vendors, change orders, rejections, and approvals made by delegates." },
  access: { title: "User access list", fn: accessList, dated: false, about: "Who holds each DOA role today, how it was granted, and active delegations. Use for quarterly access reviews." },
  "access-changes": { title: "Access changes", fn: accessChanges, dated: true, about: "Every role grant and removal, with requester, approver and reason." },
  classification: { title: "Direct material classification review", fn: classificationReview, dated: true, about: "Every PO classified as direct material, or reclassified, with who chose the type and who confirmed or changed it." },
  doa: { title: "DOA change history", fn: doaHistory, dated: false, about: "Every DOA version with who proposed and approved it, and the limits that changed." },
  audit: { title: "Full audit log", fn: auditLog, dated: true, about: "Every event with its hash chain, so the log can be verified independently." },
} as const;
export type ReportKey = keyof typeof REPORTS;
