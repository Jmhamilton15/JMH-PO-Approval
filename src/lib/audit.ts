import { createHash } from "node:crypto";
import { prisma, Tx } from "./db";

const GENESIS = "0".repeat(64);

function canonical(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  return `{${Object.keys(v as object)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
    .join(",")}}`;
}

export function hashEvent(prevHash: string, e: { at: Date; actorId: string | null; actor: string; entity: string; entityId: string; action: string; data: unknown }) {
  return createHash("sha256")
    .update(prevHash + canonical({ ...e, at: e.at.toISOString() }))
    .digest("hex");
}

/**
 * Appends an audit event inside the caller's transaction. An advisory lock serialises writers so
 * the hash chain never forks. Each event's hash covers the previous hash, so any edit to history
 * breaks verification from that point on.
 */
export async function audit(
  tx: Tx,
  e: { actorId: string | null; actor: string; entity: string; entityId: string; action: string; data?: unknown },
) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(724001)`;
  const last = await tx.auditEvent.findFirst({ orderBy: { id: "desc" }, select: { hash: true } });
  const prevHash = last?.hash ?? GENESIS;
  const at = new Date();
  const data = JSON.parse(JSON.stringify(e.data ?? {})) as object;
  const hash = hashEvent(prevHash, { at, actorId: e.actorId, actor: e.actor, entity: e.entity, entityId: e.entityId, action: e.action, data });
  await tx.auditEvent.create({ data: { at, actorId: e.actorId, actor: e.actor, entity: e.entity, entityId: e.entityId, action: e.action, data, prevHash, hash } });
}

export async function verifyChain(): Promise<{ ok: boolean; checked: number; brokenAt?: number }> {
  const events = await prisma.auditEvent.findMany({ orderBy: { id: "asc" } });
  let prev = GENESIS;
  for (const ev of events) {
    const h = hashEvent(prev, { at: ev.at, actorId: ev.actorId, actor: ev.actor, entity: ev.entity, entityId: ev.entityId, action: ev.action, data: ev.data });
    if (ev.prevHash !== prev || ev.hash !== h) return { ok: false, checked: events.length, brokenAt: ev.id };
    prev = ev.hash;
  }
  return { ok: true, checked: events.length };
}
