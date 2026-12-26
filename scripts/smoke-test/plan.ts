// What a flow costs and how long it takes, before it starts.
import assert from "node:assert";
import { AccountUpdate, UInt64 } from "o1js";
import {
  ACCOUNT_FEE,
  FlowContext,
  FlowDefinition,
  formatMina,
  PAYER,
  Step,
  transaction,
} from "./flow.js";

export interface PlannedStep extends Step {
  /** All the steps that must be in a block before this one. */
  after: string[];
  /** The number of transactions in the longest chain that ends with this step. */
  level: number;
}

export interface FlowPlan {
  flow: FlowDefinition;
  steps: PlannedStep[];
  fee: bigint;
  /** The most that can be missing from the balance of the payer at one time. */
  need: bigint;
  /** What does not come back: the fees and the new accounts. */
  cost: bigint;
  /** The number of transactions in the longest chain. */
  levels: number;
}

const sum = (amounts: bigint[]) => amounts.reduce((a, b) => a + b, 0n);

/** Adds the first step, which funds the participants, and the last ones, which return their MINA. */
export function planFlow(flow: FlowDefinition, fee: bigint): FlowPlan {
  const { participants } = flow;
  const returns = participants.map((name): Step => ({
    ...returnStep(name),
    after: flow.steps
      .filter(({ receives }) => receives?.[name])
      .map((step) => step.name),
  }));
  const withReturns = order([...flow.steps, ...returns]);
  const funding = Object.fromEntries(
    participants.map((name) => [name, needOf(name, withReturns, fee)])
  );
  const first = participants.length > 0 ? [fundStep(funding)] : [];
  const steps = order([
    ...first,
    ...flow.steps.map((step) => ({
      ...step,
      // everything waits for the first step, directly or not
      after: [...(step.after ?? []), ...first.map(({ name }) => name)],
    })),
    ...returns.map((step) => {
      const name = step.sender;
      const own = withReturns.filter(({ sender }) => sender === name);
      const rest =
        funding[name] +
        sum(withReturns.map(({ receives }) => receives?.[name] ?? 0n)) -
        sum(own.map(({ pays }) => pays + fee));
      return { ...step, pays: rest, receives: { [PAYER]: rest } };
    }),
  ]);

  return {
    flow,
    steps,
    fee,
    need:
      needOf(PAYER, steps, fee) +
      // in case the flow fails
      BigInt(flow.cleanup.length) * fee,
    cost:
      sum(
        steps
          .filter(({ sender }) => sender === PAYER)
          .map(({ pays }) => pays + fee)
      ) - sum(steps.map(({ receives }) => receives?.[PAYER] ?? 0n)),
    levels: Math.max(...steps.map(({ level }) => level)),
  };
}

/** Adds the previous step of the same sender to `after`, and the level. */
function order(steps: Step[]): PlannedStep[] {
  const result = new Map<string, PlannedStep>();
  const last = new Map<string, string>();
  for (const step of steps) {
    assert(!result.has(step.name), `two steps with the name ${step.name}`);
    const previous = last.get(step.sender);
    const after = [
      ...new Set([...(step.after ?? []), ...(previous ? [previous] : [])]),
    ];
    const levels = after.map((name) => {
      const found = result.get(name);
      assert(found, `${step.name} is before ${name}`);
      return found.level;
    });
    result.set(step.name, {
      ...step,
      after,
      level: 1 + Math.max(0, ...levels),
    });
    last.set(step.sender, step.name);
  }
  return [...result.values()];
}

/** The balance that the account must have at the start. It counts only the MINA that has surely arrived. */
function needOf(name: string, steps: PlannedStep[], fee: bigint): bigint {
  const before = (step: PlannedStep): Set<PlannedStep> => {
    const direct = steps.filter((other) => step.after.includes(other.name));
    return new Set(direct.flatMap((other) => [other, ...before(other)]));
  };
  let paid = 0n;
  let need = 0n;
  for (const step of steps) {
    if (step.sender !== name) continue;
    paid += step.pays + fee;
    const received = sum(
      [...before(step)].map(({ receives }) => receives?.[name] ?? 0n)
    );
    if (paid - received > need) need = paid - received;
  }
  return need;
}

function fundStep(funding: Record<string, bigint>): Step {
  const names = Object.keys(funding);
  return {
    name: "fund the new accounts",
    sender: PAYER,
    pays: sum(Object.values(funding)) + BigInt(names.length) * ACCOUNT_FEE,
    receives: funding,
    build: (flow, tx) =>
      transaction(tx, "smoke test: fund", async () => {
        const payer = AccountUpdate.fundNewAccount(tx.sender, names.length);
        for (const name of names)
          payer.send({
            to: flow.address(name),
            amount: UInt64.from(funding[name]),
          });
      }),
    check(flow) {
      for (const name of names)
        assert.strictEqual(
          flow.balance(name),
          funding[name],
          `balance of ${name}`
        );
    },
  };
}

/** Sends all that the participant has to the payer. */
export function returnStep(name: string): Step {
  return {
    name: `return from ${name}`,
    sender: name,
    pays: 0n,
    build(flow, tx) {
      const amount = UInt64.from(flow.balance(name) - BigInt(tx.fee));
      return transaction(tx, "smoke test: return", async () => {
        AccountUpdate.createSigned(tx.sender).send({
          to: flow.address(PAYER),
          amount,
        });
      });
    },
    check: (flow) =>
      assert.strictEqual(flow.balance(name), 0n, `balance of ${name}`),
  };
}

/** One line for each step. */
export function describe({ flow, steps, fee, need, cost, levels }: FlowPlan) {
  return [
    `${flow.name}: ${flow.title}`,
    `  needs ${formatMina(need)} MINA, costs ${formatMina(cost)} MINA, ${steps.length} transactions, at most ${levels} one after another`,
    ...steps.map(
      ({ level, name, sender, pays }) =>
        `  ${String(level).padStart(2)}. ${name} (${sender}: ${formatMina(pays + fee)})`
    ),
  ].join("\n");
}
