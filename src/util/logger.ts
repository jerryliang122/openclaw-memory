/**
 * Logging surface used inside the plugin.
 *
 * The host `PluginLogger` marks `debug` as optional, so the plugin wraps it in
 * a logger with guaranteed methods and never crashes on a missing level.
 */
export type Logger = {
  debug: (message: string) => void;
  info: (message: string) => void;
  warn: (message: string) => void;
  error: (message: string) => void;
};

type HostLogger = {
  debug?: (message: string) => void;
  info: (message: string) => void;
  warn: (message: string) => void;
  error: (message: string) => void;
};

/** Adapt the host logger to the plugin logger. */
export function createLogger(host: HostLogger): Logger {
  return {
    debug: (message) => host.debug?.(message),
    info: (message) => host.info(message),
    warn: (message) => host.warn(message),
    error: (message) => host.error(message),
  };
}
