// Delegation of Authority routing engine. Pure functions only, so the rules can be unit tested
// and reviewed without a database. Amounts are handled in whole cents to avoid float errors.

export type SpendType = "DIRECT" | "INDIRECT";

export const ROLE_LABELS: Record<string, string> = {
  BUYER: "Buyer",
  LOCAL_PURCHASING_MGR: "Local Purchasing Manager",
  SITE_PURCHASING_MGR: "Site Purchasing Manager / Supervisor",
  SITE_CONTROLLER: "Financial Controller (Site)",
  PLANT_GM: "Plant Manager (General Manager)",
  REGIONAL_SCM: "Regional Supply Chain Manager",
  BU_CFO: "BU CFO",
  BU_PRESIDENT: "BU President/VP",
  FT_CFO: "FT CFO",
  FT_PRESIDENT: "FT President",
  ITT_CFO: "ITT CFO",
  ITT_CEO: "ITT CEO",
  FT_LEGAL: "FT Legal",
  BOARD: "Board of Directors",
  DOA_ADMIN: "DOA Administrator",
  SITE_MEMBER: "Site member (sees the site's POs)",
  SITE_REVIEWER: "Extra reviewer (can hold, can't approve)",
};

/**
 * Not a DOA role. A site can add an extra reviewer to POs above an amount it sets. The reviewer
 * can pass the PO on or send it back for information, but has no approval authority.
 */
export const REVIEWER_ROLE = "SITE_REVIEWER";

/** Roles marked "(If applicable)" in the DOA. A site turns them on in its settings. */
export const OPTIONAL_ROLES = ["LOCAL_PURCHASING_MGR", "SITE_PURCHASING_MGR", "REGIONAL_SCM"];

export interface MatrixEntry {
  role: string;
  /** Maximum amount (USD) this role can approve. */
  limit: number;
}

export interface SiteRules {
  /** Optional roles that exist at this site. */
  optionalRoles: string[];
  /** Stricter local limits. An override may only lower a limit, never raise it. */
  limitOverrides: Partial<Record<SpendType, Record<string, number>>>;
  /** POs above this amount also go to the site's extra reviewer. Unset means no extra review. */
  reviewAbove?: number;
}

export interface DoaConfig {
  /** Purchases above this amount need Board approval after every matrix role. */
  boardThreshold: number;
  /** Ordered lowest authority first, matching the DOA's bottom-up row order. */
  matrices: Record<SpendType, MatrixEntry[]>;
  sites: Record<string, SiteRules>;
}

/** Limits from Flow Technologies DOA Matrix v5 (18 May 2026). */
export const FT_DOA_V5: Omit<DoaConfig, "sites"> = {
  boardThreshold: 10_000_000,
  matrices: {
    DIRECT: [
      { role: "BUYER", limit: 50_000 },
      { role: "LOCAL_PURCHASING_MGR", limit: 100_000 },
      { role: "SITE_CONTROLLER", limit: 250_000 },
      { role: "PLANT_GM", limit: 250_000 },
      { role: "REGIONAL_SCM", limit: 500_000 },
      { role: "BU_CFO", limit: 500_000 },
      { role: "BU_PRESIDENT", limit: 1_000_000 },
      { role: "FT_CFO", limit: 2_000_000 },
      { role: "FT_PRESIDENT", limit: 2_000_000 },
      { role: "ITT_CFO", limit: 5_000_000 },
      { role: "ITT_CEO", limit: 10_000_000 },
    ],
    INDIRECT: [
      { role: "SITE_PURCHASING_MGR", limit: 2_000 },
      { role: "SITE_CONTROLLER", limit: 10_000 },
      { role: "PLANT_GM", limit: 25_000 },
      { role: "BU_CFO", limit: 50_000 },
      { role: "BU_PRESIDENT", limit: 100_000 },
      { role: "FT_CFO", limit: 250_000 },
      { role: "FT_PRESIDENT", limit: 500_000 },
      { role: "ITT_CFO", limit: 1_000_000 },
      { role: "ITT_CEO", limit: 10_000_000 },
    ],
  },
};

export interface RouteInput {
  spendType: SpendType;
  /** Amount used for routing: total commitment, plus related POs when aggregation applies. */
  amount: number;
  siteCode: string;
  isIntercompany: boolean;
  isLegal: boolean;
}

export interface RouteStep {
  role: string;
  limit: number | null;
  reason: string;
}

export const toCents = (n: number) => Math.round(n * 100);

/** The matrix that applies at a site after optional roles and stricter local limits. */
export function effectiveMatrix(config: DoaConfig, spendType: SpendType, siteCode: string): MatrixEntry[] {
  const site = config.sites[siteCode] ?? { optionalRoles: [], limitOverrides: {} };
  const overrides = site.limitOverrides?.[spendType] ?? {};
  return config.matrices[spendType]
    .filter((e) => !OPTIONAL_ROLES.includes(e.role) || site.optionalRoles.includes(e.role))
    .map((e) => {
      const o = overrides[e.role];
      // The more conservative of the FT and local limit is enforced.
      return { role: e.role, limit: o !== undefined ? Math.min(o, e.limit) : e.limit };
    });
}

