import assert from "node:assert/strict";
import test from "node:test";
import { NotificationType, Prisma, UserRole } from "@prisma/client";
import { env } from "../src/config/env";
import { buildDemandEmailContent, prepareDemandEmailDelivery } from "../src/services/notificationEmailService";
import { DemandEmailMessage, DemandEmailTransport, DemandEmailTransportError, demandEmailTransport } from "../src/services/demandEmailTransport";
import { ClaimedNotificationEmail, NotificationEmailRepository, processClaimedNotificationEmail, runNotificationEmailWorkerOnce } from "../src/workers/notificationEmailWorker";

const now = new Date("2026-10-13T15:00:00Z");
const requestId = "a00b1234-1111-2222-3333-444444444444";

function delivery(): ClaimedNotificationEmail {
  return {
    id: "email-1", notificationId: "notification", serviceRequestId: requestId, departmentId: "department",
    recipientEmail: "secretary@test.local", senderEmail: "Urbanize <no-reply@test.local>",
    subject: "Nova demanda", text: "Resumo da demanda", html: "<p>Resumo da demanda</p>",
    status: "PROCESSING", attemptCount: 1, nextAttemptAt: now, leaseToken: "lease-1",
    leaseExpiresAt: new Date(now.getTime() + 60_000), lastErrorCode: null, providerMessageId: null,
    completedAt: null, createdAt: now, updatedAt: now,
    notification: { type: NotificationType.SERVICE_REQUEST_ROUTED, municipalityId: "city", user: {
      id: "secretary", email: "secretary@test.local", role: "DEPARTMENT_MANAGER", isActive: true,
      municipalityId: "city", departmentId: "department",
    } },
    serviceRequest: { status: "FORWARDED_TO_DEPARTMENT", municipalityId: "city", departmentId: "department", executors: [] },
  };
}

class MemoryRepository implements NotificationEmailRepository {
  queue: ClaimedNotificationEmail[] = [];
  owns = true;
  failSave = false;
  finishes: Array<{ status: string; code?: string; messageId?: string }> = [];
  retries: Array<{ at: Date; code: string }> = [];
  async claimNext() { return this.queue.shift() ?? null; }
  async ownsLease() { return this.owns; }
  async finish(_delivery: ClaimedNotificationEmail, status: string, _now: Date, code?: string, messageId?: string) {
    if (this.failSave) throw new Error("Persistence unavailable");
    this.finishes.push({ status, code, messageId }); return true;
  }
  async retry(_delivery: ClaimedNotificationEmail, at: Date, code: string) {
    this.retries.push({ at, code }); return true;
  }
}

class CapturingTransport implements DemandEmailTransport {
  calls: Array<{ message: DemandEmailMessage; key: string }> = [];
  error?: Error;
  async send(message: DemandEmailMessage, key: string) {
    this.calls.push({ message, key });
    if (this.error) throw this.error;
    return "provider-id";
  }
}

test("email content uses the right detail route and safely escapes citizen-entered HTML", () => {
  for (const [type, section] of [
    [NotificationType.SERVICE_REQUEST_ROUTED, "requests"],
    [NotificationType.SERVICE_REQUEST_EXECUTOR_ASSIGNED, "assigned-requests"],
  ] as const) {
    const content = buildDemandEmailContent({ type, recipientName: "Responsável <script>bad</script>",
      serviceRequestId: requestId, categoryName: "Iluminação", description: '<img src=x onerror="bad">\n Poste apagado',
      municipalityName: "Cidade", departmentName: "Secretaria", receivedAt: now }, "https://urbanize.example");
    assert.ok(content.text.includes(`https://urbanize.example/dashboard/${section}/${requestId}`));
    assert.ok(content.html.includes(`https://urbanize.example/dashboard/${section}/${requestId}`));
    assert.ok(content.html.includes("&lt;img"));
    assert.ok(!content.html.includes("<script>"));
    assert.ok(!content.html.includes("<img src=x"));
    assert.ok(content.text.includes("13/10/2026, 12:00:00"));
    assert.ok(content.text.includes("Protocolo: a00b1234"));
    assert.ok(!content.subject.includes("\n"));
  }
});

