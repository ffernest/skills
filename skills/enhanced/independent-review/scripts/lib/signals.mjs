// Cleaning up when a signal is about to end the process, which skips any
// `finally`.
const SIGNALS = ["SIGHUP", "SIGINT", "SIGTERM"];

/**
 * Runs `cleanup` if a signal arrives, then lets the signal end the process.
 * Returns the function that stops watching.
 */
export function onFatalSignal(cleanup) {
  const interrupted = (signal) => {
    cleanup();
    stop();
    // With another listener left, passing the signal on is that one's job.
    if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
  };
  const stop = () => SIGNALS.forEach((signal) => process.removeListener(signal, interrupted));
  SIGNALS.forEach((signal) => process.on(signal, interrupted));
  return stop;
}
