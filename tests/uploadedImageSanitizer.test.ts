import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { deflateSync } from "node:zlib";

import sharp from "sharp";

import { MAX_UPLOAD_IMAGE_PIXELS } from "../src/config/uploadLimits";
import {
  sanitizeUploadedImages,
  sanitizeUploadedImagesForStorage,
} from "../src/services/uploadedImageSanitizer";

type ImageFormat = "jpeg" | "png" | "webp";

const extensionByFormat = new Map<ImageFormat, string>([
  ["jpeg", ".jpg"],
  ["png", ".png"],
  ["webp", ".webp"],
]);

async function createTempRoot() {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "urbanize-upload-sanitizer-"),
  );
  const stagingDirectory = path.join(root, "staging");
  const finalDirectory = path.join(root, "final");

  await Promise.all([
    fs.mkdir(stagingDirectory, { recursive: true }),
    fs.mkdir(finalDirectory, { recursive: true }),
  ]);

  return {
    root,
    stagingDirectory,
    finalDirectory,
  };
}

async function removeTempRoot(root: string) {
  await fs.rm(root, {
    recursive: true,
    force: true,
  });
}

function createMulterFile(
  filePath: string,
  fileName: string,
  destination: string,
): Express.Multer.File {
  return {
    fieldname: "images",
    originalname: fileName,
    encoding: "7bit",
    mimetype: "image/jpeg",
    destination,
    filename: fileName,
    path: filePath,
    size: 0,
    stream: undefined as unknown as Express.Multer.File["stream"],
    buffer: undefined as unknown as Buffer,
  };
}

function assertNoEmbeddedMetadata(metadata: sharp.Metadata) {
  assert.equal(metadata.exif, undefined);
  assert.equal(metadata.icc, undefined);
  assert.equal(metadata.iptc, undefined);
  assert.equal(metadata.xmp, undefined);
  assert.equal(metadata.xmpAsString, undefined);
  assert.equal(metadata.tifftagPhotoshop, undefined);
  assert.equal(metadata.orientation, undefined);
  assert.equal(metadata.hasProfile, false);
  assert.equal(metadata.comments?.length ?? 0, 0);
}

function crc32(input: Buffer) {
  let crc = ~0;

  for (const byte of input) {
    crc ^= byte;

    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }

  const output = Buffer.alloc(4);
  output.writeUInt32BE((~crc) >>> 0);

  return output;
}

function pngChunk(type: string, data = Buffer.alloc(0)) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);

  const typeBuffer = Buffer.from(type, "ascii");
  const checksum = crc32(Buffer.concat([typeBuffer, data]));

  return Buffer.concat([length, typeBuffer, data, checksum]);
}

function createPngWithDeclaredDimensions(width: number, height: number) {
  const header = Buffer.alloc(13);

  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(Buffer.alloc(1))),
    pngChunk("IEND"),
  ]);
}

function formatPipeline(format: ImageFormat) {
  const pipeline = sharp({
    create: {
      width: 3,
      height: 2,
      channels: 3,
      background: {
        r: 120,
        g: 30,
        b: 220,
      },
    },
  });

  if (format === "jpeg") {
    return pipeline.jpeg();
  }

  if (format === "png") {
    return pipeline.png();
  }

  return pipeline.webp();
}

async function createSyntheticImageWithMetadata(
  format: ImageFormat,
  orientation?: number,
) {
  const pipeline = formatPipeline(format).withExif({
    IFD0: {
      Make: "SyntheticCamera",
      Model: "UnitTestModel",
      DateTime: "2026:01:01 00:00:00",
      ImageDescription: "Synthetic metadata only",
    },
    IFD1: {
      ImageDescription: "Synthetic embedded thumbnail metadata",
    },
    IFD2: {
      UserComment: "Synthetic comment",
    },
    IFD3: {
      GPSLatitudeRef: "N",
      GPSLatitude: "0/1 0/1 0/1",
      GPSLongitudeRef: "E",
      GPSLongitude: "0/1 0/1 0/1",
    },
  });

  if (orientation) {
    return pipeline.withMetadata({ orientation }).toBuffer();
  }

  return pipeline.toBuffer();
}

