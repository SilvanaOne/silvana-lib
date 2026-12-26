/**
 * Writes a type as JSON-RPC did: `0x2::coin::Coin<0x2::sui::SUI>`, where the SDK now writes all addresses
 * with 64 digits. JSON-RPC shortened only the addresses of the system packages and objects.
 */
export function toTypeName(type: string): string {
  return type
    .replace(/0x0*([0-356]|dee9)(?=::)/g, "0x$1")
    .replace(/,\s*/g, ", ");
}
