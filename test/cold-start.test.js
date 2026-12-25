'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),fs=require('node:fs'),os=require('node:os');
const path=require('node:path'),net=require('node:net'),{createHash}=require('node:crypto');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function waitFor(fn){
 for(let i=0;i<150;i++){try{const value=await fn();if(value)return value}catch{}await sleep(80)}
 throw Error('Expected instance did not become available');
}
test('MCP initialization alone restores saved URLs, bindings and pending work after process loss',{timeout:50000},async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'docreview-boot-'));
 const env={...process.env,DOCREVIEW_DATA:root,DOCREVIEW_AUTODISPATCH:'0'};
 for(const name of ['DOCREVIEW_INSTANCE_KEY','DOCREVIEW_INSTANCE_SESSION','DOCREVIEW_RESTORE','DOCREVIEW_LEGACY'])delete env[name];
 const ids=['alpha','beta','released'],hosts=[],blocker=net.createServer(s=>s.destroy());
 const dir=id=>path.join(root,'sessions',createHash('sha256').update(root+'\0'+id).digest('hex'));
 const file=(id,name)=>path.join(dir(id),name+'.json');
 const read=(id,name='endpoint')=>JSON.parse(fs.readFileSync(file(id,name)));
 const api=async(port,route,body)=>{
  const r=await fetch('http://127.0.0.1:'+port+'/api/'+route,{signal:AbortSignal.timeout(1500),...body?{method:'POST',body:JSON.stringify(body)}:{}});
  assert.ok(r.ok);return r.json();
 };
 function startMcp(){
  const p=spawn(process.execPath,[require.resolve('../server/mcp')],{env,windowsHide:true,stdio:['pipe','ignore','inherit']});
  hosts.push(p);
  p.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{clientInfo:{name:'boot-test'}}})+'\n');
 }
 async function stop(id){
  const {pid,port}=read(id);
  if((await api(port,'ping')).instance_key!==path.basename(dir(id)))throw Error('Wrong instance');
  process.kill(pid);
  await waitFor(async()=>{try{await api(port,'ping');return false}catch{return true}});
 }
 try{
  const original=[];
  for(const id of ids){
   const child=spawn(process.execPath,[require.resolve('../server/instances'),id],{env,windowsHide:true,stdio:'ignore'});
   const info=await waitFor(()=>read(id));assert.equal(info.pid,child.pid);original.push(info);
   await api(info.port,'session/bind',{session_id:id});
   await api(info.port,'open',{name:'review.txt',b64:Buffer.from(id).toString('base64')});
   if(id==='released')await api(info.port,'session/release',{session_id:id});
   else await api(info.port,'chat',{text:'Question '+id});
   await waitFor(()=>id==='released'?read(id,'state').sessionId===null:read(id,'state').queue.length===1);
  }
  await Promise.all(ids.map(stop));
  // Genuine pre-0.9.3 metadata had neither restore nor aliases.
  const legacy=({port,pid})=>JSON.stringify({port,pid});
  fs.writeFileSync(file('beta','endpoint'),legacy(original[1]));
  fs.writeFileSync(file('released','endpoint'),legacy(original[2]));
  startMcp();startMcp();
  for(const [i,id] of ids.slice(0,2).entries()){
   const old=original[i],s=await waitFor(()=>api(old.port,'state'));
   assert.notEqual(read(id).pid,old.pid);assert.equal(s.agent.threadId,id);
   assert.equal(s.blocks[0].text,id);assert.equal(s.comments[0].text,'Question '+id);
   assert.deepEqual(s.queue.map(q=>q.status),['queued']);
  }
  assert.equal(read('beta').restore,true);
  assert.equal(read('released').pid,original[2].pid);
  await stop('alpha');
  await new Promise((resolve,reject)=>blocker.once('error',reject).listen(original[0].port,'127.0.0.1',resolve));
  startMcp();
  const fresh=await waitFor(()=>{const p=read('alpha').port;return p!==original[0].port&&p});
  assert.equal((await api(fresh,'state')).agent.threadId,'alpha');
  assert.equal(read('beta').port,original[1].port);
  const oldPort=original[0].port;
  assert.ok(read('alpha').aliases.includes(oldPort));
  await new Promise(r=>blocker.close(r));
  await waitFor(async()=> (await api(oldPort,'ping')).instance_key===path.basename(dir('alpha')));
  const c=await api(oldPort,'chat',{text:'Alias </script> check'});
  const live=await api(fresh,'state');
  assert.equal(live.comments.filter(x=>x.id===c.id).length,1);
  assert.equal(live.queue.length,2);
  await waitFor(()=>read('alpha','state').comments.length===2);
  await stop('alpha');
  startMcp();
  const restored=await waitFor(()=>api(oldPort,'state'));
  assert.deepEqual(restored.comments,live.comments);
  assert.equal((await api(fresh,'state')).queue.length,2);
  assert.equal(read('released').pid,original[2].pid);
  const html=await (await fetch('http://127.0.0.1:'+oldPort+'/?view=review')).text();
  const seed=html.match(/id="review-initial">(.+?)<\/script>/)[1];
  assert.equal(JSON.parse(seed).comments.at(-1).text,'Alias </script> check');
  assert.ok(!seed.includes('<'));
  await api(fresh,'session/release',{session_id:'alpha'});
  await waitFor(async()=>{try{await api(oldPort,'ping');return false}catch{return true}});
 }finally{
  for(const p of hosts)p.kill();
  if(blocker.listening)blocker.close();
  for(const id of ids)try{await stop(id)}catch{}
  fs.rmSync(root,{recursive:true,force:true,maxRetries:5});
 }
});
