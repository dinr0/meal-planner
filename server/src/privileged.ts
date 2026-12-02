// Standalone port of the runtime's privileged handlers: plain async
// functions using node fetch + child_process ffmpeg. No SDK, no sandbox.
// ffmpeg is used only when installed; when it is missing the video reader
// returns a clean "not available" result instead of crashing.
import { spawn } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Video reading for recipe imports. Some TikTok/YouTube recipe videos keep
// the whole recipe in on-screen text and the voiceover — the caption is
// only hashtags — so the action asks this handler to download the video,
// pull frames across its full duration with ffmpeg, and fetch the
// platform's own ASR subtitle track (the voiceover transcript) when the
// page data carries one. The frames go back to the action, which reads the
// on-screen text with the vision model and builds the recipe draft.


const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";

type PageFetch = { text: string; finalUrl: string; cookie: string };

function cookieHeaderFrom(res: Response): string {
  const anyHeaders = res.headers as unknown as {
    getSetCookie?: () => string[];
  };
  const list =
    typeof anyHeaders.getSetCookie === "function"
      ? anyHeaders.getSetCookie()
      : [];
  return list
    .map((c) => c.split(";")[0]?.trim() ?? "")
    .filter(Boolean)
    .join("; ");
}

async function fetchPageWithCookies(url: string): Promise<PageFetch | null> {
  try {
    const res = await fetch(url, {
      headers: { "user-agent": UA },
      redirect: "follow",
    });
    if (!res.ok) return null;
    return {
      text: await res.text(),
      finalUrl: res.url || url,
      cookie: cookieHeaderFrom(res),
    };
  } catch {
    return null;
  }
}

async function fetchBytes(
  url: string,
  referer: string,
  cookie: string,
): Promise<Uint8Array | null> {
  try {
    const res = await fetch(url, {
      headers: {
        "user-agent": UA,
        referer,
        ...(cookie ? { cookie } : {}),
      },
      redirect: "follow",
    });
    if (!res.ok) return null;
    const buf = new Uint8Array(await res.arrayBuffer());
    return buf.byteLength > 0 ? buf : null;
  } catch {
    return null;
  }
}

async function fetchTextWithCookies(
  url: string,
  referer: string,
  cookie: string,
): Promise<string | null> {
  const bytes = await fetchBytes(url, referer, cookie);
  if (!bytes) return null;
  return new TextDecoder().decode(bytes);
}

function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d: Buffer) => (out += d.toString()));
    child.stderr.on("data", (d: Buffer) => (err += d.toString()));
    child.on("error", (err) => {
    const e = err as NodeJS.ErrnoException;
    if (e.code === "ENOENT") {
      reject(
        new Error(
          `FFMPEG_NOT_AVAILABLE: ${cmd} is not installed on this server, so video frames cannot be extracted.`,
        ),
      );
    } else {
      reject(err);
    }
  });
    child.on("close", (code) => {
      if (code === 0) resolve(out);
      else reject(new Error(`${cmd} exited ${code}: ${err.slice(0, 300)}`));
    });
  });
}

/* ---------- TikTok page data ---------- */

type TikTokVideo = {
  caption: string;
  videoUrls: string[];
  durationSec: number;
  subtitleUrl: string;
};

