"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { addPerson, attestAccessReview, createDelegation, proposeDoa, proposeSiteChange, replaceSiteCodes, setReviewAmount, requestRoleChange, reviewDoa, reviewRoleChange, revokeDelegation } from "@/lib/admin-service";
import { DoaConfig, OPTIONAL_ROLES, SpendType } from "@/lib/doa";
import { actOnPo, activeDoa, answerInfo, reclassifyPo, requestInfo, addAttachments, cancelPo, LineInput, requestChange, SplitReasonRequired, submitPo, withdrawChange } from "@/lib/po-service";
import type { SplitCheck } from "@/lib/split";
import { fromFormData } from "@/lib/attachments";
import { dispatch, notifyLatest, runReminders } from "@/lib/notify";
import { requireUser } from "@/lib/session";
import { prisma } from "@/lib/db";
import { userCanViewPo } from "@/lib/access";

/** Email problems never block an approval; they show in the outbox instead. */
const notify = (poId: string) => notifyLatest(poId).catch((e) => console.error("notify failed", e));

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const s = (f: FormData, k: string) => String(f.get(k) ?? "");

export async function switchUser(form: FormData) {
  const user = await prisma.user.findUnique({ where: { id: s(form, "uid") }, select: { id: true } });
  if (user) (await cookies()).set("uid", user.id, { httpOnly: true, sameSite: "lax", path: "/", secure: process.env.NODE_ENV === "production" });
  // Only same-site paths, so the switcher can't be used to bounce people to another website.
  const back = s(form, "back");
  redirect(back.startsWith("/") && !back.startsWith("//") && !back.startsWith("/\\") ? back : "/");
}

export async function submitPoAction(_prev: { error?: string; split?: SplitCheck } | undefined, form: FormData) {
  const user = await requireUser();
  let lines: LineInput[] = [];
  try {
    const parsed = JSON.parse(s(form, "lines") || "[]");
    if (Array.isArray(parsed)) lines = parsed;
  } catch {
    return { error: "The line items could not be read. Refresh the page and try again." };
  }
  const copiedFromId = s(form, "copiedFromId");
  let id: string;
  try {
    const po = await submitPo(user, {
      siteId: s(form, "siteId"),
      vendorId: s(form, "vendorId"),
      glAccount: s(form, "glAccount"),
      spendType: s(form, "spendType"),
      isLegal: s(form, "isLegal") === "on",
      costCenter: s(form, "costCenter"),
      projectCode: s(form, "projectCode"),
      justification: s(form, "justification"),
      fobPoint: s(form, "fobPoint"),
      freightTerms: s(form, "freightTerms"),
      paymentTerms: s(form, "paymentTerms"),
      shipVia: s(form, "shipVia"),
      quoteRef: s(form, "quoteRef"),
      neededBy: s(form, "neededBy"),
      splitReason: s(form, "splitReason"),
      newVendorName: s(form, "newVendorName"),
      copiedFromId: copiedFromId && (await userCanViewPo(user, copiedFromId)) ? copiedFromId : undefined,
      confidential: s(form, "confidential") === "on",
      lines: lines.map((l) => ({ ...l, qty: Number(l.qty), unitPrice: Number(l.unitPrice) })),
    }, await fromFormData(form));
    id = po.id;
    await notify(po.id);
  } catch (e) {
    if (e instanceof SplitReasonRequired) return { error: e.message, split: e.detail };
    return { error: msg(e) };
  }
  redirect(`/po/${id}?ok=Submitted`);
}

export async function actAction(decision: "APPROVE" | "REJECT", form: FormData) {
  const user = await requireUser();
  const id = s(form, "poId");
  const action = decision === "REJECT" ? "REJECT" : "APPROVE";
  try {
    await actOnPo(user, id, action, s(form, "comment"));
    await notify(id);
  } catch (e) {
    redirect(`/po/${id}?error=${encodeURIComponent(msg(e))}`);
  }
  revalidatePath("/");
  redirect(`/po/${id}?ok=${action === "APPROVE" ? "Approved" : "Rejected"}`);
}

export async function reclassifyAction(form: FormData) {
  const user = await requireUser();
  const id = s(form, "poId");
  try {
    await reclassifyPo(user, id, { spendType: s(form, "newSpendType"), isLegal: s(form, "newIsLegal") === "on", comment: s(form, "comment") });
    await notify(id);
  } catch (e) {
    redirect(`/po/${id}?error=${encodeURIComponent(msg(e))}`);
  }
  revalidatePath("/");
  redirect(`/po/${id}?ok=${encodeURIComponent("Reclassified and re-routed")}`);
}

export async function requestInfoAction(form: FormData) {
  const user = await requireUser();
  const id = s(form, "poId");
  try {
    await requestInfo(user, id, s(form, "question"));
    await notify(id);
  } catch (e) {
    redirect(`/po/${id}?error=${encodeURIComponent(msg(e))}`);
  }
  revalidatePath("/");
  redirect(`/po/${id}?ok=${encodeURIComponent("Sent back to the requester with your question")}`);
}

