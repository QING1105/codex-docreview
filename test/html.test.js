'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {spawn,execFileSync}=require('node:child_process'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {importHtml,exportHtml}=require('../server/html');
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=';
const source='<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>Sample</title><style>.sheet{color:#123456}</style></head>'+
 '<body onload="window.unwanted=1"><main class="sheet"><h1>研究 &amp; 设计</h1><p id="intro">请修改 <strong>目标句子</strong> 和 <a href="#end">链接</a>。</p>'+
 '<ol start="3"><li>item</li><li><input type="checkbox" checked>done</li></ol>'+
 '<table><thead><tr><th colspan="2">表头</th></tr></thead><tbody><tr><td>同一词</td><td>同一词</td></tr></tbody></table>'+
 '<img src="sample.png" alt="图片"><p id="end">结尾</p><script>window.unwanted=2</script><iframe src="about:blank"></iframe></main></body></html>';
test('static HTML preserves structure, links, checks and clean output across edits',()=>{
 const {blocks,source:htmlSource}=importHtml(Buffer.from(source));
 a.deepEqual(blocks.map(b=>b.type),['h1','p','li','todo','table','image','p']);
 a.equal(blocks[0].text,'研究 & 设计');a.equal(blocks[2].prefix,'3. ');a.equal(blocks[3].checked,true);
 a.ok(blocks[1].formats.some(f=>f.style.bold));a.ok(blocks[5].images[0].unavailable);
 blocks[3].checked=false;blocks.splice(2,1);blocks.splice(1,0,{type:'p',text:'New <script> & words'});
 const result=exportHtml({htmlSource,blocks});
 a.match(result,/New &lt;script&gt; &amp; words/);a.match(result,/href="#end"/);a.match(result,/class="sheet"/);
 a.doesNotMatch(result,/item| checked|<script|onload|<iframe|unwanted/);
 a.match(result,/src="sample.png"/);a.match(result,/colspan="2"/);
 const again=importHtml(Buffer.from(result));a.deepEqual(again.blocks.map(b=>b.text),blocks.map(b=>b.text));
 a.throws(()=>importHtml(Buffer.from('<body><script>ignored()</script></body>')),/静态正文/);
});
test('nested lists and text around a picture keep their original containers',()=>{
 const {source:htmlSource,blocks}=importHtml(Buffer.from('<ul><li>Outer<ul><li>Inner</li></ul></li></ul><p>Before <img src="x.png"> after</p>'));
 a.equal(blocks[0].type,'li');blocks[0].text='First';blocks[2].text='Changed';
 const result=exportHtml({htmlSource,blocks});
 a.match(result,/<li>First<ul><li>Inner/);a.match(result,/Changed <img src="x.png"> after/);
});
test('HTML upload, selected comment, original chat reply, edit and clean downloads',{skip:process.env.DOCREVIEW_BROWSER_TEST!=='1',timeout:45000},async()=>{
 const {chromium}=require('playwright'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'review-html-'));
 const root=path.resolve(__dirname,'..'),url='http://127.0.0.1:24632';
 const env={...process.env,DOCREVIEW_DATA:dir,DOCREVIEW_PORT:'24632',DOCREVIEW_LEGACY:'1',DOCREVIEW_AUTODISPATCH:'0',CODEX_THREAD_ID:'html-test'};
 const proc=spawn(process.execPath,[path.join(root,'server/daemon.js')],{env,windowsHide:true,stdio:'ignore'});
 const api=async(p,b)=>{const r=await fetch(url+p,b?{method:'POST',body:JSON.stringify(b)}:{});const j=await r.json();if(!r.ok)throw Error(j.error);return j};
 const tool=(name,args={})=>JSON.parse(execFileSync(process.execPath,[path.join(root,'server/client.js'),name,JSON.stringify(args)],{env,windowsHide:true})).content[0].text;
 let browser;
 try{
  for(let i=0;i<80;i++){try{await api('/api/ping');break}catch{await new Promise(r=>setTimeout(r,50))}}
  tool('doc_review_start');
  const src=path.join(dir,'sample.HTM');fs.writeFileSync(src,source);fs.writeFileSync(path.join(dir,'sample.png'),Buffer.from(png,'base64'));
  browser=await chromium.launch({channel:'msedge',headless:true});const page=await browser.newPage();page.setDefaultTimeout(5500);
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(url);await page.locator('#file').setInputFiles(src);
  await page.waitForFunction(()=>V.doc?.kind==='html');
  a.equal(await page.locator('#exp').innerText(),'导出 HTML');
  await page.locator('#layoutMode').selectOption('document');
  a.equal(await page.evaluate(()=>window.unwanted),undefined);
  a.equal(await page.locator('#page h1, #page script, #page iframe').count(),0);
  a.equal(await page.locator('.blk.h1').innerText(),'研究 & 设计');
  await page.evaluate(()=>{const n=[...document.querySelectorAll('.blk.p span')].find(x=>x.textContent==='目标句子');const r=document.createRange();r.selectNodeContents(n);getSelection().removeAllRanges();getSelection().addRange(r)});
  await page.locator('#fab').click();await page.locator('#ct').fill('PRIVATE_COMMENT');await page.locator('#csend').click();
  await page.waitForFunction(()=>V.queue.length===1);
  const task=JSON.parse(tool('doc_review_next'));a.match(task.prompt,/目标句子/);a.match(task.prompt,/PRIVATE_COMMENT/);
  const c=(await api('/api/state')).comments[0];a.equal(c.quote,'目标句子');
  tool('doc_edit_block',{block_id:c.blockId,text:'请修改 目标句子 和 链接。已更新'});
  tool('comment_reply',{comment_id:c.id,text:'PRIVATE_REPLY'});tool('doc_review_finish',{task_id:task.task_id});
  await page.waitForFunction(()=>V.comments[0].status==='answered');
  await page.locator('#replyText').fill('FOLLOW_UP');await page.locator('#replySend').click();
  await page.waitForFunction(()=>V.queue.length===2);
  const follow=JSON.parse(tool('doc_review_next'));a.match(follow.prompt,/FOLLOW_UP/);
  tool('comment_reply',{comment_id:c.id,text:'SECOND_REPLY'});tool('doc_review_finish',{task_id:follow.task_id});
  await page.locator('#commentClose').click();
  await page.locator('.cell-editor').last().fill('编辑单元格');await page.locator('.blk.h1').click();
  await page.waitForFunction(()=>V.blocks.some(b=>b.rows?.[1][1].text==='编辑单元格'));
  await page.locator('.blk.h1').fill('手动编辑的标题');
  const download=page.waitForEvent('download');await page.locator('#exp').click();const file=await download;
  a.match(file.suggestedFilename(),/\.html$/);const content=fs.readFileSync(await file.path(),'utf8');
  a.match(content,/手动编辑的标题/);a.match(content,/编辑单元格/);a.match(content,/已更新/);a.match(content,/href="#end"/);
  a.doesNotMatch(content,/PRIVATE_|FOLLOW_UP|SECOND_REPLY|<ins|<del|<mark|unwanted|研究 &amp; 设计/);
  const state=await api('/api/state');a.equal(state.comments[0].replies.length,3);a.ok(state.blocks.some(b=>b.state==='changed'));
  const preview=await browser.newPage();await preview.setContent(content);a.equal(await preview.locator('main h1').innerText(),'手动编辑的标题');
  a.equal(await preview.locator('main').evaluate(e=>getComputedStyle(e).color),'rgb(18, 52, 86)');
  tool('doc_open',{path:src});
  await page.waitForFunction(()=>document.querySelector('#htmlFrame')?.contentDocument?.querySelector('img')?.naturalWidth===1);
  const table=(await api('/api/state')).blocks.find(x=>x.type==='table');
  tool('doc_edit_block',{block_id:table.id,text:'表头\n第一列\t第二列'});
  a.match(await (await fetch(url+'/api/export.html')).text(),/第一列/);
  await api('/api/block/reject',{id:table.id});
  a.doesNotMatch(await (await fetch(url+'/api/export.html')).text(),/第一列/);
  await api('/api/mode',{mode:'edit'});
  await api('/api/format',{id:'b2',start:0,end:3,style:{italic:true,color:'#123456'}});
  await api('/api/block/insert',{afterId:'b1',type:'p',text:'在标题之后'});
  await api('/api/block/delete',{id:'b7'});
  const output=path.join(dir,'result.html');tool('doc_export',{path:output});
  a.match(fs.readFileSync(output,'utf8'),/data:image\/png;base64,/);a.equal(fs.readFileSync(src,'utf8'),source);
  const edited=fs.readFileSync(output,'utf8');a.match(edited,/在标题之后/);a.match(edited,/font-style:italic/);a.doesNotMatch(edited,/结尾/);
  await api('/api/open',{name:'plain.txt',b64:Buffer.from('plain').toString('base64')});await page.waitForFunction(()=>V.doc.kind==='text');
  a.equal(await page.locator('#exp').innerText(),'导出 Word');a.deepEqual(errors,[]);
 }finally{if(browser)await browser.close();if(proc.exitCode===null){const done=new Promise(r=>proc.once('exit',r));proc.kill();await done}
  a.ok(path.resolve(dir).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(dir,{recursive:true,force:true})}
});
