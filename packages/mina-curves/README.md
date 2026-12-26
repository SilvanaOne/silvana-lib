# @silvana-one/mina-curves

Checks Mina signatures and calculates the Poseidon hash with `bigint` only. It does not need o1js, so it is small and loads fast.

## Install

```sh
npm install @silvana-one/mina-curves
```

It needs Node 26 or newer, or a bundler for the browser.

## Usage

```ts
import { poseidon, verifySignature } from "@silvana-one/mina-curves";

// a signature that was made with Signature.create(privateKey, fields) of o1js
const isValid = verifySignature({
  data: [123n, 456n],
  signature: {
    r: 19996910013141570341263734673999978016031842709489071252992906391155381778902n,
    s: 3955505917773286787189402766131368989164806632077003535544705187409914383142n,
  },
  publicKey: {
    x: 23870790172301888504759036806304867767472357997524493282691794869180801897430n,
    isOdd: true,
  },
});
console.log(isValid); // true

// the same as Poseidon.hash([Field(1), Field(2)]) of o1js
console.log(poseidon([1n, 2n]));
```

## License

Apache-2.0
