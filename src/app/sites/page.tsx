import Link from "next/link";
import { prisma } from "@/lib/db";
import { OPTIONAL_ROLES, ROLE_LABELS, SiteRules, SpendType } from "@/lib/doa";
import { usd0 } from "@/lib/format";
import { activeDoa } from "@/lib/po-service";
import { requireUser } from "@/lib/session";
import type { SiteRecord } from "@/lib/admin-service";
import { proposeSiteAction } from "@/app/actions";

const TYPES: [SpendType, string][] = [["DIRECT", "Direct material"], ["INDIRECT", "Indirect"]];

const limitsText = (r?: SiteRules) =>
  Object.entries(r?.limitOverrides ?? {})
    .flatMap(([st, m]) => Object.entries(m ?? {}).map(([role, lim]) => `${st === "DIRECT" ? "Direct" : "Indirect"} ${ROLE_LABELS[role]}: ${usd0(lim)}`))
    .join("; ");

export default async function Sites({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string; edit?: string }> }) {
  const { ok, error, edit } = await searchParams;
  const me = await requireUser();
  const isAdmin = me.roles.some((r) => r.role === "DOA_ADMIN");
  const [active, sites, pending] = await Promise.all([
    activeDoa(),
    prisma.site.findMany({ orderBy: { code: "asc" } }),
    prisma.doaVersion.findFirst({ where: { status: "PENDING" }, include: { proposedBy: true } }),
  ]);
  const cfg = active.config;
  const bus = [...new Set(sites.map((s) => s.bu).filter(Boolean))].sort();
  const editing = edit ? sites.find((s) => s.code === edit) : undefined;
  const rules: SiteRules = (editing && cfg.sites[editing.code]) || { optionalRoles: [], limitOverrides: {} };
  const pendingSite = pending?.siteChange as unknown as SiteRecord | null;

  return (
    <>
      {ok && <div className="ok">{ok}</div>}
      {error && <div className="error">{error}</div>}
      <h1>Sites</h1>
      <div className="note">
        Each site has a business unit, the optional DOA roles it uses, and any local limits stricter than the FT DOA.
        Adding or changing a site takes effect only after a second DOA Administrator approves it, and both steps are in the audit trail.
        BU CFO and BU President approve only for sites in their own BU.
      </div>

      {pending && (
        <div className="note">
          <strong>Waiting for review:</strong>{" "}
          {pendingSite ? `${pendingSite.isNew ? "new site" : "change to site"} ${pendingSite.code} ${pendingSite.name}` : `DOA version ${pending.versionNo}`}{" "}
          from {pending.proposedBy.name}. A different DOA Administrator reviews it on the <Link href="/doa">DOA matrix</Link> page.
          Only one DOA or site change can wait for review at a time.
        </div>
      )}

      <div className="card">
        <h2>Sites ({sites.length})</h2>
        <table className="grid stack">
          <thead><tr><th>Site</th><th>Business unit</th><th>Optional roles in use</th><th>Stricter local limits</th><th></th></tr></thead>
          <tbody>
            {sites.map((s) => (
              <tr key={s.id}>
                <td data-label="Site">{s.code} {s.name}</td>
                <td data-label="BU">{s.bu || <span className="muted">Not set</span>}</td>
                <td data-label="Optional roles">{cfg.sites[s.code]?.optionalRoles.map((x) => ROLE_LABELS[x]).join(", ") || "None"}</td>
                <td data-label="Local limits">{limitsText(cfg.sites[s.code]) || "None (FT limits apply)"}</td>
                <td data-label="">{isAdmin && !pending && <Link className="btn secondary" href={`/sites?edit=${encodeURIComponent(s.code)}#form`}>Change</Link>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {isAdmin && !pending && (
        <div className="card" id="form">
          <h2>{editing ? `Change site ${editing.code}` : "Add a site"}</h2>
          {editing && <p><Link href="/sites#form">Add a new site instead</Link></p>}
          <form action={proposeSiteAction} key={editing?.code ?? "new"}>
            <input type="hidden" name="isNew" value={editing ? "" : "1"} />
            <div className="row">
              <label>Site code
                <input name="code" required defaultValue={editing?.code} readOnly={!!editing} placeholder="e.g. 4200" />
              </label>
              <label>Site name<input name="name" required defaultValue={editing?.name} /></label>
              <label>Business unit
                <input name="bu" required list="bus" defaultValue={editing?.bu} placeholder="Pick or type a BU" />
                <datalist id="bus">{bus.map((b) => <option key={b} value={b} />)}</datalist>
              </label>
            </div>
            <label>Address (printed on the PO)<textarea name="address" defaultValue={editing?.address} /></label>
            <h3>Optional roles in use</h3>
            <div className="row">
              {OPTIONAL_ROLES.map((role) => (
                <span className="check" key={role}>
                  <input type="checkbox" name={`opt.${role}`} defaultChecked={rules.optionalRoles.includes(role)} /> {ROLE_LABELS[role]}
                </span>
              ))}
            </div>
            <h3>Stricter local limits</h3>
            <p className="muted">Leave blank to use the FT limit. A local limit can only be lower than the FT limit shown.</p>
            <div className="row">
              {TYPES.map(([st, name]) => (
                <div key={st}>
                  <strong>{name}</strong>
                  {cfg.matrices[st].map((e) => (
                    <label key={e.role}>{ROLE_LABELS[e.role]} (FT {usd0(e.limit)})
                      <input type="number" min="0" max={e.limit} step="1" name={`ov.${st}.${e.role}`} defaultValue={rules.limitOverrides?.[st]?.[e.role] ?? ""} />
                    </label>
                  ))}
                </div>
              ))}
            </div>
            <label>What is changing and why (required)<textarea name="changeNote" required /></label>
            <button>Submit for review</button>
          </form>
        </div>
      )}
      {!isAdmin && <p className="muted">Only DOA Administrators can add or change sites.</p>}
    </>
  );
}
