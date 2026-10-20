import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { maxUploadedImageFileSizeBytes } from "../src/config/uploadLimits";
import {
  ImageStorageError,
  UploadImageInput,
} from "../src/storage/imageStorage";
import { LocalImageStorage } from "../src/storage/localImageStorage";
import {
  imageUrlPathToObjectKey,
  serviceRequestImageUrlToObjectKey,
  validateImageObjectKey,
} from "../src/storage/objectKey";
import { SupabaseImageStorage } from "../src/storage/supabaseImageStorage";

const image: UploadImageInput = {
  objectKey: "request-image.jpg",
  data: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
  contentType: "image/jpeg",
};

const modernSecretKey = "sb_secret_test-only";
const legacyServiceRoleJwt = "eyJhbGciOiJIUzI1NiJ9.test.signature";

function assertStorageError(
  error: unknown,
  code: ImageStorageError["code"],
) {
  assert.ok(error instanceof ImageStorageError);
  assert.equal(error.code, code);

  return true;
}

function assertSupabaseServerSideHeaders(headers: Headers) {
  assert.equal(headers.get("apikey"), modernSecretKey);
  assert.equal(headers.has("authorization"), false);
}

describe("image object keys", () => {
  it("converts the existing request and completion URL formats", () => {
    assert.equal(
      imageUrlPathToObjectKey("/uploads/request_01-a.jpg"),
      "request_01-a.jpg",
    );
    assert.equal(
      imageUrlPathToObjectKey(
        "/uploads/service-request-completions/completion_01.webp",
      ),
      "service-request-completions/completion_01.webp",
    );
  });

  it("rejects traversal, absolute paths and unexpected prefixes", () => {
    const invalidValues = [
      "../secret.jpg",
      "service-request-completions/../secret.jpg",
      "service-request-completions/nested/image.jpg",
      "another-prefix/image.jpg",
      "/absolute.jpg",
      "C:\\absolute.jpg",
      "https://other-bucket.example/image.jpg",
      "bucket/image.jpg",
      "image.jpg?download=1",
      "image.jpg#fragment",
      "%2e%2e%2fsecret.jpg",
      "image.svg",
      "image.jpg\0.png",
    ];

    for (const value of invalidValues) {
      assert.throws(
        () => validateImageObjectKey(value),
        (error) => assertStorageError(error, "INVALID_INPUT"),
      );
    }

    assert.throws(
      () => imageUrlPathToObjectKey("/public/image.jpg"),
      (error) => assertStorageError(error, "INVALID_INPUT"),
    );
  });

  it("never maps a completion URL as an original request image", () => {
    assert.equal(
      serviceRequestImageUrlToObjectKey("/uploads/request.jpg"),
      "request.jpg",
    );
    assert.throws(
      () =>
        serviceRequestImageUrlToObjectKey(
          "/uploads/service-request-completions/completion.jpg",
        ),
      (error) => assertStorageError(error, "INVALID_INPUT"),
    );
  });
});

