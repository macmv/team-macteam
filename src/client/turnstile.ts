// Browser helpers for Cloudflare Turnstile. The widget proves a visitor is
// human without a login prompt, so the site stays publicly accessible while
// expensive actions (starting a workflow run) can require a fresh token.

/** Options accepted by `window.turnstile.render`. */
type TurnstileRenderOptions = {
  readonly sitekey: string;
  readonly callback?: (token: string) => void;
  readonly "expired-callback"?: () => void;
  readonly "error-callback"?: () => void;
  readonly theme?: "auto" | "light" | "dark";
  readonly size?: "normal" | "flexible" | "compact";
  readonly appearance?: "always" | "execute" | "interaction-only";
};

/** The subset of the Turnstile browser API this app relies on. */
export type TurnstileApi = {
  readonly render: (container: HTMLElement, options: TurnstileRenderOptions) => string;
  readonly reset: (widgetId?: string) => void;
  readonly remove: (widgetId?: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
    onloadTurnstileCallback?: () => void;
  }
}

const SCRIPT_SRC =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=onloadTurnstileCallback";

let loadPromise: Promise<TurnstileApi> | undefined;

/** Load the Turnstile script once and resolve with its browser API. */
export function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile !== undefined) return Promise.resolve(window.turnstile);
  if (loadPromise !== undefined) return loadPromise;

  loadPromise = new Promise<TurnstileApi>((resolve, reject) => {
    window.onloadTurnstileCallback = () => {
      if (window.turnstile) resolve(window.turnstile);
      else reject(new Error("Turnstile loaded without an API"));
    };
    const script = document.createElement("script");
    script.src = SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.addEventListener("error", () => {
      loadPromise = undefined;
      reject(new Error("Turnstile script failed to load"));
    });
    // oxlint-disable-next-line unicorn/prefer-dom-node-append -- Worker DOM types select Body.append
    document.head.appendChild(script);
  });
  return loadPromise;
}

/** Fetch the public site key from the worker. Returns `undefined` when unset. */
export async function fetchTurnstileSiteKey(): Promise<string | undefined> {
  try {
    const response = await fetch("/api/config");
    if (!response.ok) return undefined;
    const body = (await response.json()) as { turnstileSiteKey?: string | null };
    return body.turnstileSiteKey ?? undefined;
  } catch {
    return undefined;
  }
}