function tiktokVideo(html: string): TikTokVideo | null {
  let caption = "";
  let videoUrls: string[] = [];
  let durationSec = 0;
  let subtitleUrl = "";

  const m = html.match(
    /<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application\/json">([\s\S]*?)<\/script>/,
  );
  if (m?.[1]) {
    try {
      const data: unknown = JSON.parse(m[1]);
      const scope = (data as Record<string, unknown>)["__DEFAULT_SCOPE__"];
      const detail = (scope as Record<string, unknown> | undefined)?.[
        "webapp.video-detail"
      ];
      const itemInfo = (detail as Record<string, unknown> | undefined)
        ?.itemInfo;
      const item = (itemInfo as Record<string, unknown> | undefined)
        ?.itemStruct as Record<string, unknown> | undefined;
      if (item) {
        if (typeof item.desc === "string") caption = item.desc;
        const video = item.video as Record<string, unknown> | undefined;
        if (video) {
          if (typeof video.duration === "number") {
            durationSec = video.duration;
          }
          const urls: string[] = [];
          for (const key of ["playAddr", "downloadAddr"]) {
            const v = video[key];
            if (typeof v === "string" && v) urls.push(v);
          }
          const bitrateInfo = video.bitrateInfo;
          if (Array.isArray(bitrateInfo)) {
            const sorted = [...bitrateInfo].sort((a, b) => {
              const ba =
                (a as Record<string, unknown>)?.BitRate ?? 0;
              const bb =
                (b as Record<string, unknown>)?.BitRate ?? 0;
              return (typeof bb === "number" ? bb : 0) -
                (typeof ba === "number" ? ba : 0);
            });
            for (const entry of sorted) {
              const playAddr = (entry as Record<string, unknown>)
                ?.PlayAddr as Record<string, unknown> | undefined;
              const list = playAddr?.UrlList;
              if (Array.isArray(list)) {
                for (const u of list) {
                  if (typeof u === "string" && u) urls.push(u);
                }
              }
            }
          }
          videoUrls = [...new Set(urls)];
          const subs = video.subtitleInfos;
          if (Array.isArray(subs)) {
            for (const s of subs) {
              const u = (s as Record<string, unknown>)?.Url;
              if (typeof u === "string" && u) {
                subtitleUrl = u;
                break;
              }
            }
          }
        }
      }
    } catch {
      // fall through to the regex scan
    }
  }

  if (videoUrls.length === 0) {
    const pm = html.match(/"playAddr":"((?:[^"\\]|\\.)*)"/);
    if (pm?.[1]) {
      try {
        const u: unknown = JSON.parse(`"${pm[1]}"`);
        if (typeof u === "string" && u) videoUrls = [u];
      } catch {
        // no playable URL found
      }
    }
  }
  if (!caption) {
    const dm = html.match(/"desc":"((?:[^"\\]|\\.)*)"/);
    if (dm?.[1]) {
      try {
        const d: unknown = JSON.parse(`"${dm[1]}"`);
        if (typeof d === "string") caption = d;
      } catch {
        // no caption
      }
    }
  }

  if (videoUrls.length === 0) return null;
  return { caption, videoUrls, durationSec, subtitleUrl };
}

/* ---------- YouTube page data (best effort) ---------- */

function balancedJson(html: string, start: number): string | null {
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < html.length; i++) {
    const c = html[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return html.slice(start, i + 1);
    }
  }
  return null;
}

type YouTubeVideo = {
  caption: string;
  videoUrls: string[];
  durationSec: number;
  captionTrackUrl: string;
};

