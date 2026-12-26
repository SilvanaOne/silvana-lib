import type { BcsType } from "@mysten/sui/bcs";
import { Transaction } from "@mysten/sui/transactions";
import { SUI_CLOCK_OBJECT_ID } from "@mysten/sui/utils";
import type { AppMethod } from "./app_instance.js";
import {
  AgentBcs,
  AgentMethodBcs,
  decodeName,
  decodeObject,
  DeveloperBcs,
  DeveloperNamesBcs,
  SilvanaAppBcs,
  SilvanaRegistryBcs,
} from "./bcs.js";
import {
  listDynamicFields,
  readObject,
  readTableEntry,
  toAppMethod,
  toRecord,
} from "./objects.js";
import { silvanaRegistryPackage } from "./package.js";

type AgentChain =
  | "ethereum:mainnet"
  | "ethereum:sepolia"
  | "ethereum:holesky"
  | "ethereum:hoodi"
  | "mina:mainnet"
  | "mina:devnet"
  | "sui:mainnet"
  | "sui:testnet"
  | "sui:devnet"
  | "solana:mainnet"
  | "solana:testnet"
  | "solana:devnet"
  | "walrus:mainnet"
  | "walrus:testnet"
  | string; // other chains

export interface AgentMethod {
  dockerImage: string;
  dockerSha256?: string;
  minMemoryGb: number;
  minCpuCores: number;
  requiresTee: boolean;
}

export interface Agent {
  id: string;
  name: string;
  image?: string;
  description?: string;
  site?: string;
  chains: AgentChain[];
  methods: Record<string, AgentMethod>;
  defaultMethod?: AgentMethod;
  createdAt: number;
  updatedAt: number;
  version: number;
}

export interface Developer {
  id: string;
  name: string;
  github: string;
  image?: string;
  description?: string;
  site?: string;
  owner: string;
  agents: string[];
  createdAt: number;
  updatedAt: number;
  version: number;
}

export interface DeveloperNames {
  id: string;
  developer_address: string;
  names: string[];
  version: number;
}

export interface SilvanaApp {
  id: string;
  name: string;
  description?: string;
  methods: Record<string, AppMethod>;
  owner: string;
  createdAt: number;
  updatedAt: number;
  version: number;
  instances: string[];
}

export class AgentRegistry {
  private readonly registry: string;

  constructor(params: { registry: string }) {
    this.registry = params.registry;
  }

  static createAgentRegistry(params: {
    name: string;
    transaction?: Transaction;
  }): Transaction {
    const { name, transaction } = params;
    console.log("Creating agent registry", name);
    const tx = transaction ?? new Transaction();
    tx.moveCall({
      target: `${silvanaRegistryPackage}::registry::create_registry`,
      arguments: [tx.pure.string(name)],
    });

    return tx;
  }

  createDeveloper(params: {
    name: string;
    developerOwner: string;
    github: string;
    image?: string;
    description?: string;
    site?: string;
    transaction?: Transaction;
  }): Transaction {
    const { name, developerOwner, github, image, description, site, transaction } = params;
    const tx = transaction ?? new Transaction();

    tx.moveCall({
      target: `${silvanaRegistryPackage}::registry::add_developer`,
      arguments: [
        tx.object(this.registry),
        tx.pure.address(developerOwner),
        tx.pure.string(name),
        tx.pure.string(github),
        tx.pure.option("string", image ?? null),
        tx.pure.option("string", description ?? null),
        tx.pure.option("string", site ?? null),
        tx.object(SUI_CLOCK_OBJECT_ID),
      ],
    });

    return tx;
  }

  updateDeveloper(params: {
    name: string;
    github: string;
    image?: string;
    description?: string;
    site?: string;
    transaction?: Transaction;
  }): Transaction {
    const { name, github, image, description, site, transaction } = params;
    const tx = transaction ?? new Transaction();

    tx.moveCall({
      target: `${silvanaRegistryPackage}::registry::update_developer`,
      arguments: [
        tx.object(this.registry),
        tx.pure.string(name),
        tx.pure.string(github),
        tx.pure.option("string", image ?? null),
        tx.pure.option("string", description ?? null),
        tx.pure.option("string", site ?? null),
        tx.object(SUI_CLOCK_OBJECT_ID),
      ],
    });

    return tx;
  }

