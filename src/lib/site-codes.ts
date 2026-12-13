/** Per-site GL account and cost center lists. Pure helpers, no database access. */

export type CodeKind = "GL" | "CC";
export interface SiteCodeRow { code: string; description: string }

export const KIND_LABEL: Record<CodeKind, string> = { GL: "GL account", CC: "Cost center" };
export const MAX_CODES = 5000;

/** How the value is stored on the PO: the code, then its description if it has one. */
export const codeLabel = (r: SiteCodeRow) => (r.description ? `${r.code} ${r.description}` : r.code);

/** Splits one CSV line, honouring double quotes ("Repairs, misc"). */
function splitCsv(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { out.push(cur); cur = ""; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

/**
 * Reads a pasted or uploaded list: one code per line, then an optional description.
 * Accepts comma-separated (CSV), tab-separated (pasted from Excel) or just codes.
 * A first line that looks like column headings is skipped.
 */
export function parseCodeList(text: string): { rows: SiteCodeRow[]; errors: string[] } {
  const rows: SiteCodeRow[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  lines.forEach((raw, i) => {
    if (!raw.trim()) return;
    const cells = (raw.includes("\t") ? raw.split("\t") : splitCsv(raw)).map((c) => c.trim());
    const code = cells[0] ?? "";
    const description = cells.slice(1).filter(Boolean).join(" ").replace(/\s+/g, " ");
    if (i === 0 && /^(gl|code|account|cost ?cent(er|re)|cc)\b/i.test(code) && !/\d/.test(code)) return;
    const n = i + 1;
    if (!code) return void errors.push(`Line ${n}: the code is blank`);
    if (code.length > 50) return void errors.push(`Line ${n}: code "${code.slice(0, 20)}…" is longer than 50 characters`);
    if (description.length > 150) return void errors.push(`Line ${n}: description is longer than 150 characters`);
    const key = code.toUpperCase();
    if (seen.has(key)) return void errors.push(`Line ${n}: ${code} is listed twice`);
    seen.add(key);
    rows.push({ code, description });
  });
  if (rows.length > MAX_CODES) errors.push(`At most ${MAX_CODES.toLocaleString("en-US")} codes per list`);
  return { rows, errors };
}

/**
 * Finds what the requester picked in the site's list. Accepts the code alone or the stored label
 * ("6110 MRO supplies"), ignoring case and extra spaces. Returns the row, or null if it isn't on the list.
 */
export function findCode(list: SiteCodeRow[], value: string): SiteCodeRow | null {
  const v = value.trim().replace(/\s+/g, " ").toUpperCase();
  if (!v) return null;
  return list.find((r) => r.code.toUpperCase() === v || codeLabel(r).toUpperCase() === v) ?? null;
}

/** What changed between the old and new list, for the audit trail. */
export function diffCodes(before: SiteCodeRow[], after: SiteCodeRow[]) {
  const b = new Map(before.map((r) => [r.code, r.description]));
  const a = new Map(after.map((r) => [r.code, r.description]));
  return {
    added: after.filter((r) => !b.has(r.code)).map((r) => r.code),
    removed: before.filter((r) => !a.has(r.code)).map((r) => r.code),
    renamed: after.filter((r) => b.has(r.code) && b.get(r.code) !== r.description).map((r) => r.code),
  };
}

/** DOA Administrators can edit any site's lists; a Site Controller can edit their own site's. */
export const canEditSiteCodes = (actor: { roles: { role: string; siteId?: string | null }[] }, siteId: string) =>
  actor.roles.some((r) => r.role === "DOA_ADMIN" || (r.role === "SITE_CONTROLLER" && r.siteId === siteId));
