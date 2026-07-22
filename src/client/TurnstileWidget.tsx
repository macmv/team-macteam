import { useEffect, useRef } from "react";
import { loadTurnstile, type TurnstileApi } from "./turnstile.ts";

type TurnstileWidgetProps = {
  /** Public site key. When undefined the widget renders nothing (protection off). */
  readonly siteKey: string | undefined;
  /** Receives the latest token, or undefined when it expires or is reset. */
  readonly onToken: (token?: string) => void;
  /** Incrementing value that forces a fresh challenge (e.g. after a run). */
  readonly resetNonce: number;
};

/** Render a managed Turnstile challenge and surface its token to the parent. */
export function TurnstileWidget({ siteKey, onToken, resetNonce }: TurnstileWidgetProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const apiRef = useRef<TurnstileApi | null>(null);
  const widgetIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (siteKey === undefined || containerRef.current === null) return;
    const container = containerRef.current;
    let cancelled = false;

    void loadTurnstile()
      .then((api) => {
        if (cancelled) return;
        apiRef.current = api;
        widgetIdRef.current = api.render(container, {
          sitekey: siteKey,
          // Stay out of the UI: only surface a challenge if Cloudflare
          // decides interaction is genuinely required.
          appearance: "interaction-only",
          callback: (token) => onToken(token),
          "expired-callback": () => onToken(),
          "error-callback": () => onToken(),
        });
      })
      .catch(() => onToken());

    return () => {
      cancelled = true;
      if (apiRef.current && widgetIdRef.current) {
        apiRef.current.remove(widgetIdRef.current);
      }
      widgetIdRef.current = null;
      onToken();
    };
  }, [siteKey, onToken]);

  useEffect(() => {
    if (resetNonce === 0) return;
    if (apiRef.current && widgetIdRef.current) {
      apiRef.current.reset(widgetIdRef.current);
      onToken();
    }
  }, [resetNonce, onToken]);

  if (siteKey === undefined) return null;
  return <div className="turnstile-widget" ref={containerRef} />;
}
