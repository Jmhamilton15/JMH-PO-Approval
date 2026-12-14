// Email notifications. Every message is written to the Notification outbox first, then sent through
// Resend when RESEND_API_KEY is set. EMAIL_REDIRECT_TO sends every email to one address instead of the
// real recipient (for demos with made-up users); the intended recipient is shown in the email.
import { businessDaysBetween } from "./business-days";
import { appToday, covers } from "./sod";
import { prisma } from "./db";
import { REVIEWER_ROLE, ROLE_LABELS } from "./doa";
import { DEMO_SLOT, demoBanner, renderEmailHtml } from "./email-html";

export const REMIND_AFTER_DAYS = Number(process.env.REMIND_AFTER_DAYS ?? 2);
export const ESCALATE_AFTER_DAYS = Number(process.env.ESCALATE_AFTER_DAYS ?? 5);

const appUrl = () => (process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || "http://localhost:3000").replace(/\/$/, "");
const money = (n: unknown) => Number(n).toLocaleString("en-US", { style: "currency", currency: "USD" });
const role = (r: string) => ROLE_LABELS[r] ?? r;

interface Recipient { id: string | null; name: string; email: string }
interface Draft {
  kind: string; poId: string; stepId?: string; subject: string; lines: string[];
  /** PO summary for the HTML email's table. */
  facts?: [string, string][];
  /** The one-line plain-text summary; left out of the HTML when facts are shown. */
  summary?: string;
}

type PoForFacts = {
  reqNumber: string; poNumber: string | null; total: unknown; spendType: string; isLegal: boolean;
  vendor: { name: string }; requester: { name: string }; site: { code: string; name: string };
};
const poFacts = (po: PoForFacts, amount?: unknown): [string, string][] => [
  po.poNumber ? ["PO", `${po.poNumber} (${po.reqNumber})`] : ["Requisition", po.reqNumber],
  ["Vendor", po.vendor.name],
  ["Amount", money(amount ?? po.total)],
  ["Type", `${po.spendType === "DIRECT" ? "Direct material" : "Indirect"}${po.isLegal ? " (legal)" : ""}`],
  ["Site", `${po.site.code} ${po.site.name}`],
  ["Requested by", po.requester.name],
];

async function queue(to: Recipient[], d: Draft) {
  const seen = new Set<string>();
  const link = `${appUrl()}/po/${d.poId}`;
  for (const r of to) {
    if (!r.email || seen.has(r.email)) continue;
    seen.add(r.email);
    await prisma.notification.create({
      data: {
        kind: d.kind, poId: d.poId, stepId: d.stepId ?? null, toUserId: r.id, toName: r.name, toEmail: r.email,
        subject: d.subject, body: [`Hi ${r.name.split(" ")[0]},`, "", ...d.lines, "", `Open the PO: ${link}`].join("\n"),
        html: renderEmailHtml({
          kind: d.kind, subject: d.subject, firstName: r.name.split(" ")[0], link, appUrl: appUrl(), facts: d.facts,
          lines: d.facts && d.summary ? d.lines.filter((l) => l !== d.summary) : d.lines,
        }),
      },
    });
  }
}

/** People who can act on the PO's current step now, including active delegates. */
export async function currentApprovers(poId: string): Promise<(Recipient & { via?: string })[]> {
  const po = await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: poId }, include: { steps: true, changeOrders: true, site: true } });
  const step = po.steps.find((s) => s.status === "PENDING");
  if (!step) return [];
  const co = step.revision ? po.changeOrders.find((c) => c.revision === step.revision) : null;
  const blocked = new Set([po.requesterId, co?.requesterId].filter(Boolean) as string[]);
  for (const s of po.steps) if (s.status === "APPROVED" && s.revision === step.revision) [s.actedById, s.onBehalfOfId].forEach((x) => x && blocked.add(x));
  const holders = (await prisma.roleAssignment.findMany({ where: { role: step.role, OR: [{ siteId: null }, { siteId: po.siteId }] }, include: { user: true } }))
    .filter((h) => covers(h, po.siteId, po.site.bu));
  const today = new Date(appToday());
  const out: (Recipient & { via?: string })[] = [];
  for (const h of holders) {
    if (blocked.has(h.userId)) continue;
    out.push({ id: h.userId, name: h.user.name, email: h.user.email });
    const dels = await prisma.delegation.findMany({
      where: { delegatorId: h.userId, revokedAt: null, startsOn: { lte: today }, endsOn: { gte: today } },
      include: { delegate: true },
    });
    for (const d of dels) if (!blocked.has(d.delegateId)) out.push({ id: d.delegateId, name: d.delegate.name, email: d.delegate.email, via: h.user.name });
  }
  return out;
}

