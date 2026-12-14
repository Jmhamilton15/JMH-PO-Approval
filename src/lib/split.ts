// Split-purchase detection. Pure so it can be unit tested.
import { computeRoute, DoaConfig, REVIEWER_ROLE, RouteInput } from "./doa";

export const SPLIT_WINDOW_DAYS = 30;

export interface SplitCheck {
  combinedAmount: number;
  aloneFinalRole: string;
  combinedFinalRole: string;
  others: { reqNumber: string; total: number }[];
}

const matrixSteps = (config: DoaConfig, input: RouteInput) =>
  computeRoute(config, input).filter((s) => s.role !== "FT_LEGAL" && s.role !== REVIEWER_ROLE);

/**
 * Flags a PO when it and other recent POs to the same vendor would, together, need more approvers
 * than this PO needs on its own.
 */
export function detectSplit(config: DoaConfig, input: RouteInput, others: { reqNumber: string; total: number }[]): SplitCheck | null {
  if (!others.length) return null;
  const combinedAmount = Math.round((input.amount + others.reduce((s, o) => s + o.total, 0)) * 100) / 100;
  const alone = matrixSteps(config, input);
  const combined = matrixSteps(config, { ...input, amount: combinedAmount });
  if (combined.length <= alone.length) return null;
  return {
    combinedAmount,
    aloneFinalRole: alone.at(-1)?.role ?? "",
    combinedFinalRole: combined.at(-1)?.role ?? "",
    others,
  };
}
