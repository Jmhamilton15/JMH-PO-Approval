import { cookies } from "next/headers";
import { prisma } from "./db";

// Prototype only: the demo role switcher stores the chosen user in a cookie.
// Production would take identity from company SSO (e.g. Microsoft Entra ID).
export async function currentUser() {
  const id = (await cookies()).get("uid")?.value;
  const user = id ? await prisma.user.findUnique({ where: { id }, include: { roles: { include: { site: true } } } }) : null;
  return user ?? (await prisma.user.findFirst({ orderBy: { name: "asc" }, include: { roles: { include: { site: true } } } }));
}

export async function requireUser() {
  const u = await currentUser();
  if (!u) throw new Error("No users. Run npm run db:reset to load demo data.");
  return u;
}
