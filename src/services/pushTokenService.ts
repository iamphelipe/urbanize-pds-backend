import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import type { RegisterPushTokenInput } from "../validators/pushTokenValidator";

const pushTokenSelect = {
  id: true,
  platform: true,
  isActive: true,
  lastSeenAt: true,
} satisfies Prisma.PushTokenSelect;

async function registerPushToken(
  userId: string,
  payload: RegisterPushTokenInput,
) {
  const lastSeenAt = new Date();

  return prisma.pushToken.upsert({
    where: {
      expoPushToken: payload.expoPushToken,
    },
    create: {
      userId,
      expoPushToken: payload.expoPushToken,
      platform: payload.platform,
      isActive: true,
      lastSeenAt,
    },
    update: {
      userId,
      platform: payload.platform,
      isActive: true,
      lastSeenAt,
    },
    select: pushTokenSelect,
  });
}

async function unregisterPushToken(userId: string, expoPushToken: string) {
  await prisma.pushToken.updateMany({
    where: {
      userId,
      expoPushToken,
    },
    data: {
      isActive: false,
    },
  });

  return { success: true };
}

export { registerPushToken, unregisterPushToken };
