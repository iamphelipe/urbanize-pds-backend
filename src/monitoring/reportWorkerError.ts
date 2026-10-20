import * as Sentry from "@sentry/node";

type WorkerContext = Record<
  string,
  string | number | boolean | null | undefined
>;

export function reportWorkerError(
  worker: string,
  error: unknown,
  context: WorkerContext = {},
) {
  const exception =
    error instanceof Error
      ? error
      : new Error(`Erro desconhecido no worker ${worker}`);

  Sentry.captureException(exception, {
    tags: {
      component: "worker",
      worker,
    },
    extra: Object.fromEntries(
      Object.entries(context).filter(([, value]) => value !== undefined),
    ),
  });
}
