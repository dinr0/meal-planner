import "dotenv/config";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import express, {
  type NextFunction,
  type Request,
  type Response,
} from "express";
import { type ZodTypeAny } from "zod";
import { Actions } from "./actions.js";
import { AiNotConfiguredError } from "./ai.js";
import { blobs, contentTypeForKey } from "./blobs.js";
import { handleRevenueCatWebhook } from "./billing.js";
import { pingDb } from "./db.js";
import { parseDeviceId, type DeviceContext } from "./device.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

if (process.env.NODE_ENV === "production" && !process.env.SESSION_SECRET) {
  throw new Error(
    "SESSION_SECRET is required in production. Set it to a long random string.",
  );
}

const app = express();
// Recipe photos are base64 in JSON bodies (up to ~14MB per photo).
app.use(express.json({ limit: "25mb" }));

app.get("/health", async (_req: Request, res: Response) => {
  const dbOk = await pingDb();
  if (!dbOk) {
    res.status(503).json({ ok: false, db: "unreachable" });
    return;
  }
  res.json({ ok: true, db: "ok" });
});

// POST /actions — the original RPC contract (ARCHITECTURE.md §3):
// body { action, args }; success returns the action's response object;
// errors return { error: { code, message } }.
app.post("/actions", async (req: Request, res: Response) => {
  const body = req.body as { action?: unknown; args?: unknown } | undefined;
  const actionName = typeof body?.action === "string" ? body.action : "";
  // The defs are a union of all action shapes; narrow to the common
  // dispatcher shape (request/response are validated at runtime below).
  type DispatchDef = {
    request: ZodTypeAny;
    response: ZodTypeAny;
    handler: (args: unknown, ctx: DeviceContext) => Promise<unknown>;
  };
  const def = (
    Actions as Record<string, DispatchDef | undefined>
  )[actionName];
  if (!def) {
    res.status(404).json({
      error: { code: "UNKNOWN_ACTION", message: `Unknown action: ${actionName}` },
    });
    return;
  }
  // Per-device isolation (ARCHITECTURE.md §9): every /actions call must
  // carry X-Device-Id. A missing or malformed ID is rejected (400
  // DEVICE_ID_REQUIRED) — the server never silently shares state between
  // devices, and never invents an account for a caller that failed to
  // persist its own ID.
  const device = parseDeviceId(req);
  if (!device) {
    res.status(400).json({
      error: {
        code: "DEVICE_ID_REQUIRED",
        message:
          "Send your anonymous device ID in the X-Device-Id header: a UUID generated on first launch and stored on the device. Requests without a valid device ID are rejected so devices never share state.",
      },
    });
    return;
  }
  const parsedArgs = def.request.safeParse(body?.args ?? {});
  if (!parsedArgs.success) {
    const first = parsedArgs.error.issues[0];
    res.status(400).json({
      error: {
        code: "VALIDATION_ERROR",
        message: first?.message ?? "Invalid request.",
      },
    });
    return;
  }
  try {
    const result = await def.handler(parsedArgs.data, device);
    const parsedRes = def.response.safeParse(result);
    if (!parsedRes.success) {
      console.error(`Action ${actionName} returned an invalid response:`, parsedRes.error.issues);
      res.status(500).json({
        error: {
          code: "RESPONSE_ERROR",
          message: "The server returned an unexpected response — try again.",
        },
      });
      return;
    }
    res.json(parsedRes.data);
  } catch (e) {
    if (e instanceof AiNotConfiguredError) {
      res.status(503).json({ error: { code: e.code, message: e.message } });
      return;
    }
    if (e instanceof Error) {
      if (e.message.startsWith("FFMPEG_NOT_AVAILABLE")) {
        res.status(503).json({
          error: {
            code: "FFMPEG_NOT_AVAILABLE",
            message:
              "Video reading needs ffmpeg, which isn't installed on this server — use the screenshot import instead.",
          },
        });
        return;
      }
      res.status(400).json({
        error: { code: "ACTION_ERROR", message: e.message },
      });
      return;
    }
    res.status(500).json({
      error: { code: "ACTION_ERROR", message: "Something went wrong — try again." },
    });
  }
});

// GET /blobs/:key — serves stored photos (local disk or S3).
app.get(/^\/blobs\/(.+)$/, async (req: Request, res: Response) => {
  const key = req.params[0];
  if (!key || key.includes("..")) {
    res.status(400).json({
      error: { code: "INVALID_KEY", message: "Invalid blob key." },
    });
    return;
  }
  const data = await blobs.get(key);
  if (!data) {
    res.status(404).json({
      error: { code: "NOT_FOUND", message: "Photo not found." },
    });
    return;
  }
  res.setHeader("content-type", contentTypeForKey(key));
  res.setHeader("cache-control", "public, max-age=86400");
  res.send(Buffer.from(data));
});

app.post("/webhooks/revenuecat", handleRevenueCatWebhook);

// Static client (Vite build output) + SPA fallback.
const clientDist = join(__dirname, "..", "..", "client", "dist");
app.use(express.static(clientDist));
app.get(/.*/, async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const html = await readFile(join(clientDist, "index.html"), "utf8");
    res.setHeader("content-type", "text/html");
    res.send(html);
  } catch {
    next();
  }
});

const port = Number(process.env.PORT ?? 3000);
app.listen(port, () => {
  console.log(`Meal Planner listening on port ${port}`);
});
