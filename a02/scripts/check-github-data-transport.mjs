import {
  CANONICAL_DATA_PATHS,
  GitHubDataTransport
} from "../src/adapters/github-data-transport.mjs";

import {fixtureFetch} from "../src/adapters/probe-fixtures.mjs";
const flag=process.env.R32_PROBE_OFFLINE;
if(flag!==undefined&&flag!==""&&flag!=="0"&&flag!=="1")throw Error("INVALID_R32_PROBE_OFFLINE");
const offline=flag==="1";
try{
  const transport=new GitHubDataTransport(offline?{fetchImpl:fixtureFetch,token:"fixture-token"}:{});
  const branchHead=await transport.getBranchHead();
  const files=await Promise.all(CANONICAL_DATA_PATHS.map(async path=>{
    const file=await transport.readFile(path);
    return file
      ?{path,status:"PRESENT",blob_sha:file.blobSha,content_sha256:file.contentSha256}
      :{path,status:"MISSING"};
  }));
  console.log(JSON.stringify({
    repository:"127027/Sniperbot-",
    branch:"r32-data",
    branch_head:branchHead,
    mode:offline?"OFFLINE_FIXTURE_READ_ONLY":"READ_ONLY",
    network_access:offline?"DISABLED":"LIVE",
    files
  },null,2));
}catch(error){
  console.error(JSON.stringify({
    status:"FAILED",
    code:error.code??"TRANSPORT_CHECK_FAILED",
    message:error.message
  }));
  process.exitCode=1;
}
