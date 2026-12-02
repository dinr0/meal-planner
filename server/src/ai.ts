// AI adapter (ARCHITECTURE.md §1): OpenAI behind OPENAI_API_KEY.
// Without a key every AI action throws AiNotConfiguredError, which
// POST /actions maps to a structured 503 AI_NOT_CONFIGURED response —
// never a crash, never a paid call, never an invented key.
import { z } from "zod";

export class AiNotConfiguredError extends Error {
  readonly code = "AI_NOT_CONFIGURED";
  constructor(
    message = "AI features aren't set up yet — add an OPENAI_API_KEY to enable recipe imports, nutrition estimates, meal-photo analysis, and Ask the Chef.",
  ) {
    super(message);
    this.name = "AiNotConfiguredError";
  }
}

export interface AiImage {
  dataBase64: string;
  mimeType: "image/jpeg" | "image/png";
  caption?: string;
}

const OPENAI_BASE = "https://api.openai.com/v1";

function apiKey(): string {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new AiNotConfiguredError();
  return key;
}

async function openAiJson(
  path: string,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  // Resolve the key BEFORE the try block: apiKey() throws
  // AiNotConfiguredError when no key is set, and that must reach the
  // caller as AI_NOT_CONFIGURED — not be swallowed as a network error.
  const key = apiKey();
  let res: Response;
  try {
    res = await fetch(`${OPENAI_BASE}${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error(
      "The AI service couldn't be reached — check your connection and try again.",
    );
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(
      `The AI service returned an error (${res.status}) — try again in a bit.${text ? ` ${text.slice(0, 200)}` : ""}`,
    );
  }
  const data: unknown = await res.json();
  return data as Record<string, unknown>;
}

export const ai = {
  /** Structured text/vision completion: returns the zod-parsed JSON object. */
  async complete<T>(
    prompt: string,
    opts: { schema: z.ZodType<T>; images?: AiImage[] },
  ): Promise<T> {
    const model = process.env.OPENAI_MODEL ?? "gpt-4o-mini";
    const userContent: unknown[] = [{ type: "text", text: prompt }];
    for (const img of opts.images ?? []) {
      userContent.push({
        type: "image_url",
        image_url: {
          url: `data:${img.mimeType};base64,${img.dataBase64}`,
          detail: "auto",
        },
      });
    }
    const data = await openAiJson("/chat/completions", {
      model,
      messages: [
        {
          role: "system",
          content:
            "You are a precise JSON API. Reply with a single JSON object matching the requested fields, nothing else — no markdown, no commentary.",
        },
        { role: "user", content: userContent },
      ],
      response_format: { type: "json_object" },
      temperature: 0.2,
    });
    const choices = data.choices as
      | { message?: { content?: string } }[]
      | undefined;
    const content = choices?.[0]?.message?.content;
    if (typeof content !== "string" || !content.trim()) {
      throw new Error("The AI service returned an empty reply — try again.");
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      throw new Error(
        "The AI service returned a reply that couldn't be read — try again.",
      );
    }
    try {
      return opts.schema.parse(parsed);
    } catch {
      throw new Error(
        "The AI service returned a reply in the wrong shape — try again.",
      );
    }
  },

  /** Image generation: returns raw bytes + mime type; the caller stores the blob. */
  async generateImage(
    prompt: string,
  ): Promise<{ data: Uint8Array; mimeType: string }> {
    const model = process.env.OPENAI_IMAGE_MODEL ?? "gpt-image-1";
    const data = await openAiJson("/images/generations", {
      model,
      prompt,
      size: "1024x1024",
      n: 1,
    });
    const item = (data.data as { b64_json?: string; url?: string }[] | undefined)?.[0];
    if (item?.b64_json) {
      const bytes = Buffer.from(item.b64_json, "base64");
      return { data: new Uint8Array(bytes), mimeType: "image/png" };
    }
    if (item?.url) {
      const res = await fetch(item.url);
      if (!res.ok) throw new Error("The generated image couldn't be downloaded.");
      return {
        data: new Uint8Array(await res.arrayBuffer()),
        mimeType: res.headers.get("content-type") ?? "image/png",
      };
    }
    throw new Error("The AI service didn't return an image — try again.");
  },
};
