import { test } from "node:test";
import assert from "node:assert/strict";
import { promptInstruction } from "../../src/checks/wording.ts";

test("promptInstruction: a free spend (\"?\" / \"any\") asks for any amount", () => {
  assert.equal(promptInstruction({ check: "spend", title: " ? " }), "Send any amount of coins");
  assert.equal(promptInstruction({ check: "spend", title: "Any" }), "Send any amount of coins");
  assert.equal(promptInstruction({ check: "spend", title: "50" }), "Spend 50 coins");
});
