import { useEffect, useRef } from "react";
import { loadTurnstile, type TurnstileApi } from "./turnstile.ts";

type TurnstileWidgetProps = {
  /** Public site key. When undefined the widget renders nothing (protection off). */
  readonly siteKey: string | undefined;
  /** Receives the latest token, or undefined when it expires or is reset. */
  readonly onToken: (token: string | undefined) => void;
  /** Incrementing value that forces a fresh challenge (e.g. after a run). */
  readonly resetNonce: number;
};

/** Render a managed Turnstile challenge and surface its token to the parent. */
export function TurnstileWidget({ siteKey, onToken, resetNonce }: TurnstileWidgetProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const apiRef = useRef<TurnstileApi>(undefined);
  const widgetIdRef = useRef<string>(undefined);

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
          "expired-callback": () => onToken(undefined),
          "error-callback": () => onToken(undefined),
        });
      })
      .catch(() => onToken(undefined));

    return () => {
      cancelled = true;
      if (apiRef.current !== undefined && widgetIdRef.current !== undefined) {
        apiRef.current.remove(widgetIdRef.current);
      }
      widgetIdRef.current = undefined;
      onToken(undefined);
    };
  }, [siteKey, onToken]);

  useEffect(() => {
    if (resetNonce === 0) return;
    if (apiRef.current !== undefined && widgetIdRef.current !== undefined) {
      apiRef.current.reset(widgetIdRef.current);
      onToken(undefined);
    }
  }, [resetNonce, onToken]);

  if (siteKey === undefined) return null;
  return <div className="turnstile-widget" ref={containerRef} />;
}
