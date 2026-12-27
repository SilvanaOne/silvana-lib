// WASM can use at most 4 GB of memory, and that is not enough to compile all the contracts in one process.
// o1js reads this variable when it is loaded, so main.js is imported after it.
process.env.O1JS_BACKEND ??= "native";
const { main } = await import("./main.js");

process.once("SIGINT", () => {
  console.error("\nInterrupted. The journal has all the steps, see README.md.");
  process.exit(130);
});

try {
  await main(process.argv.slice(2));
  process.exit(); // the thread pool of o1js keeps the process alive
} catch (error: any) {
  console.error(`\n${error?.message ?? error}`);
  process.exit(1);
}