describe("sanitizeUploadedImages", () => {
  it("returns sanitized buffers for Storage and removes local input", async () => {
    const { root, stagingDirectory, finalDirectory } = await createTempRoot();

    try {
      const fileName = "storage-image.jpg";
      const sourcePath = path.join(stagingDirectory, fileName);
      const input = await createSyntheticImageWithMetadata("jpeg", 6);

      await fs.writeFile(sourcePath, input);

      const images = await sanitizeUploadedImagesForStorage([
        createMulterFile(sourcePath, fileName, stagingDirectory),
      ]);

      assert.equal(images.length, 1);
      assert.equal(images[0].fileName, fileName);
      assert.equal(images[0].contentType, "image/jpeg");
      assertNoEmbeddedMetadata(await sharp(images[0].data).metadata());
      await assert.rejects(fs.access(sourcePath));
      assert.deepEqual(await fs.readdir(finalDirectory), []);
    } finally {
      await removeTempRoot(root);
    }
  });

  it("stores valid images without EXIF, GPS or embedded metadata", async () => {
    const { root, stagingDirectory, finalDirectory } = await createTempRoot();

    try {
      for (const format of extensionByFormat.keys()) {
        assert.ok(3 * 2 < MAX_UPLOAD_IMAGE_PIXELS);

        const extension = extensionByFormat.get(format)!;
        const fileName = `synthetic-${format}${extension}`;
        const sourcePath = path.join(stagingDirectory, fileName);
        const input = await createSyntheticImageWithMetadata(format);

        await fs.writeFile(sourcePath, input);

        const before = await sharp(input).metadata();
        assert.equal(Boolean(before.exif), true);

        const file = createMulterFile(
          sourcePath,
          fileName,
          stagingDirectory,
        );

        await sanitizeUploadedImages([file], finalDirectory);

        const finalPath = path.join(finalDirectory, fileName);
        await assert.rejects(fs.access(sourcePath));
        await fs.access(finalPath);

        const after = await sharp(await fs.readFile(finalPath)).metadata();

        assert.equal(after.format, format);
        assert.equal(after.width, 3);
        assert.equal(after.height, 2);
        assertNoEmbeddedMetadata(after);
        assert.equal(file.path, finalPath);
        assert.equal(file.destination, finalDirectory);
        assert.equal(file.size, (await fs.stat(finalPath)).size);
      }
    } finally {
      await removeTempRoot(root);
    }
  });

  it("rejects images above the decompressed pixel limit without large allocations", async () => {
    const { root, stagingDirectory, finalDirectory } = await createTempRoot();

    try {
      const fileName = "declared-too-large.png";
      const sourcePath = path.join(stagingDirectory, fileName);

      await fs.writeFile(
        sourcePath,
        createPngWithDeclaredDimensions(5001, 5000),
      );

      await assert.rejects(
        sanitizeUploadedImages(
          [createMulterFile(sourcePath, fileName, stagingDirectory)],
          finalDirectory,
        ),
        /Imagem invalida/,
      );

      await assert.rejects(fs.access(sourcePath));
      assert.deepEqual(await fs.readdir(finalDirectory), []);
    } finally {
      await removeTempRoot(root);
    }
  });

  it("does not overwrite an existing final file when names collide", async () => {
    const { root, stagingDirectory, finalDirectory } = await createTempRoot();

    try {
      const fileName = "already-present.jpg";
      const sourcePath = path.join(stagingDirectory, fileName);
      const finalPath = path.join(finalDirectory, fileName);
      const existingContent = await sharp({
        create: {
          width: 1,
          height: 1,
          channels: 3,
          background: {
            r: 0,
            g: 0,
            b: 0,
          },
        },
      })
        .jpeg()
        .toBuffer();

      await fs.writeFile(finalPath, existingContent);
      await fs.writeFile(
        sourcePath,
        await createSyntheticImageWithMetadata("jpeg"),
      );

      await assert.rejects(
        sanitizeUploadedImages(
          [createMulterFile(sourcePath, fileName, stagingDirectory)],
          finalDirectory,
        ),
        /Arquivo de upload ja existe/,
      );

      await assert.rejects(fs.access(sourcePath));
      assert.deepEqual(await fs.readdir(finalDirectory), [fileName]);
      assert.deepEqual(await fs.readFile(finalPath), existingContent);
    } finally {
      await removeTempRoot(root);
    }
  });

  it("applies EXIF orientation before removing metadata", async () => {
    const { root, stagingDirectory, finalDirectory } = await createTempRoot();

    try {
      const fileName = "oriented.jpg";
      const sourcePath = path.join(stagingDirectory, fileName);
      const input = await createSyntheticImageWithMetadata("jpeg", 6);

      await fs.writeFile(sourcePath, input);

      const before = await sharp(input).metadata();
      assert.equal(before.orientation, 6);
      assert.deepEqual(before.autoOrient, {
        width: 2,
        height: 3,
      });

      await sanitizeUploadedImages(
        [createMulterFile(sourcePath, fileName, stagingDirectory)],
        finalDirectory,
      );

      const after = await sharp(
        await fs.readFile(path.join(finalDirectory, fileName)),
      ).metadata();

      assert.equal(after.width, 2);
      assert.equal(after.height, 3);
      assertNoEmbeddedMetadata(after);
    } finally {
      await removeTempRoot(root);
    }
  });

  it("cleans temporary and finalized files when processing fails", async () => {
    const { root, stagingDirectory, finalDirectory } = await createTempRoot();

    try {
      const validFileName = "valid-before-failure.jpg";
      const invalidFileName = "invalid-after-failure.jpg";
      const validSourcePath = path.join(stagingDirectory, validFileName);
      const invalidSourcePath = path.join(stagingDirectory, invalidFileName);

      await fs.writeFile(
        validSourcePath,
        await createSyntheticImageWithMetadata("jpeg"),
      );
      await fs.writeFile(
        invalidSourcePath,
        Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x00]),
      );

      await assert.rejects(
        sanitizeUploadedImages(
          [
            createMulterFile(
              validSourcePath,
              validFileName,
              stagingDirectory,
            ),
            createMulterFile(
              invalidSourcePath,
              invalidFileName,
              stagingDirectory,
            ),
          ],
          finalDirectory,
        ),
      );

      await assert.rejects(fs.access(validSourcePath));
      await assert.rejects(fs.access(invalidSourcePath));
      assert.deepEqual(await fs.readdir(finalDirectory), []);
    } finally {
      await removeTempRoot(root);
    }
  });
});
