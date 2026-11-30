import {
  CANONICAL_DATA_PATHS,
  GitHubDataTransport
} from "../src/adapters/github-data-transport.mjs";

try{
  const transport=new GitHubDataTransport();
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
    mode:"READ_ONLY",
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
