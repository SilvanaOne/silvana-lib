# NFT metadata

`Metadata` is an example of how to keep the metadata of an NFT. It is not a part of the standard: an NFT stores only a root and an IPFS hash, so you can use another format.

- The metadata is a JSON file on IPFS. The field `storage` of the NFT has its hash.
- All traits are also in a Merkle map. The field `metadata` of the NFT has its root. So a proof can show one trait, or change it, without the others.
- A private trait is in the Merkle map, but not in the public file.

## Create metadata

```ts
import { ColorPlugin, Metadata } from "@silvana-one/nft";

const metadata = new Metadata({
  name: "Color NFT",
  image: "https://example.com/image.png",
  description: "An example",
  plugins: [new ColorPlugin()], // for the type "color"
});
metadata.addTrait({ key: "artist", type: "string", value: "Alice" });
metadata.addTrait({ key: "background", type: "color", value: "red" });
metadata.addTrait({
  key: "note",
  type: "text",
  value: "Only the owner knows this text",
  isPrivate: true,
});

const publicFile = metadata.toJSON(); // without the private traits
const privateFile = metadata.toJSON(true); // with all traits

// checkRoot works only with all traits
const copy = Metadata.fromJSON({
  json: privateFile,
  checkRoot: true,
  plugins: [new ColorPlugin()],
});
console.log(copy.map.root.equals(metadata.map.root).toBoolean()); // true
```

| Type of a trait | Value |
| --- | --- |
| `string` | Text of up to 30 bytes in UTF-8 (30 Latin letters), stored in one field |
| `text`, `image`, `url` | Longer text, stored as the Merkle tree `Text` |
| `field`, `number`, `address` | `Field`, `UInt64` or `PublicKey` |
| `map`, `tree` | Another `Metadata` or `MetadataTree` |
| name of a plugin | What the plugin supports |

The Merkle map has space for 2^19 - 1 traits. The name, the image, the description and the banner use one place each.

## Mint an NFT with metadata

`pinMetadata()` writes the public file to IPFS with Pinata. It needs the environment variable `PINATA_JWT`.

```ts
import {
  fieldFromString,
  Metadata,
  MintParams,
  NFTData,
  pinMetadata,
} from "@silvana-one/nft";
import { Storage } from "@silvana-one/storage";
import { Field, PublicKey, UInt32, UInt64 } from "o1js";

export async function createMintParams(params: {
  metadata: Metadata;
  owner: PublicKey;
  address: PublicKey;
  tokenId: Field; // collection.deriveTokenId()
}) {
  const { metadata, owner, address, tokenId } = params;
  const { ipfsHash, metadataRoot, privateMetadata } =
    await pinMetadata(metadata);
  const mintParams = new MintParams({
    name: fieldFromString(metadata.name),
    address,
    tokenId,
    data: NFTData.new({ owner }),
    fee: UInt64.zero,
    metadata: metadataRoot,
    storage: Storage.fromString(ipfsHash),
    metadataVerificationKeyHash: Field(0),
    expiry: UInt32.MAXINT(),
  });
  // Keep privateMetadata: without it, nobody can prove or change the traits.
  return { mintParams, privateMetadata };
}
```

## Check metadata

- Without private traits, anybody can load the file, calculate the root with `Metadata.fromJSON({ json, checkRoot: true })`, and compare it with the field `metadata` of the NFT.
- With private traits, this is not possible. The owner has to give a proof for the trait.
- A private trait is only hashed, without a random part. If a value is easy to guess, for example "yes" or "no", anybody can try all values and compare the root.
- To change the metadata later, mint the NFT with `canChangeMetadata` and with the hash of the verification key of your ZkProgram, see [FLAGS.md](FLAGS.md). `src/zkprogram-example` has an example.

## Example of a file

```json
{
  "name": "Prissie",
  "image": "https://example.com/image.png",
  "metadataRoot": "ROOT",
  "traits": [
    { "key": "name", "type": "string", "value": "Prissie" },
    {
      "key": "image",
      "type": "image",
      "value": "https://example.com/image.png"
    },
    { "key": "artist", "type": "string", "value": "Alice" }
  ]
}
```
