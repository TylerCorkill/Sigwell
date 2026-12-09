/** JSON value allowed in properties and traits. */
export type JsonValue = string | number | boolean | null | JsonValue[] | { [k: string]: JsonValue }