// Events that follow another action in the same step and need no email of their own.
const SKIP = new Set(["ATTACHMENT_ADDED", "REVIEW_SKIPPED"]);

/** Queues the emails that follow from the latest action on a PO, then sends them. */
export async function notifyLatest(poId: string) {
  const ev = await prisma.auditEvent.findFirst({ where: { entity: "PurchaseOrder", entityId: poId, action: { notIn: [...SKIP] } }, orderBy: { id: "desc" } });
  if (!ev) return;
  const po = await prisma.purchaseOrder.findUniqueOrThrow({
    where: { id: poId },
    include: { requester: true, vendor: true, site: true, steps: { orderBy: { seq: "asc" }, include: { actedBy: true } }, changeOrders: { include: { requester: true }, orderBy: { revision: "desc" } } },
  });
  const data = (ev.data ?? {}) as Record<string, unknown>;
  const ref = po.poNumber ? `${po.poNumber} (${po.reqNumber})` : po.reqNumber;
  const summary = `${ref}: ${po.vendor.name}, ${money(po.total)}, raised by ${po.requester.name}`;
  const requester: Recipient = { id: po.requesterId, name: po.requester.name, email: po.requester.email };
  const latestCo = po.changeOrders[0];
  const coRequester: Recipient | null = latestCo ? { id: latestCo.requesterId, name: latestCo.requester.name, email: latestCo.requester.email } : null;
  const pending = po.steps.find((s) => s.status === "PENDING");
  const coPending = pending && pending.revision > 0 && latestCo?.revision === pending.revision;
  const facts = poFacts(po, coPending ? latestCo.newTotal : undefined);
  const q = (to: Recipient[], d: Draft) => queue(to, { ...d, facts, summary });

  switch (ev.action) {
    case "SUBMITTED":
    case "STEP_APPROVED":
    case "STEP_REVIEWED":
    case "CHANGE_REQUESTED":
    case "CHANGE_STEP_APPROVED":
    case "CHANGE_STEP_REVIEWED":
    case "RECLASSIFIED": {
      if (ev.action === "RECLASSIFIED") {
        const to = (data.to ?? {}) as { spendType?: string; legal?: boolean };
        await q([requester], {
          kind: "RECLASSIFIED", poId, subject: `Reclassified: ${ref}`,
          lines: [`${ev.actor} changed your requisition to ${to.spendType === "DIRECT" ? "direct material" : "indirect"}${to.legal ? " (legal)" : ""}. It now follows that approval route.`, `Reason: ${data.comment ?? ""}`, summary],
        });
      }
      if (!pending) break;
      const isChange = pending.revision > 0;
      const review = pending.role === REVIEWER_ROLE;
      const approvers = await currentApprovers(poId);
      for (const a of approvers)
        await q([a], {
          kind: review ? "REVIEW_NEEDED" : "APPROVAL_NEEDED", poId, stepId: pending.id,
          subject: `${review ? "Review" : "Approval"} needed: ${isChange ? "change to " : ""}${ref} (${money(isChange ? latestCo.newTotal : po.total)})`,
          lines: [
            review
              ? `${isChange ? `A change order (rev ${pending.revision}) is` : "A purchase requisition is"} waiting on your review as the site's extra reviewer${a.via ? ` (on behalf of ${a.via})` : ""}. Pass it on, or send it back with a question. You can't approve or reject it.`
              : `${isChange ? `A change order (rev ${pending.revision}) needs` : "A purchase requisition needs"} your approval as ${role(pending.role)}${a.via ? ` on behalf of ${a.via}` : ""}.`,
            summary,
            isChange ? `Change: ${money(latestCo.oldTotal)} to ${money(latestCo.newTotal)}. Reason: ${latestCo.reason}` : `Justification: ${po.justification}`,
            ...(!isChange && !review && !po.classificationConfirmedAt
              ? [`The requester classified this as ${po.spendType === "DIRECT" ? "direct material" : "indirect"}${po.isLegal ? " (legal)" : ""}. As first approver, please confirm or correct that.`]
              : []),
            ...(po.splitFlagged ? ["Flagged as a possible split purchase. Check the requester's explanation."] : []),
            ...(po.newVendor ? ["Flagged as a new vendor that is not yet set up."] : []),
          ],
        });
      break;
    }
    case "INFO_REQUESTED": {
      const to = latestCo && pending && pending.revision === latestCo.revision ? coRequester! : requester;
      await q([to], {
        kind: "INFO_REQUESTED", poId, stepId: pending?.id,
        subject: `Question on ${ref} from ${ev.actor}`,
        lines: [`${ev.actor} needs more information before approving. Approval is paused until you answer in the app.`, `Question: ${data.question ?? ""}`, summary],
      });
      break;
    }
    case "INFO_PROVIDED": {
      if (!pending) break;
      for (const a of await currentApprovers(poId))
        await q([a], {
          kind: "INFO_PROVIDED", poId, stepId: pending.id,
          subject: `Answer received: ${ref} is back with you`,
          lines: [`${ev.actor} answered the question on this PO, and it is waiting on your approval again as ${role(pending.role)}.`, `Question: ${data.question ?? ""}`, `Answer: ${data.answer ?? ""}`, summary],
        });
      break;
    }
    case "PO_APPROVED":
      await q([requester], { kind: "APPROVED", poId, subject: `Approved: ${ref}`, lines: [`Your requisition is fully approved and has PO number ${po.poNumber}.`, summary] });
      break;
    case "STEP_REJECTED": {
      const s = po.steps.find((x) => x.status === "REJECTED");
      await q([requester], { kind: "REJECTED", poId, subject: `Rejected: ${ref}`, lines: [`${s?.actedBy?.name} (${role(s?.role ?? "")}) rejected your requisition.`, `Reason: ${s?.comment ?? ""}`, summary] });
      break;
    }
    case "CHANGE_APPROVED":
      await q([requester, coRequester!], { kind: "CHANGE_APPROVED", poId, subject: `Change approved: ${ref} rev ${data.revision}`, lines: [`The change to ${money(data.oldTotal)} → ${money(data.newTotal)} is approved.`, summary] });
      break;
    case "CHANGE_STEP_REJECTED":
      await q([requester, coRequester!], { kind: "CHANGE_REJECTED", poId, subject: `Change rejected: ${ref} rev ${data.revision}`, lines: [`The change order was rejected. The PO stays at its approved terms.`, `Reason: ${data.comment ?? ""}`, summary] });
      break;
    case "CHANGE_APPLIED_REDUCTION": {
      // Tell whoever gave the final approval on the terms that were just reduced.
      const prevRev = Number(data.revision) - 1;
      const finals = po.steps.filter((s) => s.status === "APPROVED" && s.revision <= prevRev).sort((a, b) => b.seq - a.seq);
      const last = finals[0];
      if (last?.actedBy)
        await q([{ id: last.actedBy.id, name: last.actedBy.name, email: last.actedBy.email }], {
          kind: "REDUCTION", poId,
          subject: `For information: ${ref} reduced to ${money(data.newTotal)}`,
          lines: [`You gave the final approval on this PO. It has been reduced from ${money(data.oldTotal)} to ${money(data.newTotal)} by ${ev.actor}. No action is needed.`, `Reason: ${data.reason ?? ""}`, summary],
        });
      break;
    }
  }
  await dispatch();
}

