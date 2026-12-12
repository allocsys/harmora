import assert from "node:assert/strict";
import { test } from "node:test";
import { packageName } from "./index.ts";

test("package is wired up", () => {
  assert.equal(packageName, "@harmora/providers");
});
