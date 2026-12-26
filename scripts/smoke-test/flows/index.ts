import type { FlowDefinition } from "../flow.js";
import { auctionFlow } from "./auction.js";
import { curveFlow } from "./curve.js";
import { nftFlow } from "./nft.js";
import { advancedTokenFlow, standardTokenFlow } from "./token.js";

export const flows: Record<string, FlowDefinition> = Object.fromEntries(
  [nftFlow, standardTokenFlow, advancedTokenFlow, curveFlow, auctionFlow].map(
    (flow) => [flow.name, flow]
  )
);
