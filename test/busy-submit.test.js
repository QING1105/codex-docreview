const {test}=require('node:test'),a=require('node:assert/strict'),fs=require('fs'),os=require('os'),path=require('path'),net=require('net'),{spawn}=require('child_process');
test('Ask Codex stays usable while a previous task and host notification are pending',{skip:process.env.DOCREVIEW_BROWSER_TEST!=='1',timeout:30000},async()=>{
 const {chromium}=require('playwright'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'docreview-busy-')),port=24625,url='http://127.0.0.1:'+port;
 const pipe=process.platform==='win32'?'\\\\.\\pipe\\docreview-busy-'+process.pid:path.join(dir,'bridge.sock'),sockets=new Set();let pending=0;
 const bridge=net.createServer(s=>{sockets.add(s);s.on('close',()=>sockets.delete(s));let buf=Buffer.alloc(0);s.on('data',d=>{buf=Buffer.concat([buf,d]);if(buf.length<4||buf.length<4+buf.readUInt32LE())return;const m=JSON.parse(buf.subarray(4));if(m.method==='tools/call'){pending++;return}const data=Buffer.from(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{tools:[{name:'send_message_to_thread',namespace:'codex_app'}]}})),head=Buffer.alloc(4);head.writeUInt32LE(data.length);s.end(Buffer.concat([head,data]))})});await new Promise(r=>bridge.listen(pipe,r));
 const env={...process.env,DOCREVIEW_DATA:dir,DOCREVIEW_PORT:String(port),CODEX_APP_TOOLS_PIPE_PATH:pipe};delete env.DOCREVIEW_AUTODISPATCH;
 const proc=spawn(process.execPath,[path.resolve(__dirname,'../server/daemon.js')],{env,stdio:'ignore',windowsHide:true});let browser;
 const api=async(p,b)=>{const r=await fetch(url+p,b?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)}:{});a.equal(r.status,200);return r.json()};
 try{
  for(let i=0;i<80;i++){try{await api('/api/ping');break}catch{await new Promise(r=>setTimeout(r,30))}}
  await api('/api/session/bind',{session_id:'busy-chat'});await api('/api/open',{name:'test.txt',b64:Buffer.from('Selected sentence for review.').toString('base64')});
  const old=await api('/api/chat',{text:'First request'}),task=await api('/api/session/next',{session_id:'busy-chat'});
  browser=await chromium.launch({channel:'msedge',headless:true});const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(url);await page.locator('.blk').waitFor();
  const compose=async text=>{await page.evaluate(()=>{const el=document.querySelector('.blk');el.focus();const r=document.createRange();r.selectNodeContents(el);getSelection().removeAllRanges();getSelection().addRange(r)});await page.locator('#askBtn').click();await page.locator('#askT').fill(text)};
  await compose('Second request');
  // A reply arrives from the busy main chat while the user is typing the next request.
  await api('/api/comment/reply',{id:old.id,text:'Progress from Codex',author:'Codex'});
  await page.waitForFunction(()=>V.comments.some(c=>c.replies.length));
  a.equal(await page.locator('#askT').evaluate(e=>e===document.activeElement),true,'Background reply stole composer focus');
  a.equal(await page.locator('#commentPopup').isVisible(),false,'Background popup covered the send button');
  // State refreshes may be slow; an already saved submission should still close promptly.
  await page.route('**/api/state',route=>route.abort());
  const response=page.waitForResponse(r=>r.url().endsWith('/api/comments')&&r.request().method()==='POST');await page.locator('#askGo').dblclick({delay:10});await response;
  await page.locator('#askBox').waitFor({state:'hidden',timeout:3000});
  let state=await api('/api/state');a.equal(state.comments.filter(c=>c.text==='Second request').length,1);a.equal(state.queue[0].status,'running');a.equal(state.queue[1].status,'queued');
  await compose('Third request');await page.locator('#askT').press('Control+Enter');await page.locator('#askBox').waitFor({state:'hidden',timeout:3000});
  state=await api('/api/state');a.equal(state.queue.length,3);a.equal(state.comments[2].text,'Third request');
  await compose('Retain this draft');await page.route('**/api/comments',route=>route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({error:'Temporary save failure'})}));
  await page.locator('#askGo').click();await page.waitForFunction(()=>document.querySelector('#askHint').textContent.includes('Temporary save failure'));
  a.equal(await page.locator('#askT').inputValue(),'Retain this draft');a.equal(await page.locator('#askGo').isEnabled(),true);
  await page.unroute('**/api/comments');await page.locator('#askGo').click();await page.locator('#askBox').waitFor({state:'hidden'});
  a.equal((await api('/api/state')).comments.filter(c=>c.text==='Retain this draft').length,1);
  await page.evaluate(()=>getSelection().removeAllRanges());await page.locator('#askBtn').click();await page.locator('#askT').fill('Whole document request');await page.locator('#askGo').click();await page.locator('#askBox').waitFor({state:'hidden'});
  a.equal((await api('/api/state')).comments.at(-1).blockId,'__document__');
  await api('/api/session/finish',{session_id:'busy-chat',task_id:task.task_id});const next=await api('/api/session/next',{session_id:'busy-chat'});a.match(next.prompt,/Second request/);
  for(let i=0;i<30&&!pending;i++)await new Promise(r=>setTimeout(r,30));a.ok(pending>0);a.deepEqual(errors,[]);
 }finally{if(browser)await browser.close();const exited=new Promise(r=>proc.once('exit',r));proc.kill();await exited;for(const s of sockets)s.destroy();await new Promise(r=>bridge.close(r));a.ok(path.resolve(dir).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(dir,{recursive:true,force:true})}
});
