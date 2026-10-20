import {
  Expo,
  type ExpoPushMessage,
  type ExpoPushReceipt,
  type ExpoPushReceiptId,
  type ExpoPushTicket,
} from "expo-server-sdk";

import { env } from "../config/env";

export interface ExpoPushTransport {
  isExpoPushToken(token: unknown): boolean;
  chunkPushNotifications(messages: ExpoPushMessage[]): ExpoPushMessage[][];
  sendPushNotificationsAsync(
    messages: ExpoPushMessage[],
  ): Promise<ExpoPushTicket[]>;
  chunkPushNotificationReceiptIds(
    receiptIds: ExpoPushReceiptId[],
  ): ExpoPushReceiptId[][];
  getPushNotificationReceiptsAsync(
    receiptIds: ExpoPushReceiptId[],
  ): Promise<Record<string, ExpoPushReceipt>>;
}

class ExpoSdkTransport implements ExpoPushTransport {
  constructor(private readonly client: Expo) {}

  isExpoPushToken(token: unknown) {
    return Expo.isExpoPushToken(token);
  }

  chunkPushNotifications(messages: ExpoPushMessage[]) {
    return this.client.chunkPushNotifications(messages);
  }

  sendPushNotificationsAsync(messages: ExpoPushMessage[]) {
    return this.client.sendPushNotificationsAsync(messages);
  }

  chunkPushNotificationReceiptIds(receiptIds: ExpoPushReceiptId[]) {
    return this.client.chunkPushNotificationReceiptIds(receiptIds);
  }

  getPushNotificationReceiptsAsync(receiptIds: ExpoPushReceiptId[]) {
    return this.client.getPushNotificationReceiptsAsync(receiptIds);
  }
}

function createExpoPushTransport(accessToken = env.EXPO_ACCESS_TOKEN) {
  const client = accessToken
    ? new Expo({ accessToken })
    : new Expo();

  return new ExpoSdkTransport(client);
}

export const expoPushTransport = createExpoPushTransport();

export { createExpoPushTransport };
export type {
  ExpoPushMessage,
  ExpoPushReceipt,
  ExpoPushTicket,
};