  removeDeveloper(params: {
    name: string;
    agentNames: string[];
    transaction?: Transaction;
  }): Transaction {
    const { name, agentNames, transaction } = params;
    const tx = transaction ?? new Transaction();

    tx.moveCall({
      target: `${silvanaRegistryPackage}::registry::remove_developer`,
      arguments: [
        tx.object(this.registry),
        tx.pure.string(name),
        tx.pure.vector("string", agentNames),
        tx.object(SUI_CLOCK_OBJECT_ID),
      ],
    });

    return tx;
  }

  createAgent(params: {
    developer: string;
    name: string;
    image?: string;
    description?: string;
    site?: string;
    chains: AgentChain[];
    transaction?: Transaction;
  }): Transaction {
    const { developer, name, image, description, site, chains, transaction } =
      params;
    const tx = transaction ?? new Transaction();

    tx.moveCall({
      target: `${silvanaRegistryPackage}::registry::add_agent`,
      arguments: [
        tx.object(this.registry),
        tx.pure.string(developer),
        tx.pure.string(name),
        tx.pure.option("string", image ?? null),
        tx.pure.option("string", description ?? null),
        tx.pure.option("string", site ?? null),
        tx.pure.vector("string", chains),
        tx.object(SUI_CLOCK_OBJECT_ID),
      ],
    });

    return tx;
  }

  updateAgent(params: {
    developer: string;
    name: string;
    image?: string;
    description?: string;
    site?: string;
    chains: AgentChain[];
    transaction?: Transaction;
  }): Transaction {
    const { developer, name, image, description, site, chains, transaction } =
      params;
    const tx = transaction ?? new Transaction();

    tx.moveCall({
      target: `${silvanaRegistryPackage}::registry::update_agent`,
      arguments: [
        tx.object(this.registry),
        tx.pure.string(developer),
        tx.pure.string(name),
        tx.pure.option("string", image ?? null),
        tx.pure.option("string", description ?? null),
        tx.pure.option("string", site ?? null),
        tx.pure.vector("string", chains),
        tx.object(SUI_CLOCK_OBJECT_ID),
      ],
    });

    return tx;
  }

  removeAgent(params: {
    developer: string;
    agent: string;
    transaction?: Transaction;
  }): Transaction {
    const { developer, agent, transaction } = params;
    const tx = transaction ?? new Transaction();

    tx.moveCall({
      target: `${silvanaRegistryPackage}::registry::remove_agent`,
      arguments: [
        tx.object(this.registry),
        tx.pure.string(developer),
        tx.pure.string(agent),
        tx.object(SUI_CLOCK_OBJECT_ID),
      ],
    });

    return tx;
  }

  addAgentMethod(params: {
    developer: string;
    agent: string;
    method: string;
    dockerImage: string;
    dockerSha256?: string;
    minMemoryGb: number;
    minCpuCores: number;
    requiresTee: boolean;
    transaction?: Transaction;
  }): Transaction {
    const {
      developer,
      agent,
      method,
      dockerImage,
      dockerSha256,
      minMemoryGb,
      minCpuCores,
      requiresTee,
      transaction,
    } = params;
    const tx = transaction ?? new Transaction();

    tx.moveCall({
      target: `${silvanaRegistryPackage}::registry::add_method`,
      arguments: [
        tx.object(this.registry),
        tx.pure.string(developer),
        tx.pure.string(agent),
        tx.pure.string(method),
        tx.pure.string(dockerImage),
        tx.pure.option("string", dockerSha256 ?? null),
        tx.pure.u16(minMemoryGb),
        tx.pure.u16(minCpuCores),
        tx.pure.bool(requiresTee),
        tx.object(SUI_CLOCK_OBJECT_ID),
      ],
    });

    return tx;
  }

