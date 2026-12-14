import { DoaConfig, ROLE_LABELS, SpendType } from "@/lib/doa";
import type { SiteRecord } from "@/lib/admin-service";
import { usd0 } from "@/lib/format";

const TYPES: [SpendType, string][] = [["DIRECT", "Direct material"], ["INDIRECT", "Indirect expenses"]];

/** What a pending DOA version changes compared with the active one. */
export function Diff({ from, to, site }: { from: DoaConfig; to: DoaConfig; site?: SiteRecord | null }) {
  const changes: string[] = [];
  if (site) changes.push(`${site.isNew ? "New site" : "Site record"} ${site.code}: ${site.name}, ${site.bu} BU${site.address ? `, ${site.address.replace(/\n/g, ", ")}` : ""}`);
  for (const [st, name] of TYPES) {
    to.matrices[st].forEach((e) => {
      const old = from.matrices[st].find((x) => x.role === e.role);
      if (old && old.limit !== e.limit) changes.push(`${name}: ${ROLE_LABELS[e.role]} ${usd0(old.limit)} → ${usd0(e.limit)}`);
    });
  }
  for (const code of Object.keys(to.sites)) {
    const a = from.sites[code], b = to.sites[code];
    if (JSON.stringify(a?.optionalRoles) !== JSON.stringify(b.optionalRoles))
      changes.push(`Site ${code} optional roles: ${(a?.optionalRoles ?? []).map((r) => ROLE_LABELS[r]).join(", ") || "none"} → ${b.optionalRoles.map((r) => ROLE_LABELS[r]).join(", ") || "none"}`);
    if (JSON.stringify(a?.limitOverrides ?? {}) !== JSON.stringify(b.limitOverrides ?? {}))
      changes.push(`Site ${code} local limits: ${JSON.stringify(a?.limitOverrides ?? {})} → ${JSON.stringify(b.limitOverrides)}`);
    if ((a?.reviewAbove ?? null) !== (b.reviewAbove ?? null)) {
      const show = (v?: number) => (v == null ? "none" : `POs over ${usd0(v)}`);
      changes.push(`Site ${code} extra reviewer: ${show(a?.reviewAbove)} → ${show(b.reviewAbove)}`);
    }
  }
  return changes.length ? <ul>{changes.map((c) => <li key={c}>{c}</li>)}</ul> : <p className="muted">No differences.</p>;
}