test("only received demand and executor assignment events enqueue emails", async () => {
  let reads = 0;
  const client = { serviceRequest: { findFirst: async () => { reads++; return {
    id: requestId, categoryName: "Iluminação", description: "Poste apagado", municipality: { name: "Cidade" }, department: { name: "Secretaria" },
  }; } } } as unknown as Prisma.TransactionClient;
  const recipient = { id: "secretary", name: "Responsável", email: "secretary@test.local", role: UserRole.DEPARTMENT_MANAGER,
    municipalityId: "city", departmentId: "department" };
  for (const type of Object.values(NotificationType)) {
    if (type === NotificationType.SERVICE_REQUEST_EXECUTOR_ASSIGNED) continue;
    const prepared = await prepareDemandEmailDelivery({ type, municipalityId: "city", data: { serviceRequestId: requestId } }, recipient, client);
    assert.equal(Boolean(prepared), type === NotificationType.SERVICE_REQUEST_ROUTED);
  }
  assert.equal(reads, 1);
  const executor = { ...recipient, id: "executor", role: UserRole.EXECUTOR };
  assert.ok(await prepareDemandEmailDelivery({ type: NotificationType.SERVICE_REQUEST_EXECUTOR_ASSIGNED,
    municipalityId: "city", data: { serviceRequestId: requestId } }, executor, client));
  assert.equal(reads, 2);
  for (const invalid of [{ ...recipient, municipalityId: "other-city" }, { ...recipient, departmentId: null },
    { ...recipient, role: UserRole.CITIZEN }]) {
    assert.equal(await prepareDemandEmailDelivery({ type: NotificationType.SERVICE_REQUEST_ROUTED,
      municipalityId: "city", data: { serviceRequestId: requestId } }, invalid, client), undefined);
  }
  assert.equal(reads, 2);
});

test("successful sends persist provider acceptance and use a stable key and payload", async () => {
  const job = delivery(); const repository = new MemoryRepository(); const transport = new CapturingTransport();
  assert.equal(await processClaimedNotificationEmail(job, repository, transport, now), "sent");
  assert.deepEqual(repository.finishes, [{ status: "SENT", code: undefined, messageId: "provider-id" }]);
  const first = transport.calls[0];
  assert.equal(first.key, "urbanize-demand-email/email-1");
  assert.equal(first.message.to, job.recipientEmail);
  // Simulate provider acceptance followed by a failed DB save, then lease recovery.
  repository.failSave = true;
  await assert.rejects(processClaimedNotificationEmail(job, repository, transport, now), /Persistence unavailable/);
  repository.failSave = false;
  await processClaimedNotificationEmail({ ...job, attemptCount: 2, leaseToken: "new-lease" }, repository, transport, now);
  for (const call of transport.calls) assert.deepEqual(call, first);
});

test("transient errors retry, permanent errors and the attempt limit end delivery", async () => {
  const repository = new MemoryRepository(); const transport = new CapturingTransport();
  transport.error = new DemandEmailTransportError("RESEND_HTTP_429", true);
  assert.equal(await processClaimedNotificationEmail(delivery(), repository, transport, now), "retried");
  assert.equal(repository.retries[0].at.getTime(), now.getTime() + 30_000);
  assert.equal(await processClaimedNotificationEmail({ ...delivery(), attemptCount: 6 }, repository, transport, now), "failed");
  transport.error = new DemandEmailTransportError("RESEND_HTTP_422", false);
  assert.equal(await processClaimedNotificationEmail(delivery(), repository, transport, now), "failed");
  const calls = transport.calls.length;
  assert.equal(await processClaimedNotificationEmail({ ...delivery(), attemptCount: 7 }, repository, transport, now), "failed");
  assert.equal(transport.calls.length, calls);
});

