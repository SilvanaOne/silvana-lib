import { main } from "./main.js";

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
