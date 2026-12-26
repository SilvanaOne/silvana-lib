/**
 * A private key as a separate word, also after an escaped line break or tab in nested JSON.
 * A proof is a long base64 string and can contain a similar text.
 */
const PRIVATE_KEY =
  /(?<=^|[^\w+/]|\\[bfnrt])EK[1-9A-HJ-NP-Za-km-z]{50}(?![\w+/=])/g;

/**
 * Serializes a transaction for the prover without private keys. The API requests have optional fields for them,
 * but the prover gets a signed transaction and does not need them, and the cloud stores what it gets.
 */
export function stringifyWithoutPrivateKeys(value: unknown): string {
  return JSON.stringify(
    value,
    (key, field) => {
      if (/PrivateKey$/i.test(key)) return undefined;
      return typeof field === "string"
        ? field.replace(PRIVATE_KEY, "[private key]")
        : field;
    },
    2
  );
}
