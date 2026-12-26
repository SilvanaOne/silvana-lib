/**
 * Reads an environment variable, or returns `undefined` where `process` doesn't exist, as in a browser.
 *
 * Always write the variable out: `readEnv(() => process.env.NEXT_PUBLIC_SUI_CHAIN)`. Next.js and other
 * bundlers replace exactly that text with the value at build time, and the value then has to work without
 * a `process` object. That is why this catches the error instead of testing `typeof process` first.
 */
export function readEnv(read: () => string | undefined): string | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}
