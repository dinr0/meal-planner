// Blob storage adapter (ARCHITECTURE.md §1): `local` disk (default) or
// S3-compatible object storage. Photos are files, never DB blobs.
// Served at GET /blobs/:key by server/src/index.ts.
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";

export interface BlobStore {
  put(
    key: string,
    data: Uint8Array,
    opts?: { contentType?: string },
  ): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
  /** Public URL the client uses for the blob (same-origin /blobs/:key for local). */
  getUrl(key: string): string;
}

function assertSafeKey(key: string): void {
  if (
    !key ||
    key.startsWith("/") ||
    key.split("/").some((part) => part === ".." || part === "")
  ) {
    throw new Error(`Invalid blob key: ${key}`);
  }
}

function contentTypeFor(key: string): string {
  if (key.endsWith(".png")) return "image/png";
  if (key.endsWith(".webp")) return "image/webp";
  if (key.endsWith(".jpg") || key.endsWith(".jpeg")) return "image/jpeg";
  if (key.endsWith(".mp3")) return "audio/mpeg";
  if (key.endsWith(".mp4")) return "video/mp4";
  return "application/octet-stream";
}

export const blobDir = resolve(
  process.env.BLOB_DIR ?? join(process.cwd(), "data", "blobs"),
);

class LocalBlobStore implements BlobStore {
  private pathFor(key: string): string {
    assertSafeKey(key);
    return join(blobDir, key);
  }

  async put(
    key: string,
    data: Uint8Array,
    opts?: { contentType?: string },
  ): Promise<void> {
    void opts;
    const path = this.pathFor(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, data);
  }

  async get(key: string): Promise<Uint8Array | null> {
    try {
      return new Uint8Array(await readFile(this.pathFor(key)));
    } catch {
      return null;
    }
  }

  async delete(key: string): Promise<void> {
    await rm(this.pathFor(key), { force: true }).catch(() => {});
  }

  async exists(key: string): Promise<boolean> {
    try {
      await stat(this.pathFor(key));
      return true;
    } catch {
      return false;
    }
  }

  getUrl(key: string): string {
    // Same-origin; the client uses photoUrl directly as an <img> src.
    return `/blobs/${key.split("/").map(encodeURIComponent).join("/")}`;
  }
}

class S3BlobStore implements BlobStore {
  private client: S3Client;
  private bucket: string;

  constructor() {
    const bucket = process.env.S3_BUCKET;
    const region = process.env.S3_REGION;
    if (!bucket || !region) {
      throw new Error(
        "BLOB_STORAGE=s3 requires S3_BUCKET and S3_REGION to be set.",
      );
    }
    this.bucket = bucket;
    this.client = new S3Client({
      region,
      endpoint: process.env.S3_ENDPOINT || undefined,
      forcePathStyle: Boolean(process.env.S3_ENDPOINT),
      credentials:
        process.env.S3_ACCESS_KEY_ID && process.env.S3_SECRET_ACCESS_KEY
          ? {
              accessKeyId: process.env.S3_ACCESS_KEY_ID,
              secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
            }
          : undefined,
    });
  }

  async put(
    key: string,
    data: Uint8Array,
    opts?: { contentType?: string },
  ): Promise<void> {
    assertSafeKey(key);
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: Buffer.from(data),
        ContentType: opts?.contentType ?? contentTypeFor(key),
      }),
    );
  }

  async get(key: string): Promise<Uint8Array | null> {
    try {
      const res = await this.client.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      if (!res.Body) return null;
      return new Uint8Array(await res.Body.transformToByteArray());
    } catch {
      return null;
    }
  }

  async delete(key: string): Promise<void> {
    await this.client
      .send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }))
      .catch(() => {});
  }

  async exists(key: string): Promise<boolean> {
    return (await this.get(key)) !== null;
  }

  getUrl(key: string): string {
    // Same-origin, served by GET /blobs/:key with the server's S3
    // credentials. NEVER return a direct S3 URL: the bucket is private,
    // so direct links 403 (Dec 2: every recipe photo failed to load live).
    // The client uses photoUrl directly as an <img> src.
    return `/blobs/${key.split("/").map(encodeURIComponent).join("/")}`;
  }
}

export function contentTypeForKey(key: string): string {
  return contentTypeFor(key);
}

export const blobs: BlobStore =
  (process.env.BLOB_STORAGE ?? "local") === "s3"
    ? new S3BlobStore()
    : new LocalBlobStore();