function youtubeVideo(html: string): YouTubeVideo | null {
  const idx = html.indexOf("ytInitialPlayerResponse");
  if (idx < 0) return null;
  const start = html.indexOf("{", idx);
  if (start < 0) return null;
  const json = balancedJson(html, start);
  if (!json) return null;
  let pr: Record<string, unknown>;
  try {
    pr = JSON.parse(json) as Record<string, unknown>;
  } catch {
    return null;
  }
  const vd = pr.videoDetails as Record<string, unknown> | undefined;
  const title = typeof vd?.title === "string" ? vd.title : "";
  const desc =
    typeof vd?.shortDescription === "string" ? vd.shortDescription : "";
  const durationSec =
    typeof vd?.lengthSeconds === "string"
      ? Number.parseInt(vd.lengthSeconds, 10) || 0
      : 0;

  const sd = pr.streamingData as Record<string, unknown> | undefined;
  const urls: string[] = [];
  const formats = sd?.formats;
  if (Array.isArray(formats)) {
    const muxed = formats
      .filter((f) => {
        const rec = f as Record<string, unknown>;
        return (
          typeof rec.url === "string" &&
          typeof rec.mimeType === "string" &&
          rec.mimeType.includes("video/mp4")
        );
      })
      .sort((a, b) => {
        const ha = (a as Record<string, unknown>)?.height ?? 0;
        const hb = (b as Record<string, unknown>)?.height ?? 0;
        return (typeof ha === "number" ? ha : 0) - (typeof hb === "number" ? hb : 0);
      });
    for (const f of muxed) {
      const u = (f as Record<string, unknown>).url;
      if (typeof u === "string") urls.push(u);
    }
  }

  let captionTrackUrl = "";
  const captions = pr.captions as Record<string, unknown> | undefined;
  const tracklist = captions?.playerCaptionsTracklistRenderer as
    | Record<string, unknown>
    | undefined;
  const tracks = tracklist?.captionTracks;
  if (Array.isArray(tracks) && tracks.length > 0) {
    const english =
      tracks.find((t) =>
        String((t as Record<string, unknown>)?.languageCode ?? "").startsWith(
          "en",
        ),
      ) ?? tracks[0];
    const base = (english as Record<string, unknown>)?.baseUrl;
    if (typeof base === "string" && base) captionTrackUrl = base;
  }

  return {
    caption: [title, desc].filter(Boolean).join("\n\n"),
    videoUrls: urls,
    durationSec,
    captionTrackUrl,
  };
}

/* ---------- transcript cleanup ---------- */

function vttToText(vtt: string): string {
  const lines: string[] = [];
  for (const raw of vtt.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("WEBVTT") || line.includes("-->")) continue;
    if (/^\d+$/.test(line)) continue;
    const clean = line.replace(/<[^>]+>/g, "").trim();
    if (clean && lines[lines.length - 1] !== clean) lines.push(clean);
  }
  return lines.join(" ").slice(0, 8000);
}

function youtubeCaptionsToText(jsonText: string): string {
  try {
    const data: unknown = JSON.parse(jsonText);
    const events = (data as Record<string, unknown>)?.events;
    if (!Array.isArray(events)) return "";
    const parts: string[] = [];
    for (const ev of events) {
      const segs = (ev as Record<string, unknown>)?.segs;
      if (!Array.isArray(segs)) continue;
      const text = segs
        .map((s) => {
          const u = (s as Record<string, unknown>)?.utf8;
          return typeof u === "string" ? u : "";
        })
        .join("")
        .replace(/\s+/g, " ")
        .trim();
      if (text) parts.push(text);
    }
    return parts.join(" ").slice(0, 8000);
  } catch {
    return "";
  }
}

/* ---------- frame extraction ---------- */

