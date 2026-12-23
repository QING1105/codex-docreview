'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),net=require('node:net'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function until(f){for(let i=0;i<160;i++){if(await f())return;await sleep(40)}throw Error('Timed out waiting for automatic recovery')}

test('desktop rotation recovers two offline chats, validates ownership and bounds unclaimed reminders',{timeout:35000},async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'docreview-reconnect-')),file=path.join(dir,'servers.json');
 const hosts=[],daemons=[],events=[],reads=[],status=new Map();
 const ids=[randomUUID(),randomUUID()];
 const bridgePath=require.resolve('../server/host-bridge'),preload=path.join(dir,'stub.js');
 // Replace only OS discovery and accelerate the idle clock. All RPCs use real sockets.
 fs.writeFileSync(preload,[
  'require('+JSON.stringify(bridgePath)+').desktopPipes=async()=>JSON.parse(require("fs").readFileSync('+JSON.stringify(file)+',"utf8"));',
  'const delay=global.setTimeout, now=Date.now; Date.now=()=>now()*150;',
  'global.setTimeout=(fn,ms,...a)=>delay(fn,ms===30000?300:ms===5000?200:ms,...a);'
 ].join('\n'));
 function publish(list){fs.writeFileSync(file,JSON.stringify(list))}
 async function host(wrong=false){
  const pipe=process.platform==='win32'?'\\\\.\\pipe\\codex-app-tools-'+randomUUID():path.join(dir,randomUUID()+'.sock');
  const server=net.createServer(s=>{let bytes=Buffer.alloc(0);s.on('data',d=>{
   bytes=Buffer.concat([bytes,d]);if(bytes.length<4||bytes.length<4+bytes.readUInt32LE())return;
   const m=JSON.parse(bytes.subarray(4)),p=m.params;let result;
   if(m.method==='tools/list')result={tools:['send_message_to_thread','read_thread'].map(name=>({name,namespace:'codex_app'}))};
   else if(p.tool==='read_thread'){
    assert.equal(p.arguments.includeTurns,false);const id=wrong?'different-chat':p.arguments.threadId;
    reads.push({id,pipe});
    result={success:true,contentItems:[{type:'inputText',text:JSON.stringify({thread:{id,status:{type:status.get(id)||'active'}}})}]};
   }else{
    assert.equal(wrong,false);assert.ok(!('hostId' in p));assert.equal(p.threadId,p.arguments.threadId);
    events.push({pipe,...p.arguments});result={success:true,contentItems:[]};
   }
   const buf=Buffer.from(JSON.stringify({jsonrpc:'2.0',id:m.id,result})),head=Buffer.alloc(4);head.writeUInt32LE(buf.length);s.end(Buffer.concat([head,buf]));
  })});
  await new Promise(r=>server.listen(pipe,r));hosts.push(server);return {pipe,stop:()=>new Promise(r=>server.close(r))};
 }
 async function start(id,i){
  const env={...process.env,DOCREVIEW_PORT:String(24670+i),DOCREVIEW_DATA:path.join(dir,'chat'+i)};
  for(const key of ['CODEX_APP_TOOLS_PIPE_PATH','CODEX_APP_TOOLS_CALLER_HOST_ID','DOCREVIEW_AUTODISPATCH','DOCREVIEW_INSTANCE_SESSION','DOCREVIEW_INSTANCE_KEY'])delete env[key];
  const p=spawn(process.execPath,['--require',preload,require.resolve('../server/daemon')],{env,stdio:'ignore',windowsHide:true});daemons.push(p);
  const api=async(route,b)=>{const r=await fetch('http://127.0.0.1:'+env.DOCREVIEW_PORT+'/api/'+route,b?{method:'POST',body:JSON.stringify(b)}:{});assert.equal(r.status,200);return r.json()};
  await until(async()=>{try{return await api('ping')}catch{return false}});
  await api('session/bind',{session_id:id});await api('open',{name:'same.html',b64:Buffer.from('<p>Test</p>').toString('base64')});
  return api;
 }
 try{
  publish([]);const [a,b]=await Promise.all(ids.map(start));
  const [ca,cb]=await Promise.all([a('chat',{text:'A only'}),b('chat',{text:'B only'})]);
  await until(async()=>!!(await a('state')).queue[0].deliveryError);
  const wrong=await host(true),first=await host();publish([wrong.pipe,first.pipe]);
  await until(()=>events.length>=2);assert.equal(events.length,2);
  for(const [i,id] of ids.entries())assert.match(events.find(x=>x.threadId===id).prompt,i?/B only/:/A only/);
  const task=await a('session/next',{session_id:ids[0]});assert.equal((await a('state')).agent.err,null);
  const last=await host();publish([wrong.pipe,last.pipe]);await first.stop();
  await until(()=>reads.some(x=>x.pipe===last.pipe&&x.id===ids[1]));
  await sleep(750);assert.equal(events.length,2,'Active host must not receive duplicate notifications');
  status.set(ids[1],'idle');await until(()=>events.length>=3);
  assert.equal(events[2].threadId,ids[1]);assert.equal(events[2].pipe,last.pipe);
  await until(async()=>!!(await b('state')).queue[0].needsAttention);
  assert.equal(events.length,3);assert.equal((await b('state')).queue.length,1);
  // A desktop restart may leave the previously claimed conversation unloaded.
  status.set(ids[0],'notLoaded');await until(()=>events.length>=4);
  assert.equal(events[3].threadId,ids[0]);assert.equal(events[3].pipe,last.pipe);
  const resumed=await a('session/next',{session_id:ids[0]});
  assert.equal(resumed.task_id,task.task_id);assert.equal(resumed.resumed,true);
  status.set(ids[0],'active');
  const next=await b('session/next',{session_id:ids[1]});assert.match(next.prompt,/B only/);
  for(const [api,c,q,id] of [[a,ca,task,ids[0]],[b,cb,next,ids[1]]]){
   await api('comment/reply',{id:c.id,text:'done',author:'Codex'});
   await api('session/finish',{session_id:id,task_id:q.task_id});
  }
  const replacement=await host();publish([replacement.pipe]);await last.stop();
  await a('comment/followup',{id:ca.id,text:'a follow-up'});
  await until(()=>events.length>=5);assert.equal(events[4].pipe,replacement.pipe);
  const qa=await a('session/next',{session_id:ids[0]});assert.match(qa.prompt,/a follow-up/);
  assert.equal((await b('state')).queue[0].status,'done');
 }finally{
  for(const p of daemons)if(p.exitCode===null){const wait=new Promise(r=>p.once('exit',r));p.kill();await wait}
  for(const s of hosts)if(s.listening)await new Promise(r=>s.close(r));
  fs.rmSync(dir,{recursive:true,force:true});
 }
});