  updateAgentMethod(params: {
    developer: string;
    agent: string;
    method: string;
    dockerImage: string;
    dockerSha256?: string;
    minMemoryGb: number;
    minCpuCores: number;
    requiresTee: boolean;
    transaction?: Transaction;
  }): Transaction {
    const {
      developer,
      agent,
      method,
      dockerImage,
      dockerSha256,
      minMemoryGb,
      minCpuCores,
      requiresTee,
      transaction,
    } = params;
    const tx = transaction ?? new Transaction();

    tx.moveCall({
      target: `${silvanaRegistryPackage}::registry::update_method`,
      arguments: [
        tx.object(this.registry),
        tx.pure.string(developer),
        tx.pure.string(agent),
        tx.pure.string(method),
        tx.pure.string(dockerImage),
        tx.pure.option("string", dockerSha256 ?? null),
        tx.pure.u16(minMemoryGb),
        tx.pure.u16(minCpuCores),
        tx.pure.bool(requiresTee),
        tx.object(SUI_CLOCK_OBJECT_ID),
      ],
    });

    return tx;
  }

  removeAgentMethod(params: {
    developer: string;
    agent: string;
    method: string;
    transaction?: Transaction;
  }): Transaction {
    const { developer, agent, method, transaction } = params;
    const tx = transaction ?? new Transaction();

    tx.moveCall({
      target: `${silvanaRegistryPackage}::registry::remove_method`,
      arguments: [
        tx.object(this.registry),
        tx.pure.string(developer),
        tx.pure.string(agent),
        tx.pure.string(method),
        tx.object(SUI_CLOCK_OBJECT_ID),
      ],
    });

    return tx;
  }

  addMethodToApp(params: {
    appName: string;
    methodName: string;
    description?: string;
    developerName: string;
    agentName: string;
    agentMethod: string;
    transaction?: Transaction;
  }): Transaction {
    const {
      appName,
      methodName,
      description,
      developerName,
      agentName,
      agentMethod,
      transaction,
    } = params;
    const tx = transaction ?? new Transaction();

    // Create the app method using app_method::new
    const appMethod = tx.moveCall({
      target: `${silvanaRegistryPackage}::app_method::new`,
      arguments: [
        tx.pure.option("string", description ?? null),
        tx.pure.string(developerName),
        tx.pure.string(agentName),
        tx.pure.string(agentMethod),
      ],
    });

    // Add the method to the app
    tx.moveCall({
      target: `${silvanaRegistryPackage}::registry::add_method_to_app`,
      arguments: [
        tx.object(this.registry),
        tx.pure.string(appName),
        tx.pure.string(methodName),
        appMethod,
      ],
    });

    return tx;
  }

  addMetadata(params: {
    appInstanceId: string;
    key: string;
    value: string;
    transaction?: Transaction;
  }): Transaction {
    const { appInstanceId, key, value, transaction } = params;
    const tx = transaction ?? new Transaction();

    tx.moveCall({
      target: `${silvanaRegistryPackage}::app_instance::add_metadata`,
      arguments: [
        tx.object(appInstanceId),
        tx.pure.string(key),
        tx.pure.string(value),
      ],
    });

    return tx;
  }

  setDefaultMethod(params: {
    developer: string;
    agent: string;
    method: string;
    transaction?: Transaction;
  }): Transaction {
    const { developer, agent, method, transaction } = params;
    const tx = transaction ?? new Transaction();

    tx.moveCall({
      target: `${silvanaRegistryPackage}::registry::set_default_method`,
      arguments: [
        tx.object(this.registry),
        tx.pure.string(developer),
        tx.pure.string(agent),
        tx.pure.string(method),
        tx.object(SUI_CLOCK_OBJECT_ID),
      ],
    });

    return tx;
  }

  removeDefaultMethod(params: {
    developer: string;
    agent: string;
    transaction?: Transaction;
  }): Transaction {
    const { developer, agent, transaction } = params;
    const tx = transaction ?? new Transaction();

    tx.moveCall({
      target: `${silvanaRegistryPackage}::registry::remove_default_method`,
      arguments: [
        tx.object(this.registry),
        tx.pure.string(developer),
        tx.pure.string(agent),
        tx.object(SUI_CLOCK_OBJECT_ID),
      ],
    });

    return tx;
  }

