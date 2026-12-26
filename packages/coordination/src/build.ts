/** Runs `sui move build`. This needs version 1.63.3 or newer of the `sui` command. */
export async function buildMovePackage(path: string): Promise<{
  modules: string[];
  dependencies: string[];
  digest: number[];
}> {
  const { execFileSync } = await import("child_process");
  let bytes:
    | {
        modules: string[];
        dependencies: string[];
        digest: number[];
      }
    | undefined = undefined;

  console.log("Running sui client publish command...");
  try {
    // without a shell, which would split a path with spaces and run commands in it
    const output = execFileSync(
      "sui",
      [
        "move",
        "build",
        "--dump-bytecode-as-base64",
        "--no-tree-shaking",
        "--path",
        path,
      ],
      {
        encoding: "utf-8",
      }
    );
    bytes = JSON.parse(output);
    if (!bytes) {
      throw new Error("Error building package");
    }
    return bytes;
    //console.log("Command output:", bytes);
  } catch (error) {
    console.error("Error running command:", error);
    throw error;
  }
}
