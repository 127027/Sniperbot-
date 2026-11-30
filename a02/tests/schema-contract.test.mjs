import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import path from "node:path";
import {validateDotFeed,validateCandidate} from "../src/contracts/index.mjs";

const base=path.dirname(fileURLToPath(import.meta.url));
test("A02 schema bundle is valid Draft 2020-12 JSON",async()=>{
 const s=JSON.parse(await readFile(path.resolve(base,"../schemas/a02.schema.json"),"utf8"));
 assert.equal(s.$schema,"https://json-schema.org/draft/2020-12/schema");
 for(const name of ["marketPoint","candidate","candidateCatalog","dotFeed","scorecard","holdings","discoveryEvent","chainCapabilities","indexManifest","paperDecision"])assert.ok(s.$defs[name]);
});

test("feed envelope requires run_id/cycle_id and separates run/content status",()=>{
 const f={schema_version:"1.0.0",run_id:"dot-1-12345678",cycle_id:"2026-11-30T09:15:00.000Z",dot_id:"dot-1",run_status:"SUCCESS",feed_content_status:"EMPTY",generated_at:"2026-11-30T09:16:00.000Z",observed_at:"2026-11-30T09:15:30.000Z",expires_at:"2026-11-30T10:46:00.000Z",input_hashes:[{path:"catalog/candidates.json",sha256:"a".repeat(64)}],sources:[],risks:[],results:{empty:true},self_report:{}};
 assert.equal(validateDotFeed(f).valid,true);
 assert.ok(validateDotFeed({...f,run_id:undefined}).errors.includes("MISSING:run_id"));
 assert.ok(validateDotFeed({...f,cycle_id:undefined}).errors.includes("MISSING:cycle_id"));
 assert.ok(validateDotFeed({...f,expires_at:"2026-11-30T12:00:00.000Z"}).errors.includes("EXPIRY_OUTSIDE_90_MINUTE_WINDOW"));
});

test("unknown role fields are preserved and reported, not discarded",()=>{
 const f={schema_version:"1.0.0",run_id:"dot-2-12345678",cycle_id:"2026-11-30T09:15:00.000Z",dot_id:"dot-2",run_status:"PARTIAL",feed_content_status:"POPULATED",generated_at:"2026-11-30T09:31:00.000Z",observed_at:"2026-11-30T09:30:00.000Z",expires_at:"2026-11-30T11:01:00.000Z",input_hashes:[],sources:[],risks:[],results:{discoveries:[]},self_report:{},research_lane:"DISCOVERY"};
 const v=validateDotFeed(f);assert.equal(v.valid,true);assert.deepEqual(v.unknown_fields,["research_lane"]);assert.equal(f.research_lane,"DISCOVERY");
});

test("candidate identity must equal chain_id plus full address",()=>{
 const c={chain_id:"solana:mainnet-beta",contract_address:"MintA",asset_id:"solana:mainnet-beta:MintA",first_discovered_at:"2026-11-30T10:00:00.000Z",last_seen_at:"2026-11-30T10:01:00.000Z",market_history:[],sources:[]};
 assert.deepEqual(validateCandidate(c),[]);assert.ok(validateCandidate({...c,asset_id:"wrong"}).includes("ASSET_ID_MISMATCH"));
});

test("configured A02 data paths exactly match the canonical Dot interface paths",async()=>{
 const c=JSON.parse(await readFile(path.resolve(base,"../config/defaults.json"),"utf8"));
 assert.deepEqual(c.data_paths,{
  candidate_catalog:"catalog/candidates.json",
  paper_holdings:"portfolio/holdings.json",
  dot_1_feed:"signals/dot-1.json",
  dot_2_feed:"signals/dot-2.json",
  dot_3_feed:"signals/dot-3.json",
  dot_4_feed:"signals/dot-4.json",
  dot_5_scorecard:"reports/dot-5-scorecard.json"
 });
});
