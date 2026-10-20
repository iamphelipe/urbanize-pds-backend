import { reportWorkerError } from "../monitoring/reportWorkerError";
import { processAppleTokenRevocations } from "../services/appleTokenRevocationService";
import { env } from "../config/env";
import { deleteDueCitizenAccounts } from "../services/citizenAccountDeletionService";

const ACCOUNT_DELETION_INTERVAL_MS =
  15 * 60 * 1000;

let workerTimer:
  | ReturnType<typeof setInterval>
  | undefined;
let workerIsRunning = false;

async function runCitizenAccountDeletionWorker() {
  if (workerIsRunning) {
    return;
  }

  workerIsRunning = true;
  const startedAt = Date.now();

  try {
    const result = await deleteDueCitizenAccounts();
    await processAppleTokenRevocations();

    console.log(
      "[AccountDeletion] Execução concluída",
      {
        executedAt: new Date().toISOString(),
        durationMs: Date.now() - startedAt,
        deletedCount: result.deletedCount,
        failedCount: result.failedCount,
      },
    );
  } catch (error) {
    reportWorkerError("citizen-account-deletion", error);

    console.error(
      "[AccountDeletion] Falha no worker de exclusão",
      error,
    );
  } finally {
    workerIsRunning = false;
  }
}

export function startCitizenAccountDeletionWorker() {
  if (
    env.NODE_ENV === "test" ||
    workerTimer
  ) {
    return;
  }

  console.log("[AccountDeletion] Worker iniciado", {
    intervalMinutes:
      ACCOUNT_DELETION_INTERVAL_MS /
      (60 * 1000),
  });

  void runCitizenAccountDeletionWorker();

  workerTimer = setInterval(() => {
    void runCitizenAccountDeletionWorker();
  }, ACCOUNT_DELETION_INTERVAL_MS);

  workerTimer.unref();
}