  async getDeveloper(params: { name: string }): Promise<Developer | undefined> {
    try {
      const developer = await this.readEntry("developers", DeveloperBcs, {
        type: "0x1::string::String",
        key: params.name,
      });
      if (!developer) return undefined;
      const agents = await listDynamicFields(developer.agents.id);

      return {
        id: developer.id,
        name: developer.name,
        github: developer.github,
        image: developer.image ?? undefined,
        description: developer.description ?? undefined,
        site: developer.site ?? undefined,
        owner: developer.owner,
        agents: agents.map((agent) => String(decodeName(agent.name))),
        createdAt: Number(developer.created_at),
        updatedAt: Number(developer.updated_at),
        version: Number(developer.version),
      };
    } catch (error) {
      console.error("Error fetching developer:", error);
      return undefined;
    }
  }

  /**
   * Reads the names of the developers that an address has registered. When the registry's admin registers one
   * for somebody else, the contract puts the name into the admin's list, not into the owner's. The owner of a
   * developer is in `owner` of `getDeveloper()`.
   */
  async getDeveloperNames(params: {
    developerAddress: string;
  }): Promise<DeveloperNames | undefined> {
    try {
      const developerNames = await this.readEntry(
        "developers_index",
        DeveloperNamesBcs,
        { type: "address", key: params.developerAddress }
      );
      if (!developerNames) return undefined;

      return {
        id: developerNames.id,
        developer_address: developerNames.developer,
        names: developerNames.names,
        version: Number(developerNames.version),
      };
    } catch (error) {
      console.error("Error fetching developer names:", error);
      return undefined;
    }
  }

  async getAgent(params: {
    developer: string;
    agent: string;
  }): Promise<Agent | undefined> {
    try {
      const developer = await this.readEntry("developers", DeveloperBcs, {
        type: "0x1::string::String",
        key: params.developer,
      });
      if (!developer) return undefined;
      const agent = await readTableEntry(AgentBcs, {
        tableId: developer.agents.id,
        type: "0x1::string::String",
        key: params.agent,
      });
      if (!agent) return undefined;

      return {
        id: agent.id,
        name: agent.name,
        image: agent.image ?? undefined,
        description: agent.description ?? undefined,
        site: agent.site ?? undefined,
        chains: agent.chains,
        methods: toRecord(agent.methods, toAgentMethod),
        defaultMethod: agent.default_method
          ? toAgentMethod(agent.default_method)
          : undefined,
        createdAt: Number(agent.created_at),
        updatedAt: Number(agent.updated_at),
        version: Number(agent.version),
      };
    } catch (error) {
      console.error("Error fetching agent:", error);
      return undefined;
    }
  }

  async getApp(params: { name: string }): Promise<SilvanaApp | undefined> {
    try {
      const app = await this.readEntry("apps", SilvanaAppBcs, {
        type: "0x1::string::String",
        key: params.name,
      });
      if (!app) return undefined;

      return {
        id: app.id,
        name: app.name,
        description: app.description ?? undefined,
        methods: toRecord(app.methods, toAppMethod),
        owner: app.owner,
        createdAt: Number(app.created_at),
        updatedAt: Number(app.updated_at),
        version: Number(app.version),
        instances: app.instances.contents,
      };
    } catch (error) {
      console.error("Error fetching app:", error);
      return undefined;
    }
  }

  /** Reads an entry of one of the registry's tables. */
  private async readEntry<T>(
    table: "developers" | "developers_index" | "apps",
    struct: BcsType<T, any>,
    name: { type: string; key: string }
  ): Promise<T | undefined> {
    const registry = await readObject(this.registry);
    if (!registry) return undefined;
    const { id } = decodeObject(SilvanaRegistryBcs, registry)[table];
    return readTableEntry(struct, { tableId: id, ...name });
  }

  createApp(params: {
    name: string;
    owner: string;
    description?: string;
    transaction?: Transaction;
  }): Transaction {
    const { name, owner, description, transaction } = params;
    const tx = transaction ?? new Transaction();

    tx.moveCall({
      target: `${silvanaRegistryPackage}::registry::add_app`,
      arguments: [
        tx.object(this.registry),
        tx.pure.string(name),
        tx.pure.address(owner),
        tx.pure.option("string", description ?? null),
        tx.object(SUI_CLOCK_OBJECT_ID),
      ],
    });

    return tx;
  }

