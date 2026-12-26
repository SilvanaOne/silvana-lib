import { Mina, Permissions } from "o1js";

type Account = ReturnType<typeof Mina.getAccount>;

const proof = kind(Permissions.proof());
const impossible = kind(Permissions.impossible());

function kind(permission: Permissions["send"]): string {
  const { constant, signatureNecessary, signatureSufficient } = permission;
  return [constant, signatureNecessary, signatureSufficient].join();
}

/**
 * Anybody can deploy a contract with one of our verification keys and give it other permissions.
 * Throws if the holder of its private key could change the state or the code without the methods of the contract.
 * It accepts contracts whose own methods can change the code.
 */
export function assertContractPermissions(
  name: string,
  { permissions }: Account
): void {
  const { access, editState, setPermissions, setVerificationKey } = permissions;
  if (
    kind(access) !== proof ||
    kind(editState) !== proof ||
    kind(setPermissions) !== impossible ||
    ![proof, impossible].includes(kind(setVerificationKey.auth))
  )
    throw new Error(`The ${name} has wrong permissions`);
}

/** Throws if one of the permissions of the account is not the default one or the given one. */
export function assertExactPermissions(
  name: string,
  { permissions }: Account,
  changes: Partial<Permissions>
): void {
  const { setVerificationKey, ...expected } = {
    ...Permissions.default(),
    ...changes,
  };
  const names = Object.keys(expected) as (keyof typeof expected)[];
  if (
    kind(permissions.setVerificationKey.auth) !==
      kind(setVerificationKey.auth) ||
    names.some((key) => kind(permissions[key]) !== kind(expected[key]))
  )
    throw new Error(`The ${name} has wrong permissions`);
}
