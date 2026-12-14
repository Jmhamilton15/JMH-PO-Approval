export const usd = (n: number | string | { toString(): string }) =>
  Number(n.toString()).toLocaleString("en-US", { style: "currency", currency: "USD" });
export const usd0 = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
export const dt = (d: Date | null | undefined) =>
  d ? d.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "America/New_York" }) : "";
export const dOnly = (d: Date | null | undefined) =>
  d ? d.toLocaleDateString("en-US", { dateStyle: "medium", timeZone: "UTC" }) : "";

export const STATUS_CLASS: Record<string, string> = {
  PENDING: "tag amber",
  APPROVED: "tag green",
  REVIEWED: "tag blue",
  REJECTED: "tag red",
  CANCELLED: "tag gray",
  WAITING: "tag gray",
  SKIPPED: "tag gray",
  ACTIVE: "tag green",
  SUPERSEDED: "tag gray",
  APPLIED: "tag green",
  WITHDRAWN: "tag gray",
};

/** Audit event detail as readable "key: value" pairs. */
export const fmtData = (d: unknown) =>
  Object.entries((d ?? {}) as Record<string, unknown>)
    .filter(([, v]) => v !== null && v !== "" && !(Array.isArray(v) && !v.length))
    .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(" → ") : typeof v === "object" ? JSON.stringify(v) : v}`)
    .join(" · ");