async function extractFrames(
  videoPath: string,
  dir: string,
  fallbackDuration: number,
): Promise<{ durationSec: number; frames: { dataBase64: string; mimeType: string }[] }> {
  let durationSec = fallbackDuration;
  try {
    const out = await run("ffprobe", [
      "-v", "error",
      "-show_entries", "format=duration",
      "-of", "default=noprint_wrappers=1:nokey=1",
      videoPath,
    ]);
    const parsed = Number.parseFloat(out.trim());
    if (Number.isFinite(parsed) && parsed > 0) durationSec = parsed;
  } catch {
    // keep the page-reported duration
  }
  if (!durationSec || durationSec <= 0) durationSec = 60;

  // Sample evenly across the WHOLE video — recipe cards often appear only
  // in the last few seconds — plus explicit frames near the end.
  const interval = Math.min(6, Math.max(2, Math.floor(durationSec / 12) || 2));
  await run("ffmpeg", [
    "-y", "-v", "error",
    "-i", videoPath,
    "-vf", `fps=1/${interval},scale='min(720,iw)':-2`,
    "-q:v", "4",
    join(dir, "f%03d.jpg"),
  ]);
  for (const [name, at] of [
    ["end1.jpg", Math.max(0, durationSec - 1.2)],
    ["end2.jpg", Math.max(0, durationSec - 3.5)],
  ] as const) {
    try {
      await run("ffmpeg", [
        "-y", "-v", "error",
        "-ss", String(at),
        "-i", videoPath,
        "-frames:v", "1",
        "-vf", "scale='min(720,iw)':-2",
        "-q:v", "4",
        join(dir, name),
      ]);
    } catch {
      // the periodic frames may already cover the ending
    }
  }

  const files = (await readdir(dir))
    .filter((f) => f.endsWith(".jpg"))
    .sort();
  // Keep at most 18 frames, evenly thinned, always keeping the end frames.
  let chosen = files;
  if (files.length > 18) {
    const ends = files.filter((f) => f.startsWith("end"));
    const mids = files.filter((f) => !f.startsWith("end"));
    const step = mids.length / (18 - ends.length);
    const picked: string[] = [];
    for (let i = 0; i < mids.length; i += step) {
      const f = mids[Math.floor(i)];
      if (f) picked.push(f);
    }
    chosen = [...picked, ...ends];
  }

  const frames: { dataBase64: string; mimeType: string }[] = [];
  for (const f of chosen) {
    const bytes = await readFile(join(dir, f));
    if (bytes.byteLength > 0) {
      frames.push({
        dataBase64: Buffer.from(bytes).toString("base64"),
        mimeType: "image/jpeg",
      });
    }
  }
  return { durationSec, frames };
}

/* ---------- handler ---------- */

const empty = (error: string) => ({
  ok: false,
  error,
  title: "",
  caption: "",
  transcript: "",
  durationSec: 0,
  frames: [],
});

/* ---------- TheMealDB dish photos ---------- */

type MealDbMeal = { strMeal?: unknown; strMealThumb?: unknown };

// Search terms for a dish name, most specific first. TheMealDB's search
// misses some full display names (parentheticals, "&", trailing sides), so
// shorter forms follow: the name without its parenthetical, the part
// before " with " / " - ", and the first three words.
function mealSearchTerms(name: string): string[] {
  const terms: string[] = [];
  const push = (t: string) => {
    const v = t.trim().replace(/\s+/g, " ");
    if (v && !terms.some((x) => x.toLowerCase() === v.toLowerCase())) {
      terms.push(v);
    }
  };
  push(name);
  push(name.replace(/\([^)]*\)/g, " "));
  push(name.split(/\s+with\s+/i)[0] ?? name);
  push(name.split(/\s+-\s+/)[0] ?? name);
  push(name.split(/\s+&\s+/)[0] ?? name);
  push(name.split(/\s+/).slice(0, 3).join(" "));
  push(name.split(/\s+/).slice(0, 2).join(" "));
  return terms.slice(0, 6);
}

async function searchMealDb(term: string): Promise<MealDbMeal[]> {
  try {
    const res = await fetch(
      `https://www.themealdb.com/api/json/v1/1/search.php?s=${encodeURIComponent(term)}`,
      { headers: { "user-agent": UA }, redirect: "follow" },
    );
    if (!res.ok) return [];
    const data: unknown = await res.json();
    const meals = (data as Record<string, unknown>)?.meals;
    return Array.isArray(meals) ? (meals as MealDbMeal[]) : [];
  } catch {
    return [];
  }
}

// Finds the meal whose name matches exactly (case-insensitive) and returns
// its photo bytes. Exact match only — a near-name dish's photo would show
// the user the wrong meal.
async function fetchMealPhotoBytes(
  name: string,
): Promise<{ dataBase64: string; mimeType: string } | null> {
  const target = name.trim().toLowerCase();
  for (const term of mealSearchTerms(name)) {
    const meals = await searchMealDb(term);
    const hit = meals.find(
      (m) =>
        typeof m.strMeal === "string" &&
        m.strMeal.trim().toLowerCase() === target &&
        typeof m.strMealThumb === "string" &&
        m.strMealThumb.length > 0,
    );
    if (!hit || typeof hit.strMealThumb !== "string") continue;
    const bytes = await fetchBytes(hit.strMealThumb, "https://www.themealdb.com/", "");
    if (!bytes || bytes.byteLength < 3000) continue;
    // TheMealDB thumbs are JPEGs; confirm from the magic bytes rather than
    // trusting the extension, and refuse anything that isn't an image.
    const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
    const isPng =
      bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e &&
      bytes[3] === 0x47;
    if (!isJpeg && !isPng) continue;
    return {
      dataBase64: Buffer.from(bytes).toString("base64"),
      mimeType: isJpeg ? "image/jpeg" : "image/png",
    };
  }
  return null;
}