  removeApp(params: { name: string; transaction?: Transaction }): Transaction {
    const { name, transaction } = params;
    const tx = transaction ?? new Transaction();

    tx.moveCall({
      target: `${silvanaRegistryPackage}::registry::remove_app`,
      arguments: [
        tx.object(this.registry),
        tx.pure.string(name),
        tx.object(SUI_CLOCK_OBJECT_ID),
      ],
    });

    return tx;
  }

  static async getDockerImageDetails(params: { dockerImage: string }): Promise<
    | {
        sha256: string;
        numberOfLayers: number;
      }
    | undefined
  > {
    try {
      const { dockerImage } = params;

      // Parse image_source to extract repository and tag
      const colonPos = dockerImage.lastIndexOf(":");
      const name = (
        colonPos !== -1 ? dockerImage.slice(0, colonPos) : dockerImage
      ).replace(/^docker\.io\//, "");
      // Docker Hub keeps the images without a namespace, such as `nginx`, in `library`
      const repository = name.includes("/") ? name : `library/${name}`;
      const tag = colonPos !== -1 ? dockerImage.slice(colonPos + 1) : "latest";

      // 1. Get token
      const tokenResponse = await fetch(
        "https://auth.docker.io/token?" +
          new URLSearchParams({
            service: "registry.docker.io",
            scope: `repository:${repository}:pull`,
          })
      );

      if (!tokenResponse.ok) {
        return undefined;
      }

      const tokenData = await tokenResponse.json();
      const token = tokenData.token;

      if (!token) {
        return undefined;
      }

      // 2. Fetch manifest/index
      const manifestResponse = await fetch(
        `https://registry-1.docker.io/v2/${repository}/manifests/${tag}`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept:
              "application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.v2+json",
          },
        }
      );

      if (!manifestResponse.ok) {
        return undefined;
      }

      const contentType = manifestResponse.headers.get("content-type") || "";

      // Extract the digest from the response headers
      let digest = manifestResponse.headers.get("docker-content-digest") || "";

      let manifest: any;

      if (contentType.includes("index") || contentType.includes("list")) {
        // This is a manifest index (multi-platform)
        const idx = await manifestResponse.json();

        // Pick amd64/linux manifest
        const platformManifest = idx.manifests?.find(
          (m: any) =>
            m.platform?.architecture === "amd64" && m.platform?.os === "linux"
        );

        if (!platformManifest) {
          return undefined;
        }

        const platformDigest = platformManifest.digest;

        // 3. Fetch the actual manifest
        const actualManifestResponse = await fetch(
          `https://registry-1.docker.io/v2/${repository}/manifests/${platformDigest}`,
          {
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: "application/vnd.docker.distribution.manifest.v2+json",
            },
          }
        );

        if (!actualManifestResponse.ok) {
          return undefined;
        }

        manifest = await actualManifestResponse.json();

        // Update digest from the actual manifest response
        const actualDigest = actualManifestResponse.headers.get(
          "docker-content-digest"
        );
        if (actualDigest) {
          digest = actualDigest;
        }
      } else {
        // This is already a direct manifest (single platform)
        manifest = await manifestResponse.json();
      }

      if (!manifest?.layers || !Array.isArray(manifest.layers)) {
        return undefined;
      }

      const numberOfLayers = manifest.layers.length;

      // Remove the "sha256:" prefix if present
      const sha256 = digest.startsWith("sha256:") ? digest.slice(7) : digest;

      if (!sha256) {
        return undefined;
      }

      return {
        sha256,
        numberOfLayers,
      };
    } catch (error) {
      console.error("Error fetching Docker image details:", error);
      return undefined;
    }
  }
}

function toAgentMethod(method: typeof AgentMethodBcs.$inferType): AgentMethod {
  return {
    dockerImage: method.docker_image,
    dockerSha256: method.docker_sha256 ?? undefined,
    minMemoryGb: method.min_memory_gb,
    minCpuCores: method.min_cpu_cores,
    requiresTee: method.requires_tee,
  };
}