/**
 * Required approvers, in order. Per the DOA: every role whose limit is below the amount approves,
 * plus every role at the first limit that covers the amount (shared limits all approve).
 */
export function computeRoute(config: DoaConfig, input: RouteInput): RouteStep[] {
  let matrix = effectiveMatrix(config, input.spendType, input.siteCode);
  const amount = toCents(input.amount);

  // Footnote 1: intercompany transactions do not require approval past the Plant / General Manager.
  if (input.isIntercompany) {
    const gm = matrix.findIndex((e) => e.role === "PLANT_GM");
    if (gm >= 0) matrix = matrix.slice(0, gm + 1);
  }

  // A local override can make limits non-monotonic, so evaluate by limit, then keep DOA order.
  const covering = matrix.filter((e) => toCents(e.limit) >= amount).map((e) => e.limit);
  const coverLimit = covering.length ? Math.min(...covering) : null;

  const steps: RouteStep[] = matrix
    .filter((e) => coverLimit === null || e.limit <= coverLimit)
    .sort((a, b) => a.limit - b.limit)
    .map((e) => ({
      role: e.role,
      limit: e.limit,
      reason:
        coverLimit !== null && e.limit === coverLimit
          ? `Final DOA approval (limit ${fmtUsd(e.limit)})`
          : `Amount exceeds this role's ${fmtUsd(e.limit)} limit`,
    }));

  if (coverLimit === null && input.isIntercompany && steps.length) {
    steps[steps.length - 1].reason = "Final approval: intercompany stops at Plant / General Manager";
  }

  const reviewAbove = config.sites[input.siteCode]?.reviewAbove;
  if (reviewAbove !== undefined && reviewAbove !== null && amount > toCents(reviewAbove) && steps.length) {
    // After the site's approvers and before BU, regional, FT or ITT approvers. When the route ends
    // at the site, just before the final approver, so the reviewer sees it before it is issued.
    const firstAboveSite = steps.findIndex((s) => !SITE_ROLES.includes(s.role));
    const at = firstAboveSite >= 0 ? firstAboveSite : steps.length - 1;
    steps.splice(at, 0, { role: REVIEWER_ROLE, limit: null, reason: `Extra site review for POs over ${fmtUsd(reviewAbove)} (can hold, can't approve)` });
  }

  if (!input.isIntercompany && amount > toCents(config.boardThreshold)) {
    steps.push({ role: "BOARD", limit: null, reason: `Purchases over ${fmtUsd(config.boardThreshold)} require Board approval` });
  }

  if (input.isLegal) {
    steps.push({ role: "FT_LEGAL", limit: null, reason: "All legal expenses must also be approved by FT Legal" });
  }

  return steps;
}

/** Validates a proposed DOA config. Returns a list of problems; empty means valid. */
export function validateConfig(config: DoaConfig): string[] {
  const errors: string[] = [];
  for (const st of ["DIRECT", "INDIRECT"] as SpendType[]) {
    const m = config.matrices[st];
    if (!m?.length) errors.push(`${st} matrix is empty`);
    m?.forEach((e) => {
      if (!(e.limit >= 0)) errors.push(`${st} ${e.role}: limit must be zero or more`);
    });
    for (let i = 1; i < (m?.length ?? 0); i++) {
      if (m[i].limit < m[i - 1].limit) errors.push(`${st}: ${m[i].role} has a lower limit than ${m[i - 1].role} below it`);
    }
  }
  for (const [code, site] of Object.entries(config.sites)) {
    for (const st of ["DIRECT", "INDIRECT"] as SpendType[]) {
      for (const [role, lim] of Object.entries(site.limitOverrides?.[st] ?? {})) {
        const base = config.matrices[st].find((e) => e.role === role);
        if (!base) errors.push(`Site ${code}: ${role} is not in the ${st} matrix`);
        else if (lim > base.limit) errors.push(`Site ${code}: ${st} ${role} local limit ${fmtUsd(lim)} is higher than FT's ${fmtUsd(base.limit)}; local limits can only be stricter`);
      }
    }
    if (site.reviewAbove !== undefined && site.reviewAbove !== null && !(Number.isFinite(site.reviewAbove) && site.reviewAbove >= 0))
      errors.push(`Site ${code}: the extra review amount must be zero or more`);
  }
  return errors;
}

export function fmtUsd(n: number): string {
  return n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: n % 1 ? 2 : 0 });
}

/** Roles held for one business unit: they approve only at sites in that BU. */
export const BU_ROLES = ["BU_CFO", "BU_PRESIDENT"];

/** Roles held at one site. All other roles cover every site (BU, FT, ITT level). */
export const SITE_ROLES = ["BUYER", "LOCAL_PURCHASING_MGR", "SITE_PURCHASING_MGR", "SITE_CONTROLLER", "PLANT_GM", "SITE_MEMBER", "SITE_REVIEWER"];
