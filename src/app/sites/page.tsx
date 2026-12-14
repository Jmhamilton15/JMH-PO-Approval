import Link from "next/link";
import { prisma } from "@/lib/db";
import { OPTIONAL_ROLES, ROLE_LABELS, SiteRules, SpendType } from "@/lib/doa";
import { usd0 } from "@/lib/format";
import { activeDoa } from "@/lib/po-service";
import { requireUser } from "@/lib/session";
import type { SiteRecord } from "@/lib/admin-service";
import { proposeSiteAction, saveSiteCodesAction, setReviewAmountAction } from "@/app/actions";
import { canEditSiteCodes, CodeKind, KIND_LABEL } from "@/lib/site-codes";

const TYPES: [SpendType, string][] = [["DIRECT", "Direct material"], ["INDIRECT", "Indirect"]];

const limitsText = (r?: SiteRules) =>
  Object.entries(r?.limitOverrides ?? {})
    .flatMap(([st, m]) => Object.entries(m ?? {}).map(([role, lim]) => `${st === "DIRECT" ? "Direct" : "Indirect"} ${ROLE_LABELS[role]}: ${usd0(lim)}`))
    .join("; ");

export default async function Sites({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string; edit?: string; codes?: string }> }) {
  const { ok, error, edit, codes } = await searchParams;
  const me = await requireUser();
  const isAdmin = me.roles.some((r) => r.role === "DOA_ADMIN");
  const [active, sites, pending, counts] = await Promise.all([
    activeDoa(),
    prisma.site.findMany({ orderBy: { code: "asc" } }),
    prisma.doaVersion.findFirst({ where: { status: "PENDING" }, include: { proposedBy: true } }),
    prisma.siteCode.groupBy({ by: ["siteId", "kind"], _count: { _all: true } }),
  ]);
  const count = (siteId: string, kind: CodeKind) => counts.find((c) => c.siteId === siteId && c.kind === kind)?._count._all ?? 0;
  const listSite = codes ? sites.find((x) => x.code === codes) : undefined;
  const lists = listSite
    ? await prisma.siteCode.findMany({ where: { siteId: listSite.id }, orderBy: { code: "asc" }, select: { kind: true, code: true, description: true } })
    : [];
  const canEditLists = !!listSite && canEditSiteCodes(me, listSite.id);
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
          <thead><tr><th>Site</th><th>Business unit</th><th>Optional roles in use</th><th>Stricter local limits</th><th>Extra reviewer</th><th>GL accounts / cost centers</th><th></th></tr></thead>
          <tbody>
            {sites.map((s) => (
              <tr key={s.id}>
                <td data-label="Site">{s.code} {s.name}</td>
                <td data-label="BU">{s.bu || <span className="muted">Not set</span>}</td>
                <td data-label="Optional roles">{cfg.sites[s.code]?.optionalRoles.map((x) => ROLE_LABELS[x]).join(", ") || "None"}</td>
                <td data-label="Local limits">{limitsText(cfg.sites[s.code]) || "None (FT limits apply)"}</td>
                <td data-label="Extra reviewer">
                  <Link href={`/sites?codes=${encodeURIComponent(s.code)}#review`}>{s.reviewAbove !== null ? `POs over ${usd0(Number(s.reviewAbove))}` : "None"}</Link>
                </td>
                <td data-label="GL / cost centers">
                  <Link href={`/sites?codes=${encodeURIComponent(s.code)}#lists`}>
                    {(["GL", "CC"] as CodeKind[]).map((k) => (count(s.id, k) ? `${count(s.id, k)} ${k === "GL" ? "GL" : "CC"}` : `${k === "GL" ? "GL" : "CC"} free text`)).join(" · ")}
                  </Link>
                </td>
                <td data-label="">{isAdmin && !pending && <Link className="btn secondary" href={`/sites?edit=${encodeURIComponent(s.code)}#form`}>Change</Link>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {listSite && (
        <div className="card" id="review">
          <h2>Extra reviewer: {listSite.code} {listSite.name}</h2>
          <p className="muted" style={{ marginTop: -6 }}>
            POs above this amount also go to the site&apos;s extra reviewer, after the site approvers and before BU or HQ approvers
            (or just before the final approver when the PO stays at the site). The reviewer can send a PO back with a question but
            can&apos;t approve or reject it. The amount saves at once and is recorded in the audit trail. Who the reviewer is
            is the &quot;{ROLE_LABELS.SITE_REVIEWER}&quot; role on <Link href="/people">People &amp; roles</Link>, which a second administrator approves.
          </p>
          {isAdmin ? (
            <form action={setReviewAmountAction}>
              <input type="hidden" name="site" value={listSite.code} />
              <div className="row">
                <label style={{ maxWidth: 240 }}>Review POs over ($)
                  <input type="number" min="0" step="1" name="reviewAbove" defaultValue={listSite.reviewAbove !== null ? Number(listSite.reviewAbove) : ""} placeholder="Off" />
                </label>
                <label>What is changing and why (required)<input name="changeNote" required maxLength={1000} /></label>
              </div>
              <div className="row">
                <button>Save amount</button>
                {listSite.reviewAbove !== null && <button className="secondary" name="clear" value="1">Turn extra review off</button>}
              </div>
            </form>
          ) : (
            <p>{listSite.reviewAbove !== null ? `POs over ${usd0(Number(listSite.reviewAbove))}.` : "Off."} <span className="muted">Only a DOA Administrator can change it.</span></p>
          )}
        </div>
      )}

      {listSite && (
        <div className="card" id="lists">
          <h2>GL accounts and cost centers: {listSite.code} {listSite.name}</h2>
          <p className="muted" style={{ marginTop: -6 }}>
            When a site has a list, requesters must pick from it. With no list, they type the value. The site's Site Controller or a DOA Administrator keeps them up to date. Changes apply to new requisitions right away and are recorded in the audit trail.
            {" "}<Link href="/sites">Close</Link>
          </p>
          <div className="row" style={{ alignItems: "flex-start" }}>
            {(["GL", "CC"] as CodeKind[]).map((kind) => {
              const rows = lists.filter((r) => r.kind === kind);
              return (
                <div key={kind} id={kind} style={{ flex: 1, minWidth: 280 }}>
                  <h3>{KIND_LABEL[kind]}s ({rows.length ? rows.length : "free text"})</h3>
                  {rows.length > 0 && (
                    <div style={{ maxHeight: 260, overflow: "auto", marginBottom: 10 }}>
                      <table className="grid">
                        <thead><tr><th>Code</th><th>Description</th></tr></thead>
                        <tbody>{rows.map((r) => <tr key={r.code}><td>{r.code}</td><td>{r.description}</td></tr>)}</tbody>
                      </table>
                    </div>
                  )}
                  {canEditLists ? (
                    <form action={saveSiteCodesAction}>
                      <input type="hidden" name="site" value={listSite.code} />
                      <input type="hidden" name="kind" value={kind} />
                      <label>{rows.length ? "Replace the list" : "Load a list"}: one per line, code then description. Paste from Excel or a CSV.
                        <textarea name="list" rows={6} placeholder={kind === "GL" ? "6110, MRO supplies\n6120, Repairs and maintenance" : "2 SHOP, Shop floor\nADMIN, Administration"}
                          defaultValue={rows.map((r) => (r.description ? `${r.code}\t${r.description}` : r.code)).join("\n")} />
                      </label>
                      <label>Or upload a CSV file (replaces what is pasted above)<input type="file" name="file" accept=".csv,.txt,text/csv,text/plain" /></label>
                      <label>What is changing and why (required)<input name="changeNote" required maxLength={1000} /></label>
                      <div className="row">
                        <button>Save list</button>
                        {rows.length > 0 && <button className="secondary" name="clear" value="1">Remove list (back to free text)</button>}
                      </div>
                    </form>
                  ) : (
                    <p className="muted">Only this site&apos;s Site Controller or a DOA Administrator can change these lists.</p>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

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
