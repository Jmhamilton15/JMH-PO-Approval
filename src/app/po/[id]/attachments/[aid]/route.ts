import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/session";
import { userCanViewPo } from "@/lib/access";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string; aid: string }> }) {
  const { id, aid } = await params;
  if (!(await userCanViewPo(await requireUser(), id))) return new Response("Not found", { status: 404 });
  const a = await prisma.attachment.findFirst({ where: { id: aid, poId: id } });
  if (!a) return new Response("Not found", { status: 404 });
  const name = a.fileName.replace(/["\\\r\n]/g, "_");
  // Always downloaded, never rendered inline, so an uploaded file can't run in the app's pages.
  return new Response(new Uint8Array(a.data), {
    headers: {
      "Content-Type": a.contentType || "application/octet-stream",
      "Content-Disposition": `attachment; filename="${name}"; filename*=UTF-8''${encodeURIComponent(a.fileName)}`,
      "X-Content-Type-Options": "nosniff",
      "Content-Length": String(a.size),
    },
  });
}
