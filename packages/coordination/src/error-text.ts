/**
 * The reason of an error for the log. The `message` of an `RpcError` is empty when the server answered with
 * nothing but an HTTP status, for example because the URL is wrong. The reason is in its `code` then.
 */
export function errorText(error: any): string {
  return error?.message || error?.code || String(error);
}
