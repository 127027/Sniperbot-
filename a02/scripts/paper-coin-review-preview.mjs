import path from "node:path";
import { parseArgs } from "node:util";
import { randomUUID } from "node:crypto";
import { readLaptopPaperCoinReview } from "../src/runtime/paper-coin-review-source.mjs";

try {
  const {values}=parseArgs({options:{"source-data":{type:"string"}},strict:true});
  if (!values["source-data"]) throw Error("SOURCE_DATA_REQUIRED");
  const report=await readLaptopPaperCoinReview(path.resolve(values["source-data"]),{cycle_id:randomUUID()});
  console.log(JSON.stringify(report,null,2));
} catch (error) {
  const reason=typeof error?.message==="string" && /^[A-Z0-9_]+$/.test(error.message)?
    error.message:"PAPER_REVIEW_PREVIEW_FAILED";
  console.error(JSON.stringify({mode:"PAPER_ONLY",no_trade:true,status:"BLOCKED",reason}));
  process.exitCode=2;
}
