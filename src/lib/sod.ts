// Who may act on an approval step. Pure so the segregation-of-duties rules can be unit tested.

export interface Assignment {
  userId: string;
  role: string;
  siteId: string | null;
  /** Set for BU-level roles: the BU this person approves for. */
  bu?: string | null;
}

export interface ActiveDelegation {
  delegatorId: string;
  delegateId: string;
  startsOn: Date;
  endsOn: Date;
  revokedAt: Date | null;
}

export interface StepContext {
  role: string;
  status: string;
  siteId: string;
  /** Business unit of the PO's site. */
  siteBu: string;
  requesterId: string;
  /** Users who already signed another step on this PO. */
  priorSignerIds: string[];
}

export type ActDecision =
  | { ok: true; onBehalfOfId: string | null }
  | { ok: false; reason: string };

/** Site roles match the site; BU roles match the site's BU; other roles cover every site. */
export const covers = (x: Assignment, siteId: string, siteBu: string) =>
  (x.siteId === null || x.siteId === siteId) && (!x.bu || x.bu === siteBu);

const holds = (a: Assignment[], userId: string, role: string, siteId: string, siteBu: string) =>
  a.some((x) => x.userId === userId && x.role === role && covers(x, siteId, siteBu));

/** The company's calendar date (YYYY-MM-DD). Delegations start and end on whole local days, not UTC days. */
export const APP_TIMEZONE = process.env.APP_TIMEZONE || "America/New_York";
export const appToday = (now = new Date()) => now.toLocaleDateString("en-CA", { timeZone: APP_TIMEZONE });

/** Same-day comparison on calendar dates (delegations are whole days, inclusive). */
export function delegationActive(d: ActiveDelegation, today: Date): boolean {
  if (d.revokedAt) return false;
  const t = appToday(today);
  return d.startsOn.toISOString().slice(0, 10) <= t && t <= d.endsOn.toISOString().slice(0, 10);
}

export function canAct(
  userId: string,
  step: StepContext,
  assignments: Assignment[],
  delegations: ActiveDelegation[],
  today: Date,
): ActDecision {
  if (step.status !== "PENDING") return { ok: false, reason: "This step is not waiting for approval" };
  // SOX: no self-approval, directly or through a delegation.
  if (userId === step.requesterId) return { ok: false, reason: "You raised this PO, so you cannot approve it" };
  // SOX: one person, one signature per PO, so two approval levels are never the same individual.
  if (step.priorSignerIds.includes(userId))
    return { ok: false, reason: "You already approved another level of this PO" };

  if (holds(assignments, userId, step.role, step.siteId, step.siteBu)) return { ok: true, onBehalfOfId: null };

  const viaDelegation = delegations.find(
    (d) =>
      d.delegateId === userId &&
      delegationActive(d, today) &&
      d.delegatorId !== step.requesterId &&
      !step.priorSignerIds.includes(d.delegatorId) &&
      holds(assignments, d.delegatorId, step.role, step.siteId, step.siteBu),
  );
  if (viaDelegation) return { ok: true, onBehalfOfId: viaDelegation.delegatorId };

  return { ok: false, reason: "You do not hold this DOA role for this site or its business unit, and have no active delegation for it" };
}

/**
 * Extra reviewers who still add something on a PO: not the people who raised it, not anyone who has
 * already signed it, and not anyone who holds a DOA role on another step of the route (they see it
 * as an approver anyway). When none are left, the review step is skipped.
 */
export function reviewersLeft(
  reviewerIds: string[],
  assignments: Assignment[],
  routeRoles: string[],
  siteId: string,
  siteBu: string,
  excludeIds: string[],
): string[] {
  return [...new Set(reviewerIds)].filter(
    (id) => !excludeIds.includes(id) && !routeRoles.some((role) => holds(assignments, id, role, siteId, siteBu)),
  );
}
