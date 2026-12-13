// Change order rules. Pure so they can be unit tested.

export interface SimpleLine {
  qty: number;
  uom: string;
  partNo?: string | null;
  description: string;
  unitPrice: number;
}

const key = (l: SimpleLine) =>
  [l.partNo?.trim().toLowerCase() ?? "", l.description.trim().toLowerCase(), l.uom.trim().toLowerCase(), Math.round(l.unitPrice * 10000)].join("|");

export const linesTotal = (ls: SimpleLine[]) => Math.round(ls.reduce((s, l) => s + Math.round(l.qty * l.unitPrice * 100) / 100, 0) * 100) / 100;

/**
 * True when the change only lowers quantities or removes lines of items already approved, at the
 * same prices. That can never need more authority, so it applies without re-approval.
 */
export function isPureReduction(before: SimpleLine[], after: SimpleLine[]): boolean {
  if (!after.length) return false;
  const available = new Map<string, number>();
  for (const l of before) available.set(key(l), (available.get(key(l)) ?? 0) + l.qty);
  for (const l of after) {
    const left = available.get(key(l));
    if (left === undefined || l.qty > left + 1e-9) return false;
    available.set(key(l), left - l.qty);
  }
  return linesTotal(after) < linesTotal(before);
}

export function sameLines(before: SimpleLine[], after: SimpleLine[]): boolean {
  if (before.length !== after.length) return false;
  const a = before.map((l) => `${key(l)}#${l.qty}`).sort();
  const b = after.map((l) => `${key(l)}#${l.qty}`).sort();
  return a.every((x, i) => x === b[i]);
}
