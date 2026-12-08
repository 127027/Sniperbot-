import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {selectWorkers} from "../src/runtime/supervisor.mjs";

test("Windows package default selects 5×2 advisory coordinator, never the active paper strategy", async () => {
  const config=JSON.parse(await readFile(new URL("../config/defaults.json",import.meta.url),"utf8"));
  assert.equal(config.mode,"PAPER_ONLY");
  assert.equal(config.runtime.research_protocol,"COIN_REVIEW_V1");
  assert.equal(config.runtime.integration_stage,"SHADOW_ONLY");
  assert.equal(config.runtime.coin_review_dispatch_approved,true);
  const workers=selectWorkers(config);
  assert.equal(workers.filter(w=>w.id==="coordinator").length,1);
  assert.equal(workers.find(w=>w.id==="coordinator").script,"src/runtime/coin-review-process.mjs");
  assert.ok(workers.some(w=>w.id==="strategy-preview"));
  assert.ok(!workers.some(w=>w.id==="strategy-paper"));
});