export async function answerInfoAction(form: FormData) {
  const user = await requireUser();
  const id = s(form, "poId");
  try {
    await answerInfo(user, id, s(form, "answer"), await fromFormData(form));
    await notify(id);
  } catch (e) {
    redirect(`/po/${id}?error=${encodeURIComponent(msg(e))}`);
  }
  revalidatePath("/");
  redirect(`/po/${id}?ok=${encodeURIComponent("Answer sent. The approver has it again.")}`);
}

export async function cancelAction(form: FormData) {
  const user = await requireUser();
  const id = s(form, "poId");
  try {
    await cancelPo(user, id, s(form, "reason"));
  } catch (e) {
    redirect(`/po/${id}?error=${encodeURIComponent(msg(e))}`);
  }
  redirect(`/po/${id}?ok=Withdrawn`);
}

export async function proposeDoaAction(form: FormData) {
  const user = await requireUser();
  try {
    const current = await activeDoa();
    const config: DoaConfig = structuredClone(current.config);
    for (const st of ["DIRECT", "INDIRECT"] as SpendType[]) {
      config.matrices[st] = config.matrices[st].map((e) => ({ ...e, limit: Number(form.get(`m.${st}.${e.role}`) ?? e.limit) }));
    }
    await proposeDoa(user, config, s(form, "changeNote"));
  } catch (e) {
    redirect(`/doa?error=${encodeURIComponent(msg(e))}`);
  }
  redirect("/doa?ok=Change proposed. A different DOA Administrator must approve it before it takes effect.");
}

export async function proposeSiteAction(form: FormData) {
  const user = await requireUser();
  const isNew = s(form, "isNew") === "1";
  const code = s(form, "code").trim().toUpperCase();
  try {
    const current = await activeDoa();
    const limitOverrides: DoaConfig["sites"][string]["limitOverrides"] = {};
    for (const st of ["DIRECT", "INDIRECT"] as SpendType[]) {
      for (const e of current.config.matrices[st]) {
        const raw = s(form, `ov.${st}.${e.role}`).trim();
        if (raw) (limitOverrides[st] ??= {})[e.role] = Number(raw);
      }
    }
    await proposeSiteChange(
      user,
      { code, name: s(form, "name"), bu: s(form, "bu"), address: s(form, "address"), isNew },
      { optionalRoles: OPTIONAL_ROLES.filter((r) => form.get(`opt.${r}`) === "on"), limitOverrides },
      s(form, "changeNote"),
    );
  } catch (e) {
    redirect(`/sites?error=${encodeURIComponent(msg(e))}${isNew ? "" : `&edit=${encodeURIComponent(code)}`}#form`);
  }
  redirect(`/sites?ok=${encodeURIComponent(`Site ${code} submitted. A different DOA Administrator must approve it on the DOA matrix page.`)}`);
}

export async function saveSiteCodesAction(form: FormData) {
  const user = await requireUser();
  const site = s(form, "site");
  const kind = s(form, "kind") === "CC" ? "CC" : "GL";
  const back = `/sites?codes=${encodeURIComponent(site)}`;
  let text = s(form, "list");
  let result: Awaited<ReturnType<typeof replaceSiteCodes>>;
  try {
    const file = form.get("file");
    if (file instanceof File && file.size > 0) {
      if (file.size > 2_000_000) throw new Error("The file is larger than 2 MB");
      text = await file.text();
    }
    if (s(form, "clear") !== "1" && !text.trim()) throw new Error("Paste the list or choose a file. To go back to free text, use Remove list.");
    result = await replaceSiteCodes(user, site, kind, s(form, "clear") === "1" ? "" : text, s(form, "changeNote"));
  } catch (e) {
    redirect(`${back}&error=${encodeURIComponent(msg(e))}#${kind}`);
  }
  revalidatePath("/sites");
  const name = kind === "GL" ? "GL account" : "Cost center";
  const ok = result.count
    ? `${name} list for site ${site} saved: ${result.count} codes (${result.added.length} added, ${result.removed.length} removed, ${result.renamed.length} renamed).`
    : `${name} list for site ${site} removed. Requesters type it freely again.`;
  redirect(`${back}&ok=${encodeURIComponent(ok)}#${kind}`);
}

export async function setReviewAmountAction(form: FormData) {
  const user = await requireUser();
  const site = s(form, "site");
  const raw = s(form, "clear") === "1" ? "" : s(form, "reviewAbove").trim();
  const back = `/sites?codes=${encodeURIComponent(site)}`;
  try {
    await setReviewAmount(user, site, raw ? Number(raw) : null, s(form, "changeNote"));
  } catch (e) {
    redirect(`${back}&error=${encodeURIComponent(msg(e))}#review`);
  }
  revalidatePath("/sites");
  redirect(`${back}&ok=${encodeURIComponent(raw ? `Site ${site}: POs over $${Number(raw).toLocaleString("en-US")} now also go to the extra reviewer.` : `Site ${site}: extra review turned off.`)}#review`);
}