describe("LocalImageStorage", () => {
  it("uploads, downloads and deletes both supported key formats", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "urbanize-image-storage-"),
    );

    try {
      const storage = new LocalImageStorage(root);
      const completionImage = {
        objectKey: "service-request-completions/completion.png",
        data: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
        contentType: "image/png" as const,
      };

      await storage.upload(image);
      await storage.upload(completionImage);

      assert.deepEqual(await storage.download(image.objectKey), {
        data: image.data,
        contentType: image.contentType,
      });
      assert.deepEqual(await storage.download(completionImage.objectKey), {
        data: completionImage.data,
        contentType: completionImage.contentType,
      });
      assert.equal(await storage.exists(image.objectKey), true);
      assert.deepEqual(
        (await storage.list()).objects.map(({ objectKey }) => objectKey),
        [image.objectKey],
      );
      assert.deepEqual(
        (
          await storage.list({ prefix: "service-request-completions/" })
        ).objects.map(({ objectKey }) => objectKey),
        [completionImage.objectKey],
      );

      await storage.delete(image.objectKey);
      await storage.delete(completionImage.objectKey);

      assert.equal(await storage.exists(image.objectKey), false);

      await assert.rejects(
        storage.download(image.objectKey),
        (error) => assertStorageError(error, "NOT_FOUND"),
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("does not overwrite an existing object", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "urbanize-image-storage-"),
    );

    try {
      const storage = new LocalImageStorage(root);

      await storage.upload(image);
      await assert.rejects(
        storage.upload(image),
        (error) => assertStorageError(error, "ALREADY_EXISTS"),
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("rejects files above 5 MB and mismatched MIME types", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "urbanize-image-storage-"),
    );

    try {
      const storage = new LocalImageStorage(root);

      await assert.rejects(
        storage.upload({
          ...image,
          data: Buffer.alloc(maxUploadedImageFileSizeBytes + 1),
        }),
        (error) => assertStorageError(error, "INVALID_INPUT"),
      );
      await assert.rejects(
        storage.upload({
          ...image,
          objectKey: "request-image.png",
        }),
        (error) => assertStorageError(error, "INVALID_INPUT"),
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

describe("SupabaseImageStorage", () => {
  it("uploads, downloads and deletes with a modern secret key", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const responses = [
      new Response(null, { status: 200 }),
      new Response(new Uint8Array(image.data), {
        status: 200,
        headers: { "content-type": "image/jpeg" },
      }),
      new Response(null, { status: 200 }),
    ];
    const fetchImplementation: typeof fetch = async (input, init) => {
      calls.push({ url: input.toString(), init });

      return responses.shift()!;
    };
    const storage = new SupabaseImageStorage({
      projectUrl: "https://project.supabase.co",
      secretKey: modernSecretKey,
      bucket: "urbanize-private-media",
      fetchImplementation,
    });

    await storage.upload(image);
    assert.deepEqual(await storage.download(image.objectKey), {
      data: image.data,
      contentType: image.contentType,
    });
    await storage.delete(image.objectKey);

    assert.equal(
      calls[0].url,
      "https://project.supabase.co/storage/v1/object/urbanize-private-media/request-image.jpg",
    );
    assert.equal(calls[0].init?.method, "POST");
    assert.equal(
      new Headers(calls[0].init?.headers).get("x-upsert"),
      "false",
    );
    assert.equal(
      calls[1].url,
      "https://project.supabase.co/storage/v1/object/urbanize-private-media/request-image.jpg",
    );
    assert.equal(calls[1].init?.method, "GET");
    assert.equal(
      calls[2].url,
      "https://project.supabase.co/storage/v1/object/urbanize-private-media",
    );
    assert.equal(calls[2].init?.method, "DELETE");
    assert.deepEqual(JSON.parse(String(calls[2].init?.body)), {
      prefixes: [image.objectKey],
    });

    for (const call of calls) {
      assertSupabaseServerSideHeaders(new Headers(call.init?.headers));
    }
  });

  it("keeps Authorization compatibility for a legacy service role JWT", async () => {
    let requestHeaders: Headers | undefined;
    const storage = new SupabaseImageStorage({
      projectUrl: "https://project.supabase.co",
      secretKey: legacyServiceRoleJwt,
      bucket: "urbanize-private-media",
      fetchImplementation: async (_input, init) => {
        requestHeaders = new Headers(init?.headers);
        return new Response(null, { status: 200 });
      },
    });

    assert.equal(await storage.exists(image.objectKey), true);
    assert.equal(requestHeaders?.get("apikey"), legacyServiceRoleJwt);
    assert.equal(
      requestHeaders?.get("authorization"),
      `Bearer ${legacyServiceRoleJwt}`,
    );
  });

  it("maps provider errors without exposing its response body", async () => {
    const storage = new SupabaseImageStorage({
      projectUrl: "https://project.supabase.co",
      secretKey: modernSecretKey,
      bucket: "urbanize-private-media",
      fetchImplementation: async () =>
        new Response('{"message":"sensitive provider detail"}', {
          status: 503,
        }),
    });

    await assert.rejects(storage.download(image.objectKey), (error) => {
      assertStorageError(error, "PROVIDER_ERROR");
      assert.equal((error as ImageStorageError).statusCode, 503);
      assert.equal(
        (error as Error).message.includes("sensitive provider detail"),
        false,
      );

      return true;
    });
  });

  it("checks existence with object HEAD and lists private objects", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const responses = [
      new Response(null, { status: 200 }),
      new Response(null, { status: 400 }),
      new Response(null, { status: 404 }),
      new Response(
        JSON.stringify([
          {
            name: "completion.webp",
            created_at: "2026-09-20T12:00:00.000Z",
          },
        ]),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    ];
    const storage = new SupabaseImageStorage({
      projectUrl: "https://project.supabase.co",
      secretKey: modernSecretKey,
      bucket: "urbanize-private-media",
      fetchImplementation: async (input, init) => {
        calls.push({ url: input.toString(), init });
        return responses.shift()!;
      },
    });

    assert.equal(
      await storage.exists("service-request-completions/completion.webp"),
      true,
    );
    assert.equal(await storage.exists("missing-400.jpg"), false);
    assert.equal(await storage.exists("missing-404.jpg"), false);
    assert.deepEqual(
      await storage.list({
        prefix: "service-request-completions/",
        limit: 10,
      }),
      {
        objects: [
          {
            objectKey: "service-request-completions/completion.webp",
            createdAt: new Date("2026-09-20T12:00:00.000Z"),
          },
        ],
        nextCursor: null,
      },
    );

    assert.equal(
      calls[0].url,
      "https://project.supabase.co/storage/v1/object/urbanize-private-media/service-request-completions/completion.webp",
    );
    assert.equal(calls[0].init?.method, "HEAD");
    assertSupabaseServerSideHeaders(new Headers(calls[0].init?.headers));
    assert.equal(
      calls[1].url,
      "https://project.supabase.co/storage/v1/object/urbanize-private-media/missing-400.jpg",
    );
    assert.equal(calls[1].init?.method, "HEAD");
    assertSupabaseServerSideHeaders(new Headers(calls[1].init?.headers));
    assert.equal(
      calls[2].url,
      "https://project.supabase.co/storage/v1/object/urbanize-private-media/missing-404.jpg",
    );
    assert.equal(calls[2].init?.method, "HEAD");
    assertSupabaseServerSideHeaders(new Headers(calls[2].init?.headers));
    assert.equal(
      calls[3].url,
      "https://project.supabase.co/storage/v1/object/list/urbanize-private-media",
    );
    assert.equal(calls[3].init?.method, "POST");
    assertSupabaseServerSideHeaders(new Headers(calls[3].init?.headers));
    assert.deepEqual(JSON.parse(String(calls[3].init?.body)), {
      prefix: "service-request-completions",
      limit: 10,
      offset: 0,
      sortBy: { column: "name", order: "asc" },
    });
  });

  it("propagates provider errors while checking existence", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const storage = new SupabaseImageStorage({
      projectUrl: "https://project.supabase.co",
      secretKey: modernSecretKey,
      bucket: "urbanize-private-media",
      fetchImplementation: async (input, init) => {
        calls.push({ url: input.toString(), init });
        return new Response("provider failed", { status: 503 });
      },
    });

    await assert.rejects(storage.exists("request-image.jpg"), (error) => {
      assertStorageError(error, "PROVIDER_ERROR");
      assert.equal((error as ImageStorageError).statusCode, 503);

      return true;
    });

    assert.equal(
      calls[0].url,
      "https://project.supabase.co/storage/v1/object/urbanize-private-media/request-image.jpg",
    );
    assert.equal(calls[0].init?.method, "HEAD");
    assertSupabaseServerSideHeaders(new Headers(calls[0].init?.headers));
  });

  it("maps not found, conflict and network failures", async () => {
    for (const [status, code] of [
      [404, "NOT_FOUND"],
      [409, "ALREADY_EXISTS"],
    ] as const) {
      const storage = new SupabaseImageStorage({
        projectUrl: "https://project.supabase.co",
        secretKey: modernSecretKey,
        bucket: "urbanize-private-media",
        fetchImplementation: async () => new Response(null, { status }),
      });

      await assert.rejects(
        storage.upload(image),
        (error) => assertStorageError(error, code),
      );
    }

    const unavailableStorage = new SupabaseImageStorage({
      projectUrl: "https://project.supabase.co",
      secretKey: modernSecretKey,
      bucket: "urbanize-private-media",
      fetchImplementation: async () => {
        throw new Error("network failure");
      },
    });

    await assert.rejects(
      unavailableStorage.delete(image.objectKey),
      (error) => assertStorageError(error, "PROVIDER_UNAVAILABLE"),
    );
  });

  it("rejects invalid project, bucket and object input before requests", async () => {
    assert.throws(
      () =>
        new SupabaseImageStorage({
          projectUrl: "http://project.supabase.co",
          secretKey: modernSecretKey,
          bucket: "urbanize-private-media",
        }),
      /HTTPS/,
    );
    assert.throws(
      () =>
        new SupabaseImageStorage({
          projectUrl: "https://project.supabase.co",
          secretKey: modernSecretKey,
          bucket: "other/bucket",
        }),
      /bucket/,
    );

    let requested = false;
    const storage = new SupabaseImageStorage({
      projectUrl: "https://project.supabase.co",
      secretKey: modernSecretKey,
      bucket: "urbanize-private-media",
      fetchImplementation: async () => {
        requested = true;
        return new Response(null, { status: 200 });
      },
    });

    await assert.rejects(
      storage.download("other-bucket/image.jpg"),
      (error) => assertStorageError(error, "INVALID_INPUT"),
    );
    assert.equal(requested, false);
  });
});
