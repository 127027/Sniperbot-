import http from "node:http";
import path from "node:path";
import {readFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import {GitHubDataTransport} from "../adapters/github-data-transport.mjs";
import {DashboardService} from "./dashboard.mjs";

const here=path.dirname(fileURLToPath(import.meta.url));
const root=path.resolve(here,"../..");
const config=JSON.parse(await readFile(path.join(root,"config/defaults.json"),"utf8"));
const html=await readFile(path.join(root,"dashboard/index.html"),"utf8");
const service=new DashboardService({
 transport:new GitHubDataTransport({catalogCacheDir:path.resolve(process.cwd(),config.runtime?.data_directory??".a02-data","cache","catalog-blobs")}),
 dataDir:path.resolve(process.cwd(),config.runtime?.data_directory??".a02-data"),
 codeRoot:root,config
});
const server=http.createServer(async(req,res)=>{
 res.setHeader("X-Content-Type-Options","nosniff");
 res.setHeader("Cache-Control","no-store");
 if(req.method!=="GET"){res.writeHead(405,{"Content-Type":"application/json"});res.end(JSON.stringify({error:"METHOD_NOT_ALLOWED"}));return;}
 if(req.url==="/"||req.url==="/index.html"){res.writeHead(200,{"Content-Type":"text/html; charset=utf-8"});res.end(html);return;}
 if(req.url==="/api/diag"||req.url==="/api/state"){
  try{
   const state=await service.getState({force:req.url==="/api/diag"});
   const body=req.url==="/api/diag"?state.system:state;
   res.writeHead(200,{"Content-Type":"application/json; charset=utf-8"});res.end(JSON.stringify(body));
  }catch(error){res.writeHead(503,{"Content-Type":"application/json; charset=utf-8"});res.end(JSON.stringify({status:"UNAVAILABLE",error:error.message??"DASHBOARD_READ_FAILED"}));}
  return;
 }
 res.writeHead(404,{"Content-Type":"application/json; charset=utf-8"});res.end(JSON.stringify({error:"NOT_FOUND"}));
});
const host="127.0.0.1",port=config.runtime?.dashboard_port??3030;
server.listen(port,host,()=>console.log(JSON.stringify({process:"dashboard",status:"RUNNING",url:"http://"+host+":"+port,mode:"PAPER_ONLY"})));
server.on("error",error=>{console.error(JSON.stringify({process:"dashboard",status:"ERROR",code:error.code??"DASHBOARD_ERROR",message:error.message}));process.exitCode=1;});
process.once("SIGINT",()=>server.close(()=>process.exit(0)));
process.once("SIGTERM",()=>server.close(()=>process.exit(0)));
