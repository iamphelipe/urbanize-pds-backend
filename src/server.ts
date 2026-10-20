import "./instrument";
import { createServer } from "node:http";

import { app } from "./app";

import { env } from "./config/env";
import { initializeSupportRealtime } from "./realtime/supportRealtime";
import {
  startCitizenAccountDeletionWorker,
} from "./workers/citizenAccountDeletionWorker";
import { startPushNotificationWorker } from "./workers/pushNotificationWorker";
import { startMediaStorageWorker } from "./workers/mediaStorageWorker";
import { startNotificationEmailWorker } from "./workers/notificationEmailWorker";

const PORT = env.PORT;
const httpServer = createServer(app);

initializeSupportRealtime(httpServer);

httpServer.listen(PORT, () => {
  console.log(`🚀 Server running on port ${PORT}`);
  startCitizenAccountDeletionWorker();
  startPushNotificationWorker();
  startMediaStorageWorker();
  startNotificationEmailWorker();
});
