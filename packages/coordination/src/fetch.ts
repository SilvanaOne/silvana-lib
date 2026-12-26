import type { SuiClientTypes } from "@mysten/sui/client";
import { decodeName } from "./bcs.js";
import { errorText } from "./error-text.js";
import {
  getJson,
  listDynamicFields,
  readObject,
  readTableObject,
} from "./objects.js";
import { toTypeName } from "./type-name.js";

/** A dynamic field in the form of the former JSON-RPC API. */
export interface SuiDynamicFieldInfo {
  /** Can be passed as it is to the SDK's `getDynamicField()` and `getDynamicObjectField()`. */
  name: SuiClientTypes.DynamicFieldName & {
    /**
     * The key: a number up to `u32`, a string for larger integers, `String` and `address`, and
     * `undefined` for every other type.
     */
    value: string | number | undefined;
  };
  type: "DynamicField" | "DynamicObject";
  /** The object that a `DynamicObject` holds, or the field itself. */
  objectId: string;
  /** The type of that object, or of the field's value. */
  objectType: string;
}

/**
 * Reads an object. Its fields are in `json`, and in `content` as BCS bytes. When an object has very many values,
 * for example 30,000 numbers, the node leaves out the JSON, and `json` is `null`.
 * @returns `undefined` when the object doesn't exist. Rejects when the request fails.
 */
export async function fetchSuiObject(
  objectID: string
): Promise<SuiClientTypes.Object<{ json: true; content: true }> | undefined> {
  return readObject(objectID);
}

/**
 * Lists all dynamic fields of an object, such as the entries of a table. It reads every page, so
 * `hasNextPage` is always false. Rejects when a request fails.
 */
export async function fetchSuiDynamicFieldsList(objectID: string): Promise<{
  data: SuiDynamicFieldInfo[];
  hasNextPage: boolean;
  nextCursor: string | null;
}> {
  const fields = await listDynamicFields(objectID);
  return {
    data: fields.map((field) => ({
      name: {
        type: toTypeName(field.name.type),
        value: decodeName(field.name),
        bcs: field.name.bcs,
      },
      type: field.$kind,
      objectId: field.childId ?? field.fieldId,
      objectType: toTypeName(field.valueType),
    })),
    hasNextPage: false,
    nextCursor: null,
  };
}

/**
 * Reads the object that an `ObjectTable` holds under a key.
 * @param params.objectID the object that has the table
 * @param params.fieldName the name of the table in that object
 * @param params.parentID the id of the table itself, instead of `objectID` and `fieldName`
 * @param params.type the type of the key: `0x1::string::String`, `address` or an integer type
 * @returns the fields of the object as JSON, or `undefined` when there is none or the request fails
 */
export async function fetchSuiDynamicField(params: {
  objectID?: string;
  parentID?: string;
  fieldName: string;
  type: string;
  key: string;
}): Promise<object | undefined> {
  try {
    const { objectID, parentID, fieldName, type, key } = params;

    if (!objectID && !parentID) {
      console.error("objectID or parentID is required");
      return undefined;
    }
    let tableId = parentID;
    if (objectID && !parentID) {
      const suiObject = await readObject(objectID);
      tableId = suiObject && getJson(suiObject)[fieldName]?.id;
    }
    if (!tableId) {
      return undefined;
    }

    const object = await readTableObject({
      tableId,
      type,
      key,
      include: { json: true },
    });
    return object && getJson(object);
  } catch (error: any) {
    console.error(
      "fetchSuiDynamicField: Error fetching dynamic field",
      errorText(error)
    );
    return undefined;
  }
}
