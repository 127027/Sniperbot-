import test from 'node:test';
import assert from 'node:assert/strict';
import {replay,Recorder,readRecords} from './recorder.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fresh} from './paper.mjs';
const t=1795876980000;
const row=(seq,at,kind='scan',data={})=>({version:1,mode:'PAPER_ONLY',session:'test',seq,at,kind,data});
test('window excludes future records, rejects gaps and reverse ordering',()=>{
 const args={start:t,end:t+1000,initial:fresh()};
 assert.equal(replay([row(1,t),row(2,t+1000,'toggle',{enabled:true})],args).state.enabled,false);
 assert.throws(()=>replay([row(1,t),row(3,t+1)],args),/SEQUENCE_GAP/);
 assert.throws(()=>replay([row(1,t+2),row(2,t+1)],args),/OUT_OF_ORDER/);
});

test('recorder respects explicit event time and deduplicates delayed hourly reports across midnight',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'r32-recorder-'));
 try{
 const hour=Date.parse('2026-11-28T23:00:00Z'),at=hour+3600000+1000;
 const recorder=new Recorder(dir,{clock:()=>at+1000});
 const receipt=recorder.append('feed_receipts',{at,receipts:[]});
 assert.equal(receipt.at,at);
 assert.throws(()=>recorder.append('feed_receipts',{at:'invalid'}),/INVALID_RECORD_TIME/);
 assert.throws(()=>recorder.appendHourly({at:hour+1000,hour_start:hour}),/INVALID_HOURLY_WINDOW/);
 assert.ok(recorder.appendHourly({at,hour_start:hour}));
 const restarted=new Recorder(dir,{clock:()=>at+86400000});
 assert.equal(restarted.appendHourly({at:at+86400000,hour_start:hour}),null);
 assert.equal(readRecords(path.join(dir,'records')).filter(r=>r.kind==='hourly_report').length,1);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
