'use strict';
const {test}=require('node:test'),a=require('node:assert/strict'),fs=require('fs'),os=require('os'),path=require('path'),{spawn}=require('child_process');
const {importDocx}=require('../server/docx');
test('image-heavy review streams compact updates and unlocks the next reply',{skip:process.env.DOCREVIEW_BROWSER_TEST!=='1',timeout:60000},async()=>{
 const {chromium}=require('playwright'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'docreview-large-')),url='http://127.0.0.1:24628';
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=','base64');
 const data='data:image/png;base64,'+Buffer.concat([png,Buffer.alloc(128000)]).toString('base64');
 const blocks=[{id:'b1',type:'p',text:'Select this sentence for a comment.'},...Array.from({length:604},(_,i)=>({id:'b'+(i+2),type:'image',text:'',images:[{data,width:1,height:1}]}))];
 fs.writeFileSync(path.join(dir,'state.json'),JSON.stringify({doc:{name:'large.txt',title:'Large review',kind:'text'},blocks,baseline:blocks,comments:[],queue:[],seq:605,sessionId:'large-chat',mode:'suggest'}));
 const proc=spawn(process.execPath,[path.resolve(__dirname,'../server/daemon.js')],{env:{...process.env,DOCREVIEW_DATA:dir,DOCREVIEW_PORT:'24628',DOCREVIEW_AUTODISPATCH:'0'},stdio:'ignore',windowsHide:true});let browser;
 const api=async(p,b)=>{const r=await fetch(url+p,b?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)}:{});a.equal(r.status,200);return r.json()};
 try{
  for(let i=0;i<150;i++){try{await api('/api/ping');break}catch{await new Promise(r=>setTimeout(r,50))}}
  const raw=await (await fetch(url+'/api/state')).text();a.ok(raw.length<250000,'State must not embed image bytes');const state=JSON.parse(raw);
  const image=await fetch(url+state.blocks[1].images[0].data);a.equal(image.headers.get('content-type'),'image/png');a.deepEqual(Buffer.from(await image.arrayBuffer()),Buffer.from(data.split(',')[1],'base64'));
  browser=await chromium.launch({channel:'msedge',headless:true});const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(url);await page.locator('.blk[data-id="b1"]').waitFor();
  await page.evaluate(()=>{window.originalParagraph=document.querySelector('.blk[data-id="b1"]');window.originalImage=document.querySelector('figure img')});
  await page.evaluate(()=>{const el=document.querySelector('.blk[data-id="b1"]'),r=document.createRange();r.selectNodeContents(el);getSelection().removeAllRanges();getSelection().addRange(r)});
  await page.locator('#fab').waitFor({state:'visible'});await page.locator('#fab').click();await page.locator('#ct').fill('First question');
  await page.route('**/api/state',r=>r.abort());await page.locator('#csend').click();await page.locator('#composer').waitFor({state:'hidden',timeout:5000});
  let s=await api('/api/state');const c=s.comments[0];a.equal(c.text,'First question');
  const first=await api('/api/session/next',{session_id:'large-chat'});
  await page.waitForFunction(()=>V.comments[0].status==='running',null,{timeout:5000});
  await page.evaluate(()=>{window.originalParagraph=document.querySelector('.blk[data-id="b1"]');window.originalImage=document.querySelector('figure img')});
  await api('/api/comment/reply',{id:c.id,text:'First answer',author:'Codex'});await api('/api/session/finish',{session_id:'large-chat',task_id:first.task_id});
  await page.waitForFunction(()=>V.queue[0].status==='done'&&!document.querySelector('#replySend').disabled,null,{timeout:5000});
  a.equal(await page.evaluate(()=>originalImage===document.querySelector('figure img')&&originalParagraph===document.querySelector('.blk[data-id="b1"]')),true,'Status updates must preserve document nodes');
  await page.locator('#replyText').fill('Follow-up question');
  const savedReply=page.waitForResponse(r=>r.url().endsWith('/api/comment/followup')&&r.request().method()==='POST',{timeout:5000});
  await page.locator('#replySend').click();
  a.equal((await savedReply).status(),200,'Follow-up must be saved before the chat claims it');
  const second=await api('/api/session/next',{session_id:'large-chat'});a.match(second.prompt,/Follow-up question/);
  await api('/api/comment/reply',{id:c.id,text:'Follow-up answer',author:'Codex'});await api('/api/session/finish',{session_id:'large-chat',task_id:second.task_id});
  await page.waitForFunction(()=>V.comments[0].replies.at(-1)?.text==='Follow-up answer'&&!document.querySelector('#replySend').disabled,null,{timeout:5000});
  a.deepEqual(errors,[]);
  // Export and persistence continue to carry the original image data, not HTTP URLs.
  const exported=Buffer.from(await (await fetch(url+'/api/export.docx')).arrayBuffer());const imported=importDocx(exported);
  a.equal(imported.flatMap(b=>b.images||[]).length,604);a.equal(imported.find(b=>b.images?.length).images[0].data,data);
  await api('/api/restart',{});await new Promise(r=>proc.exitCode===null?proc.once('exit',r):r());
  const saved=JSON.parse(fs.readFileSync(path.join(dir,'state.json')));a.equal(saved.blocks[1].images[0].data,data);a.equal(saved.queue.length,2);a.ok(saved.queue.every(q=>q.status==='done'));
 }finally{if(browser)await browser.close();if(proc.exitCode===null){const done=new Promise(r=>proc.once('exit',r));proc.kill();await done}a.ok(path.resolve(dir).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(dir,{recursive:true,force:true})}
});