test("inactive, moved, closed and expired deliveries do not send", async () => {
  const jobs = [
    (job: ClaimedNotificationEmail) => { job.notification.user.isActive = false; },
    (job: ClaimedNotificationEmail) => { job.notification.user.email = "new@test.local"; },
    (job: ClaimedNotificationEmail) => { job.notification.user.municipalityId = "other-city"; },
    (job: ClaimedNotificationEmail) => { job.notification.user.departmentId = "other-department"; },
    (job: ClaimedNotificationEmail) => { job.serviceRequest.departmentId = "other-department"; },
    (job: ClaimedNotificationEmail) => { job.notification.user.role = "CITIZEN"; },
    (job: ClaimedNotificationEmail) => { job.serviceRequest.status = "COMPLETED"; },
    (job: ClaimedNotificationEmail) => { job.serviceRequest.status = "CANCELED"; },
    (job: ClaimedNotificationEmail) => { job.notification.type = NotificationType.SERVICE_REQUEST_STATUS_CHANGED; },
    (job: ClaimedNotificationEmail) => { job.createdAt = new Date(now.getTime() - 23 * 60 * 60_000); },
    (job: ClaimedNotificationEmail) => { job.notification.type = NotificationType.SERVICE_REQUEST_EXECUTOR_ASSIGNED;
      job.notification.user.role = "EXECUTOR"; },
  ];
  for (const mutate of jobs) {
    const job = delivery(); mutate(job);
    const repository = new MemoryRepository(); const transport = new CapturingTransport();
    assert.equal(await processClaimedNotificationEmail(job, repository, transport, now), "skipped");
    assert.equal(transport.calls.length, 0);
  }
});

test("an active assigned executor receives an email even after starting the task", async () => {
  const job = delivery(); job.notification.type = NotificationType.SERVICE_REQUEST_EXECUTOR_ASSIGNED;
  job.notification.user.role = "EXECUTOR"; job.serviceRequest.status = "IN_PROGRESS";
  job.serviceRequest.executors = [{ executorId: job.notification.user.id }];
  assert.equal(await processClaimedNotificationEmail(job, new MemoryRepository(), new CapturingTransport(), now), "sent");
});

test("an old worker cannot send after losing its lease", async () => {
  const repository = new MemoryRepository(); repository.owns = false;
  const transport = new CapturingTransport();
  assert.equal(await processClaimedNotificationEmail(delivery(), repository, transport, now), "ignored");
  assert.equal(transport.calls.length, 0);
});

test("worker claims and processes queued deliveries without sending unrelated events", async () => {
  const repository = new MemoryRepository(); repository.queue.push(delivery());
  const transport = new CapturingTransport();
  const result = await runNotificationEmailWorkerOnce(repository, transport, () => now);
  assert.deepEqual(result, { claimed: 1, sent: 1, failed: 0, skipped: 0, retried: 0, ignored: 0 });
});

test("Resend transport uses the saved content, key, bounded timeout and error classification", async (context) => {
  const originalFetch = globalThis.fetch;
  const previousTransport = env.MAIL_TRANSPORT;
  env.MAIL_TRANSPORT = "resend";
  context.after(() => { globalThis.fetch = originalFetch; env.MAIL_TRANSPORT = previousTransport; });
  const message = { from: "Urbanize <no-reply@test.local>", to: "recipient@test.local", subject: "Demanda", text: "Texto", html: "<p>Texto</p>" };
  globalThis.fetch = async (url, options) => {
    assert.equal(url, "https://api.resend.com/emails");
    assert.equal(new Headers(options?.headers).get("Idempotency-Key"), "stable-key");
    assert.deepEqual(JSON.parse(String(options?.body)), { ...message, to: [message.to] });
    assert.ok(options?.signal);
    return Response.json({ id: "resend-id" });
  };
  assert.equal(await demandEmailTransport.send(message, "stable-key"), "resend-id");
  for (const [status, retryable] of [[429, true], [500, true], [422, false], [401, false]] as const) {
    globalThis.fetch = async () => Response.json({ name: "provider_error" }, { status });
    await assert.rejects(demandEmailTransport.send(message, "stable-key"), (error: unknown) =>
      error instanceof DemandEmailTransportError && error.retryable === retryable);
  }
  env.MAIL_TRANSPORT = "noop";
  globalThis.fetch = async () => { throw new Error("No request should be sent"); };
  await assert.rejects(demandEmailTransport.send(message, "stable-key"), (error: unknown) =>
    error instanceof DemandEmailTransportError && error.code === "MAIL_TRANSPORT_DISABLED");
});
