'use strict';
const fs=require('fs'),path=require('path'),os=require('os'),http=require('http'),net=require('net');
const {createHash}=require('crypto'),{spawn}=require('child_process');
const root=()=>path.resolve(process.env.DOCREVIEW_DATA||path.join(os.homedir(),'.codex-docreview'));
const key=id=>createHash('sha256').update(root()+'\0'+id).digest('hex');
const directory=id=>path.join(root(),'sessions',key(id));
function read(port,route){return new Promise(resolve=>{const req=http.get({host:'127.0.0.1',port,path:route},res=>{let data='';res.on('data',d=>data+=d);res.on('end',()=>{try{resolve(JSON.parse(data))}catch{resolve(null)}})});req.on('error',()=>resolve(null));req.setTimeout(800,()=>{req.destroy();resolve(null)})})}
function savedEndpoint(dir){
 try{
  const e=JSON.parse(fs.readFileSync(path.join(dir,'endpoint.json'),'utf8'));
  if(Number.isInteger(e.port)&&e.port>=1024&&e.port<=65535)return e;
 }catch{}
}
// Releases before 0.9.3 only persisted port and pid. A released session has no owner.
function canRestore(e){
 return !!e && (e.restore===true || (e.restore===undefined && Number.isInteger(e.pid) && e.pid>0));
}
async function endpoint(id){
 const e=savedEndpoint(directory(id));if(!e)return null;
 const ping=await read(e.port,'/api/ping');
 return ping?.app==='docreview'&&ping.instance_key===key(id)?e.port:null;
}
// One MCP host can serve several chats. Never infer ownership from its current thread.
async function restore(){
 if(process.env.DOCREVIEW_LEGACY==='1'||process.env.DOCREVIEW_RESTORE==='0')return;
 const sessions=path.join(root(),'sessions');
 let folders;
 try{folders=await fs.promises.readdir(sessions,{withFileTypes:true})}
 catch(e){if(e.code==='ENOENT')return;throw e}
 // Prioritize explicitly active sessions over legacy data.
 folders=folders.filter(f=>f.isDirectory()&&/^[0-9a-f]{64}$/.test(f.name)).map(f=>{
  const dir=path.join(sessions,f.name);
  return {name:f.name,dir,e:savedEndpoint(dir)};
 }).filter(f=>canRestore(f.e)).sort((a,b)=>Number(a.e.restore===true)-Number(b.e.restore===true));
 async function worker(){
  while(folders.length){
   const folder=folders.pop();
   const {dir,e}=folder;
   try{
    const ping=await read(e.port,'/api/ping');
    if(ping?.app==='docreview'&&ping.instance_key===folder.name)continue;
    const {sessionId:id,doc}=JSON.parse(await fs.promises.readFile(path.join(dir,'state.json'),'utf8'));
    if(typeof id!=='string'||!id||key(id)!==folder.name||(!doc&&e.restore===undefined))continue;
    await ensure(id,true);
   }catch(err){console.error('Doc Review restore:',e.port,err.code||err.message)}
  }
 }
 await Promise.all([worker(),worker(),worker(),worker()]);
}
async function ensure(id,restoring=false){
 if(process.env.DOCREVIEW_LEGACY==='1')return Number(process.env.DOCREVIEW_PORT||4517);
 const existing=await endpoint(id);if(existing)return existing;
 // Keep an already-open legacy document in its original chat and browser.
 const legacyPort=Number(process.env.DOCREVIEW_PORT||4517),ping=restoring?null:await read(legacyPort,'/api/ping');
 if(ping?.app==='docreview'&&!ping.instance_key){const state=await read(legacyPort,'/api/state');if(state?.agent?.threadId===id)return legacyPort}
 // Verify the spawning identity before creating a detached process or touching document state.
 const env={...process.env},bridge=require('./host-bridge');
 if(env.DOCREVIEW_AUTODISPATCH!=='0'&&(env.CODEX_APP_TOOLS_PIPE_PATH||bridge.isDesktopChat(id))){
  try{
   const bound=await bridge.connect({pipe:env.CODEX_APP_TOOLS_PIPE_PATH,hostId:env.CODEX_APP_TOOLS_CALLER_HOST_ID},id);
   env.CODEX_APP_TOOLS_PIPE_PATH=bound.pipe;
  }catch(e){
   if(bridge.permissionDenied(e))throw e;
   // The document stays accessible while the desktop is offline. Retry on submission.
   delete env.CODEX_APP_TOOLS_PIPE_PATH;
  }
 }
 spawn(process.execPath,[__filename,id,...(restoring?['restore']:[])],{env,detached:true,stdio:'ignore',windowsHide:true}).unref();
 for(let i=0;i<60;i++){await new Promise(r=>setTimeout(r,100));const port=await endpoint(id);if(port)return port}
 throw Error('当前聊天的审阅实例启动失败，请检查文档目录的写入权限。');
}
if(require.main===module){
 const id=process.argv[2],base=root(),instanceKey=key(id),dir=directory(id);
 const pipe=process.platform==='win32'?'\\\\.\\pipe\\docreview-'+instanceKey:path.join(os.tmpdir(),'docreview-'+instanceKey.slice(0,32)+'.sock');
 const lock=net.createServer(socket=>socket.end());
 lock.on('error',()=>process.exit(0));
 lock.listen(pipe,()=>{
  fs.mkdirSync(dir,{recursive:true});
  const saved=savedEndpoint(dir);
  if(process.argv[3]==='restore'){
   const file=path.join(dir,'state.json');
   if(!canRestore(saved)||!fs.existsSync(file))return lock.close();
   const owner=JSON.parse(fs.readFileSync(file,'utf8'));
   if(owner.sessionId!==id||(!owner.doc&&saved.restore===undefined))return lock.close();
  }
  // Recover a stopped legacy instance only into the chat that owned it.
  if(!fs.existsSync(path.join(dir,'state.json'))){try{const state=fs.readFileSync(path.join(base,'state.json'));if(JSON.parse(state).sessionId===id){fs.writeFileSync(path.join(dir,'state.json'),state);if(fs.existsSync(path.join(base,'original.docx')))fs.copyFileSync(path.join(base,'original.docx'),path.join(dir,'original.docx'))}}catch{}}
  process.env.DOCREVIEW_INSTANCE_ALIASES=JSON.stringify(saved?.aliases||[]);
  process.env.DOCREVIEW_DATA=dir;process.env.DOCREVIEW_PORT=String(saved?.port||0);
  process.env.DOCREVIEW_INSTANCE_KEY=instanceKey;process.env.DOCREVIEW_INSTANCE_SESSION=id;
  require('./daemon');
 });
}
module.exports={ensure,directory,restore};
