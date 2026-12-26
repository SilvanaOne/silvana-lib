import { decodeName, decodeObject, StateElementBcs } from "./bcs.js";
import { readEnv } from "./env.js";
import { listDynamicFields, readAppInstance } from "./objects.js";

/**
 * Reads the state elements of an app instance, ordered by their index. A state element can hold several
 * values. This returns the first one of each, and rejects when an element has none.
 */
export async function getState(
  params: { appInstanceID?: string } = {}
): Promise<bigint[]> {
  const appInstanceID =
    params.appInstanceID ?? readEnv(() => process.env.APP_INSTANCE_ID);
  if (!appInstanceID) {
    throw new Error("APP_INSTANCE_ID is not set");
  }
  const appInstance = await readAppInstance(appInstanceID);
  if (!appInstance) throw new Error("AppInstance not found");

  // The state is inside the AppInstance
  const elements = await listDynamicFields(appInstance.state.state.id, {
    value: true,
  });
  return elements
    .map(({ name, value }) => ({
      index: Number(decodeName(name)),
      element: decodeObject(StateElementBcs, {
        type: value.type,
        content: value.bcs,
      }),
    }))
    .sort((a, b) => a.index - b.index)
    .map(({ index, element: { state } }) => {
      if (state.length === 0) {
        throw new Error(`State element ${index} has no value`);
      }
      return BigInt(state[0]);
    });
}
