import { Secp256k1Keypair } from "@mysten/sui/keypairs/secp256k1";
import { Transaction, UpgradePolicy } from "@mysten/sui/transactions";

export async function buildUpgradeTx(params: {
  modules: string[];
  dependencies: string[];
  digest: number[];
  address: string;
  keypair: Secp256k1Keypair;
  packageID: string;
  upgradeCap: string;
}): Promise<{
  tx: Transaction;
}> {
  const {
    modules,
    dependencies,
    digest,
    address,
    keypair,
    packageID,
    upgradeCap,
  } = params;
  const tx = new Transaction();
  const ticket = tx.moveCall({
    target: "0x2::package::authorize_upgrade",
    arguments: [
      tx.object(upgradeCap),
      tx.pure.u8(UpgradePolicy.COMPATIBLE),
      tx.pure.vector("u8", digest),
    ],
  });
  const upgradeData = tx.upgrade({
    package: packageID,
    ticket,
    modules,
    dependencies,
  });
  const commitData = tx.moveCall({
    target: "0x2::package::commit_upgrade",
    arguments: [tx.object(upgradeCap), upgradeData],
  });

  // The SDK selects the gas coins and finds the budget with a simulation. The network refuses a budget below
  // its minimum, which grows with the package and is above 1 SUI on testnet even for a small one.
  tx.setSender(address);
  tx.setGasOwner(address);

  return { tx };
}
