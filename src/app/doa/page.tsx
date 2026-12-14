import Link from "next/link";
import { prisma } from "@/lib/db";
import type { SiteRecord } from "@/lib/admin-service";
import { Diff } from "@/components/DoaDiff";
import { DoaConfig, OPTIONAL_ROLES, ROLE_LABELS, SpendType } from "@/lib/doa";
import { dt, STATUS_CLASS, usd0 } from "@/lib/format";
import { activeDoa } from "@/lib/po-service";
import { requireUser } from "@/lib/session";
import { proposeDoaAction, reviewDoaAction } from "@/app/actions";

const TYPES: [SpendType, string][] = [["DIRECT", "Direct material"], ["INDIRECT", "Indirect expenses"]];

export default async function DoaPage({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string }> }) {
  const { ok, error } = await searchParams;
  const me = await requireUser();
  const isAdmin = me.roles.some((r) => r.role === "DOA_ADMIN");
  const active = await activeDoa();
  const cfg = active.config;
  const [versions, sites] = await Promise.all([
    prisma.doaVersion.findMany({ orderBy: { versionNo: "desc" }, include: { proposedBy: true, reviewedBy: true } }),
    prisma.site.findMany({ orderBy: { code: "asc" } }),
  ]);
  const pending = versions.find((v) => v.status === "PENDING");

  return (
    <>
      {ok && <div className="ok">{ok}</div>}
      {error && <div className="error">{error}</div>}
      <h1>DOA matrix (version {active.versionNo}, active)</h1>
      <div className="note">
        Every role with a limit below the PO amount approves, plus every role at the first limit that covers it.
        Over {usd0(cfg.boardThreshold)} adds the Board. Intercompany POs stop at the Plant Manager. Legal spend also needs FT Legal.
      </div>
      <div className="row">
        {TYPES.map(([st, name]) => (
          <div className="card" key={st}>
            <h2>{name}</h2>
            <table className="grid">
              <thead><tr><th>Role</th><th className="num">Approves up to</th></tr></thead>
              <tbody>
                {[...cfg.matrices[st]].reverse().map((e) => (
                  <tr key={e.role}>
                    <td>{ROLE_LABELS[e.role]}{OPTIONAL_ROLES.includes(e.role) && <span className="muted"> (if applicable)</span>}</td>
                    <td className="num">{usd0(e.limit)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </div>
      <div className="card">
        <h2>Site settings</h2>
        <p className="muted">Add or change sites on the <Link href="/sites">Sites</Link> page.</p>
        <table className="grid">
          <thead><tr><th>Site</th><th>BU</th><th>Optional roles in use</th><th>Stricter local limits</th><th>Extra reviewer</th></tr></thead>
          <tbody>
            {sites.map((s) => {
              const r = cfg.sites[s.code];
              const ov = Object.entries(r?.limitOverrides ?? {}).flatMap(([st, m]) => Object.entries(m ?? {}).map(([role, lim]) => `${st === "DIRECT" ? "Direct" : "Indirect"} ${ROLE_LABELS[role]}: ${usd0(lim)}`));
              return (
                <tr key={s.id}>
                  <td>{s.code} {s.name}</td>
                  <td>{s.bu}</td>
                  <td>{r?.optionalRoles.map((x) => ROLE_LABELS[x]).join(", ") || "None"}</td>
                  <td>{ov.join("; ") || "None (FT minimums apply)"}</td>
                  <td>{r?.reviewAbove != null ? `POs over ${usd0(r.reviewAbove)}` : "None"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {pending && (
        <div className="card">
          <h2>Change waiting for review: version {pending.versionNo}</h2>
          <p>Proposed by {pending.proposedBy.name} on {dt(pending.proposedAt)}: “{pending.changeNote}”</p>
          <Diff from={cfg} to={pending.config as unknown as DoaConfig} site={pending.siteChange as unknown as SiteRecord | null} />
          {isAdmin && pending.proposedById !== me.id ? (
            <form>
              <input type="hidden" name="versionId" value={pending.id} />
              <label>Review comment<input name="comment" /></label>
              <div className="actions">
                <button formAction={reviewDoaAction.bind(null, "approve")}>Approve and activate</button>
                <button formAction={reviewDoaAction.bind(null, "reject")} className="danger">Reject</button>
              </div>
            </form>
          ) : (
            <p className="muted">
              {isAdmin ? "You proposed this change, so a different DOA Administrator must review it." : "Only a DOA Administrator other than the proposer can review this change."}
            </p>
          )}
        </div>
      )}

      {isAdmin && !pending && (
        <div className="card">
          <h2>Propose a change</h2>
          <p className="muted">Changes take effect only after a second DOA Administrator approves them. POs already submitted keep the route they were given.</p>
          <form action={proposeDoaAction}>
            <div className="row">
              {TYPES.map(([st, name]) => (
                <div key={st}>
                  <h3>{name}</h3>
                  {cfg.matrices[st].map((e) => (
                    <label key={e.role}>{ROLE_LABELS[e.role]}<input type="number" min="0" step="1" name={`m.${st}.${e.role}`} defaultValue={e.limit} /></label>
                  ))}
                </div>
              ))}
            </div>
            <p className="muted">Site settings (optional roles and stricter local limits) are changed on the <Link href="/sites">Sites</Link> page.</p>
            <label>What changed and why (required)<textarea name="changeNote" required /></label>
            <button>Submit change for review</button>
          </form>
        </div>
      )}

      <div className="card">
        <h2>Version history</h2>
        <table className="grid">
          <thead><tr><th>Version</th><th>Status</th><th>Change</th><th>Proposed</th><th>Reviewed</th></tr></thead>
          <tbody>
            {versions.map((v) => (
              <tr key={v.id}>
                <td>v{v.versionNo}</td>
                <td><span className={STATUS_CLASS[v.status] ?? "tag gray"}>{v.status}</span></td>
                <td>{v.changeNote}</td>
                <td>{v.proposedBy.name}<br /><span className="muted">{dt(v.proposedAt)}</span></td>
                <td>{v.reviewedBy?.name ?? "—"}<br /><span className="muted">{dt(v.reviewedAt)}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
