import { prisma } from "../lib/prisma";
import { revokeAppleRefreshToken } from "./appleIdentityService";

export async function processAppleTokenRevocations(revoke = revokeAppleRefreshToken) {
  const tasks = await prisma.appleTokenRevocationTask.findMany({ where: { nextAttemptAt: { lte: new Date() } }, orderBy: { nextAttemptAt: "asc" }, take: 25 });
  let revokedCount = 0;
  for (const task of tasks) {
    const claim = await prisma.appleTokenRevocationTask.updateMany({
      where: { id: task.id, nextAttemptAt: task.nextAttemptAt, attempts: task.attempts },
      data: { nextAttemptAt: new Date(Date.now() + 5 * 60 * 1000), attempts: { increment: 1 } },
    });
    if (claim.count !== 1) continue;
    try {
      await revoke(task.tokenEncrypted);
      await prisma.appleTokenRevocationTask.deleteMany({ where: { id: task.id } });
      revokedCount += 1;
    } catch {
      await prisma.appleTokenRevocationTask.updateMany({ where: { id: task.id }, data: { nextAttemptAt: new Date(Date.now() + Math.min(60, 2 ** Math.min(task.attempts, 6)) * 60_000) } });
      // Never log a token, key, or provider response.
      console.error("[AppleAuth] Revogação será repetida", { taskId: task.id });
    }
  }
  return { revokedCount };
}
