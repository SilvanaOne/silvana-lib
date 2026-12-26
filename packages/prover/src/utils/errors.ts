/**
 * The texts of V8 and WebAssembly for a crash or a lack of memory, and of o1js for threads that did not start:
 * o1js never starts them again. A crash of the native prover is not here, because it ends the process.
 */
const POISONED =
  /RuntimeError: |out of memory|memory access out of bounds|allocation failed|(cannot|could not) allocate memory|unable to grow instance memory|wasm worker|worker initialization failure/i;

/**
 * Tells whether the error has damaged the process, so that the next jobs would fail in it, too:
 * a WebAssembly crash, a lack of memory, or prover threads that did not start.
 *
 * Only after such an error call `cloud.forceWorkerRestart()`. A wrong verification key, a failed
 * precondition or a network error would happen again after a restart, or has nothing to do with the process.
 *
 * @param error - The error from a `catch` block. Its `cause` is checked, too.
 */
export function isEnvironmentPoisoned(error: unknown): boolean {
  const checked = new Set<unknown>();
  for (
    let current = error;
    current && !checked.has(current);
    current = (current as { cause?: unknown }).cause
  ) {
    checked.add(current);
    if (typeof current === "string") return POISONED.test(current);
    const { name, message } = current as { name?: unknown; message?: unknown };
    // WebAssembly.RuntimeError. The name is the same in every realm, unlike the class
    if (name === "RuntimeError") return true;
    if (typeof message === "string" && POISONED.test(message)) return true;
  }
  return false;
}
