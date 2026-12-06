import { pino, type Logger } from "pino";

/** onError: every record logged as an error or worse, for the owner's alerts (alerts/alert-service.ts). */
export function createLogger(level: string, onError?: (message: string, detail: string) => void): Logger {
  return pino({
    level,
    hooks: {
      logMethod(args, method, levelNumber) {
        if (onError && levelNumber >= 50) {
          const [first, second] = args as [unknown, unknown];
          const err = (first as { err?: unknown } | undefined)?.err ?? (first instanceof Error ? first : undefined);
          const message = typeof first === "string" ? first : typeof second === "string" ? second : "error";
          try { onError(message, err instanceof Error ? err.message : ""); } catch { /* the log itself must go on */ }
        }
        method.apply(this, args);
      },
    },
    // Defence in depth: tokens must never reach logs even if an object slips through.
    redact: {
      paths: ["*.token", "*.deviceToken", "*.sharedToken", "*.password", "*.apiKey", "*.value", "req.headers.authorization", "req.headers.cookie"],
      censor: "[redacted]",
    },
  });
}
