"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { addPerson, createDelegation, proposeDoa, requestRoleChange, reviewDoa, reviewRoleChange, revokeDelegation } from "@/lib/admin-service";
import { DoaConfig, SpendType } from "@/lib/doa";
import { actOnPo, activeDoa, addAttachments, cancelPo, LineInput, requestChange, SplitReasonRequired, submitPo, withdrawChange } from "@/lib/po-service";
import type { SplitCheck } from "@/lib/split";
import { fromFormData } from "@/lib/attachments";
import { blockVendor, requestReactivation, requestVendor, reviewVendor } from "@/lib/vendor-service";
import { requireUser } from "@/lib/session";

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const s = (f: FormData, k: string) => String(f.get(k) ?? "");

export async function switchUser(form: FormData) {
  (await cookies()).set("uid", s(form, "uid"), { httpOnly: true, sameSite: "lax", path: "/" });
  redirect(s(form, "back") || "/");
}

export async function submitPoAction(_prev: { error?: string; split?: SplitCheck } | undefined, form: FormData) {
  const user = await requireUser();
  const lines: LineInput[] = JSON.parse(s(form, "lines") || "[]");
  let id: string;
  try {
    const po = await submitPo(user, {
      siteId: s(form, "siteId"),
      vendorId: s(form, "vendorId"),
      glAccountId: s(form, "glAccountId"),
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
      lines: lines.map((l) => ({ ...l, qty: Number(l.qty), unitPrice: Number(l.unitPrice) })),
    }, await fromFormData(form));
    id = po.id;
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
  } catch (e) {
    redirect(`/po/${id}?error=${encodeURIComponent(msg(e))}`);
  }
  revalidatePath("/");
  redirect(`/po/${id}?ok=${action === "APPROVE" ? "Approved" : "Rejected"}`);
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
    for (const code of Object.keys(config.sites)) {
      const site = config.sites[code];
      site.optionalRoles = ["LOCAL_PURCHASING_MGR", "SITE_PURCHASING_MGR", "REGIONAL_SCM"].filter((r) => form.get(`opt.${code}.${r}`) === "on");
      site.limitOverrides = {};
      for (const st of ["DIRECT", "INDIRECT"] as SpendType[]) {
        for (const e of config.matrices[st]) {
          const raw = s(form, `ov.${code}.${st}.${e.role}`).trim();
          if (raw) (site.limitOverrides[st] ??= {})[e.role] = Number(raw);
        }
      }
    }
    await proposeDoa(user, config, s(form, "changeNote"));
  } catch (e) {
    redirect(`/doa?error=${encodeURIComponent(msg(e))}`);
  }
  redirect("/doa?ok=Change proposed. A different DOA Administrator must approve it before it takes effect.");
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

export async function requestVendorAction(form: FormData) {
  const user = await requireUser();
  try {
    await requestVendor(user, {
      number: s(form, "number"), name: s(form, "name"), isIntercompany: form.get("isIntercompany") === "on",
      address: s(form, "address"), taxId: s(form, "taxId"), reason: s(form, "reason"),
    });
  } catch (e) {
    redirect(`/vendors?error=${encodeURIComponent(msg(e))}`);
  }
  redirect("/vendors?ok=Vendor requested. It can be used on POs once the Vendor Master approves it.");
}

export async function reviewVendorAction(decision: "approve" | "reject", form: FormData) {
  const user = await requireUser();
  try {
    await reviewVendor(user, s(form, "id"), decision === "approve", s(form, "note"));
  } catch (e) {
    redirect(`/vendors?error=${encodeURIComponent(msg(e))}`);
  }
  redirect(`/vendors?ok=${decision === "approve" ? "Vendor approved" : "Vendor rejected"}`);
}

export async function blockVendorAction(form: FormData) {
  const user = await requireUser();
  try {
    await blockVendor(user, s(form, "id"), s(form, "reason"));
  } catch (e) {
    redirect(`/vendors?error=${encodeURIComponent(msg(e))}`);
  }
  redirect("/vendors?ok=Vendor blocked for new POs");
}

export async function reactivateVendorAction(form: FormData) {
  const user = await requireUser();
  try {
    await requestReactivation(user, s(form, "id"), s(form, "reason"));
  } catch (e) {
    redirect(`/vendors?error=${encodeURIComponent(msg(e))}`);
  }
  redirect("/vendors?ok=Reactivation requested");
}