export async function fetchMealPhoto(name: string): Promise<{ ok: boolean; dataBase64: string; mimeType: string }> {
  const photo = await fetchMealPhotoBytes(name);
  if (!photo) return { ok: false, dataBase64: "", mimeType: "" };
  return { ok: true, dataBase64: photo.dataBase64, mimeType: photo.mimeType };
}

export async function readVideoFrames(pageUrl: string): Promise<{ ok: boolean; error: string; title: string; caption: string; transcript: string; durationSec: number; frames: { dataBase64: string; mimeType: string }[] }> {
  const args = { pageUrl };
  const page = await fetchPageWithCookies(args.pageUrl);
    if (!page) return empty("Could not open the video page.");

    const host = (() => {
      try {
        return new URL(page.finalUrl).hostname.toLowerCase();
      } catch {
        return "";
      }
    })();

    let caption = "";
    let videoUrls: string[] = [];
    let pageDuration = 0;
    let transcript = "";

    if (host.includes("tiktok")) {
      const video = tiktokVideo(page.text);
      if (!video) return empty("No playable video was found on that page.");
      caption = video.caption;
      videoUrls = video.videoUrls;
      pageDuration = video.durationSec;
      if (video.subtitleUrl) {
        const vtt = await fetchTextWithCookies(
          video.subtitleUrl,
          page.finalUrl,
          page.cookie,
        );
        if (vtt) transcript = vttToText(vtt);
      }
    } else if (host.includes("youtube") || host === "youtu.be") {
      const video = youtubeVideo(page.text);
      if (!video || video.videoUrls.length === 0) {
        return empty(
          "YouTube didn't offer a directly readable video file for that link.",
        );
      }
      caption = video.caption;
      videoUrls = video.videoUrls;
      pageDuration = video.durationSec;
      if (video.captionTrackUrl) {
        const sep = video.captionTrackUrl.includes("?") ? "&" : "?";
        const jsonText = await fetchTextWithCookies(
          `${video.captionTrackUrl}${sep}fmt=json3`,
          page.finalUrl,
          page.cookie,
        );
        if (jsonText) transcript = youtubeCaptionsToText(jsonText);
      }
    } else {
      return empty("Video reading only supports TikTok and YouTube links.");
    }

    const dir = await mkdtemp(join(tmpdir(), "video-import-"));
    try {
      const videoPath = join(dir, "video.mp4");
      let downloaded = false;
      for (const url of videoUrls.slice(0, 4)) {
        const bytes = await fetchBytes(url, page.finalUrl, page.cookie);
        if (bytes && bytes.byteLength > 20000) {
          await writeFile(videoPath, bytes);
          downloaded = true;
          break;
        }
      }
      if (!downloaded) return empty("Could not download the video file.");

      const { durationSec, frames } = await extractFrames(
        videoPath,
        dir,
        pageDuration,
      );
      if (frames.length === 0) {
        return empty("No frames could be read from the video.");
      }
      const titleLine = caption.split("\n")[0]?.trim() ?? "";
      return {
        ok: true,
        error: "",
        title: titleLine.replace(/#\S+/g, "").trim(),
        caption,
        transcript,
        durationSec,
        frames,
      };
    } catch (e) {
      return empty(
        e instanceof Error ? e.message : "Video processing failed.",
      );
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
}