/** Daily job: reminders after REMIND_AFTER_DAYS business days, escalation once after ESCALATE_AFTER_DAYS. */
export async function runReminders(now = new Date()) {
  const steps = await prisma.approvalStep.findMany({
    where: { status: "PENDING" },
    include: { po: { include: { vendor: true, requester: true, site: true, steps: true, changeOrders: true } } },
  });
  let reminders = 0, escalations = 0;
  for (const step of steps) {
    const po = step.po;
    const prior = po.steps.filter((s) => s.revision === step.revision && s.seq < step.seq && s.actedAt).map((s) => s.actedAt!.getTime());
    const co = step.revision ? po.changeOrders.find((c) => c.revision === step.revision) : null;
    // The clock pauses while a question is open and restarts when it is answered.
    const asks = await prisma.infoRequest.findMany({ where: { stepId: step.id } });
    if (asks.some((a) => !a.answeredAt)) continue;
    const answered = asks.map((a) => a.answeredAt!.getTime());
    const since = new Date(Math.max(prior.length ? Math.max(...prior) : (co?.submittedAt ?? po.submittedAt).getTime(), ...answered));
    const waited = businessDaysBetween(since, now);
    const ref = po.poNumber ?? po.reqNumber;

    if (waited >= REMIND_AFTER_DAYS) {
      const todayStart = new Date(now.toISOString().slice(0, 10));
      const already = await prisma.notification.findFirst({ where: { stepId: step.id, kind: "REMINDER", createdAt: { gte: todayStart } } });
      if (!already) {
        for (const a of await currentApprovers(po.id))
          await queue([a], {
            kind: "REMINDER", poId: po.id, stepId: step.id, facts: poFacts(po, co?.newTotal),
            subject: `Reminder: ${ref} has waited ${waited} business days for you`,
            lines: [`${ref} (${po.vendor.name}, ${money(po.total)}) is still waiting on your ${step.role === REVIEWER_ROLE ? "review" : "approval"} as ${role(step.role)}.`],
          });
        reminders++;
      }
    }
    if (waited >= ESCALATE_AFTER_DAYS && !(await prisma.notification.findFirst({ where: { stepId: step.id, kind: "ESCALATION" } }))) {
      const next = po.steps.find((s) => s.revision === step.revision && s.seq > step.seq);
      const roles = ["SITE_CONTROLLER", ...(next ? [next.role] : [])];
      const holders = (await prisma.roleAssignment.findMany({ where: { role: { in: roles }, OR: [{ siteId: null }, { siteId: po.siteId }] }, include: { user: true } }))
        .filter((h) => covers(h, po.siteId, po.site.bu));
      const to: Recipient[] = holders.map((h) => ({ id: h.userId, name: h.user.name, email: h.user.email }));
      to.push({ id: po.requesterId, name: po.requester.name, email: po.requester.email });
      await queue(to, {
        kind: "ESCALATION", poId: po.id, stepId: step.id, facts: poFacts(po, co?.newTotal),
        subject: `Escalation: ${ref} stuck at ${role(step.role)} for ${waited} business days`,
        lines: [
          `${ref} (${po.vendor.name}, ${money(po.total)}, site ${po.site.code}) has waited ${waited} business days at ${role(step.role)}.`,
          "If the approver is away, they can delegate their authority on the Delegations page.",
        ],
      });
      escalations++;
    }
  }
  await dispatch();
  return { pendingSteps: steps.length, reminders, escalations };
}

