import { prisma } from "@/lib/db";
import { DoaConfig, OPTIONAL_ROLES, ROLE_LABELS, SpendType } from "@/lib/doa";
import { dt, STATUS_CLASS, usd0 } from "@/lib/format";
import { activeDoa } from "@/lib/po-service";
import { requireUser } from "@/lib/session";
import { proposeDoaAction, reviewDoaAction } from "@/app/actions";

const TYPES: [SpendType, string][] = [["DIRECT", "Direct material"], ["INDIRECT", "Indirect expenses"]];

function Diff({ from, to }: { from: DoaConfig; to: DoaConfig }) {
  const changes: string[] = [];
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
  }
  return changes.length ? <ul>{changes.map((c) => <li key={c}>{c}</li>)}</ul> : <p className="muted">No differences.</p>;
}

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
        <table className="grid">
          <thead><tr><th>Site</th><th>Optional roles in use</th><th>Stricter local limits</th></tr></thead>
          <tbody>
            {sites.map((s) => {
              const r = cfg.sites[s.code];
              const ov = Object.entries(r?.limitOverrides ?? {}).flatMap(([st, m]) => Object.entries(m ?? {}).map(([role, lim]) => `${st === "DIRECT" ? "Direct" : "Indirect"} ${ROLE_LABELS[role]}: ${usd0(lim)}`));
              return (
                <tr key={s.id}>
                  <td>{s.code} {s.name}</td>
                  <td>{r?.optionalRoles.map((x) => ROLE_LABELS[x]).join(", ") || "None"}</td>
                  <td>{ov.join("; ") || "None (FT minimums apply)"}</td>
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
          <Diff from={cfg} to={pending.config as unknown as DoaConfig} />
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
            {sites.map((s) => {
              const r = cfg.sites[s.code] ?? { optionalRoles: [], limitOverrides: {} };
              return (
                <div key={s.id} style={{ borderTop: "1px solid #ddd", paddingTop: 8 }}>
                  <h3>Site {s.code} {s.name}</h3>
                  <div className="row">
                    {OPTIONAL_ROLES.map((role) => (
                      <label key={role} style={{ display: "flex", gap: 6, alignItems: "center" }}>
                        <input type="checkbox" style={{ width: "auto" }} name={`opt.${s.code}.${role}`} defaultChecked={r.optionalRoles.includes(role)} />
                        {ROLE_LABELS[role]} in use
                      </label>
                    ))}
                  </div>
                  <div className="row">
                    {TYPES.map(([st, name]) => (
                      <div key={st}>
                        <div className="muted">{name}: local limit (leave blank to use FT limit; can only be lower)</div>
                        {cfg.matrices[st].map((e) => (
                          <label key={e.role}>{ROLE_LABELS[e.role]}
                            <input type="number" min="0" step="1" name={`ov.${s.code}.${st}.${e.role}`} defaultValue={r.limitOverrides?.[st]?.[e.role] ?? ""} />
                          </label>
                        ))}
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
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