export async function reviewDoaAction(decision: "approve" | "reject", form: FormData) {
  const user = await requireUser();
  const approve = decision === "approve";
  try {
    await reviewDoa(user, s(form, "versionId"), approve, s(form, "comment"));
  } catch (e) {
    redirect(`/doa?error=${encodeURIComponent(msg(e))}`);
  }
  redirect(`/doa?ok=${approve ? "Change approved and now active for new POs" : "Change rejected"}`);
}

export async function createDelegationAction(form: FormData) {
  const user = await requireUser();
  try {
    await createDelegation(user, {
      delegateId: s(form, "delegateId"),
      startsOn: s(form, "startsOn"),
      endsOn: s(form, "endsOn"),
      reason: s(form, "reason"),
    });
  } catch (e) {
    redirect(`/delegations?error=${encodeURIComponent(msg(e))}`);
  }
  redirect("/delegations?ok=Delegation recorded");
}

export async function revokeDelegationAction(form: FormData) {
  const user = await requireUser();
  try {
    await revokeDelegation(user, s(form, "id"));
  } catch (e) {
    redirect(`/delegations?error=${encodeURIComponent(msg(e))}`);
  }
  redirect("/delegations?ok=Delegation revoked");
}

export async function addPersonAction(form: FormData) {
  const user = await requireUser();
  try {
    await addPerson(user, { name: s(form, "name"), email: s(form, "email"), title: s(form, "title") });
  } catch (e) {
    redirect(`/people?error=${encodeURIComponent(msg(e))}`);
  }
  redirect("/people?ok=Person added. Request a role for them below.");
}

export async function requestRoleChangeAction(form: FormData) {
  const user = await requireUser();
  try {
    await requestRoleChange(user, {
      action: s(form, "changeType") === "REVOKE" ? "REVOKE" : "GRANT",
      userId: s(form, "userId"),
      role: s(form, "role"),
      siteId: s(form, "siteId") || null,
      bu: s(form, "bu") || null,
      reason: s(form, "reason"),
    });
  } catch (e) {
    redirect(`/people?error=${encodeURIComponent(msg(e))}`);
  }
  redirect("/people?ok=Change requested. A different DOA Administrator must approve it before it takes effect.");
}

export async function reviewRoleChangeAction(decision: "approve" | "reject", form: FormData) {
  const user = await requireUser();
  const approve = decision === "approve";
  try {
    await reviewRoleChange(user, s(form, "id"), approve, s(form, "comment"));
  } catch (e) {
    redirect(`/people?error=${encodeURIComponent(msg(e))}`);
  }
  redirect(`/people?ok=${approve ? "Change approved and applied" : "Change rejected"}`);
}

export async function addAttachmentsAction(form: FormData) {
  const user = await requireUser();
  const id = s(form, "poId");
  try {
    await addAttachments(user, id, await fromFormData(form));
  } catch (e) {
    redirect(`/po/${id}?error=${encodeURIComponent(msg(e))}`);
  }
  redirect(`/po/${id}?ok=File added`);
}

export async function requestChangeAction(_prev: { error?: string } | undefined, form: FormData) {
  const user = await requireUser();
  const id = s(form, "poId");
  let applied = false;
  try {
    const lines: LineInput[] = JSON.parse(s(form, "lines") || "[]");
    const co = await requestChange(
      user,
      id,
      { reason: s(form, "reason"), lines: lines.map((l) => ({ ...l, qty: Number(l.qty), unitPrice: Number(l.unitPrice) })) },
      await fromFormData(form),
    );
    applied = co.status === "APPLIED";
    await notify(id);
  } catch (e) {
    return { error: msg(e) };
  }
  redirect(`/po/${id}?ok=${applied ? "Reduction applied" : "Change submitted for approval"}`);
}

export async function withdrawChangeAction(form: FormData) {
  const user = await requireUser();
  const id = s(form, "poId");
  try {
    await withdrawChange(user, id);
  } catch (e) {
    redirect(`/po/${id}?error=${encodeURIComponent(msg(e))}`);
  }
  redirect(`/po/${id}?ok=Change withdrawn`);
}

export async function attestAccessReviewAction(form: FormData) {
  const user = await requireUser();
  try {
    await attestAccessReview(user, s(form, "period"), s(form, "note"));
  } catch (e) {
    redirect(`/reports?error=${encodeURIComponent(msg(e))}`);
  }
  redirect("/reports?ok=Access review recorded");
}

export async function runRemindersAction() {
  const user = await requireUser();
  if (!user.roles.some((r) => r.role === "DOA_ADMIN")) redirect("/outbox?error=Only a DOA Administrator can run reminders by hand");
  const r = await runReminders();
  redirect(`/outbox?ok=${encodeURIComponent(`Checked ${r.pendingSteps} waiting approvals: ${r.reminders} reminders, ${r.escalations} escalations`)}`);
}

export async function retryEmailsAction() {
  const user = await requireUser();
  if (!user.roles.some((r) => r.role === "DOA_ADMIN")) redirect("/outbox?error=Only a DOA Administrator can retry emails");
  await prisma.notification.updateMany({ where: { sentAt: null, error: { not: null } }, data: { error: null } });
  await dispatch();
  redirect("/outbox?ok=Retried unsent emails");
}