/** Sends unsent outbox rows through Resend. Without RESEND_API_KEY the rows stay in the outbox. */
export async function dispatch() {
  const key = process.env.RESEND_API_KEY;
  if (!key) return;
  const from = process.env.EMAIL_FROM || "PO Approval <onboarding@resend.dev>";
  const redirect = process.env.EMAIL_REDIRECT_TO?.trim();
  const rows = await prisma.notification.findMany({ where: { sentAt: null, error: null }, orderBy: { createdAt: "asc" }, take: 50 });
  for (const n of rows) {
    const text = redirect ? `[Demo: intended for ${n.toName} <${n.toEmail}>]\n\n${n.body}` : n.body;
    const html = n.html?.replace(DEMO_SLOT, redirect ? demoBanner(`${n.toName} <${n.toEmail}>`) : "");
    try {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from, to: [redirect || n.toEmail], subject: redirect ? `[for ${n.toName}] ${n.subject}` : n.subject, text, ...(html ? { html } : {}) }),
      });
      if (!res.ok) throw new Error(`Resend ${res.status}: ${(await res.text()).slice(0, 300)}`);
      await prisma.notification.update({ where: { id: n.id }, data: { sentAt: new Date() } });
    } catch (e) {
      await prisma.notification.update({ where: { id: n.id }, data: { error: e instanceof Error ? e.message : String(e) } });
    }
  }
}
