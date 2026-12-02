// Typed RPC client. Types come straight from `server/src/actions.ts` — no
// codegen. The `api` proxy POSTs `{action, args}` to `/actions` and returns
// the typed response.
//
// `import type { Actions }` is type-only by design: the client bundle never
// pulls in any server runtime (pg, fs, etc.). With
// `verbatimModuleSyntax: true`, dropping `type` is a compile error.

import type { Actions } from "../../server/src/actions";
import { getDeviceId } from "./device";

export type ApiResponse<_T, K extends keyof Actions> = Actions[K]["response"];
export type ApiRequest<_T, K extends keyof Actions> = Actions[K]["request"];

type Api = {
  [K in keyof Actions]: (
    args: Actions[K]["request"],
  ) => Promise<Actions[K]["response"]>;
};

async function callAction(
  action: string,
  args: unknown,
): Promise<unknown> {
  const res = await fetch("/actions", {
    method: "POST",
    // Per-device isolation (ARCHITECTURE.md §9): this install's anonymous
    // device ID, generated on first launch and stored in localStorage.
    // The server rejects the call without it (400 DEVICE_ID_REQUIRED)
    // rather than sharing state between devices.
    headers: {
      "content-type": "application/json",
      "X-Device-Id": getDeviceId(),
    },
    body: JSON.stringify({ action, args }),
  });
  let data: { error?: { code?: string; message?: string } } = {};
  try {
    data = (await res.json()) as typeof data;
  } catch {
    // Non-JSON response (server down, proxy error).
  }
  if (!res.ok) {
    throw new Error(
      data?.error?.message ?? `Request failed (${res.status}).`,
    );
  }
  return data;
}

export const api = new Proxy(
  {},
  {
    get(_target, action: string) {
      return (args: unknown) => callAction(action, args);
    },
  },
) as unknown as Api;
