'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const fs=require('fs'),os=require('os'),path=require('path'),{spawn}=require('child_process');
const {importHtml,exportHtml}=require('../server/html');
const source='<!doctype html><html><head><link rel="stylesheet" href="assets/screen.css"></head><body>'+
 '<main><div class="grid"><section><h1>Review title</h1><p>Select this phrase</p></section>'+
 '<figure><svg viewBox="0 0 90 40"><circle cx="20" cy="20" r="10"/></svg><img src="assets/pic.svg"></figure></div>'+
 '<table><tr><td>A</td><td>B</td></tr></table><button id="toggle">Action</button></main>'+
 '<script>document.querySelector("button").onclick=()=>document.querySelector("h1").textContent="Preview only"</script></body></html>';
const css='.grid {display:grid;grid-template-columns:2fr 1fr}figure{background-image:url("pic.svg")} h1{color:#124567}';
const picture='<svg xmlns="http://www.w3.org/2000/svg" width="90" height="20"><rect width="90" height="20" fill="red"/></svg>';
test('local styles, nested image references and inline SVG survive clean export',()=>{
 const d=fs.mkdtempSync(path.join(os.tmpdir(),'review-assets-'));
 try{
  fs.mkdirSync(path.join(d,'assets'));fs.writeFileSync(path.join(d,'assets/pic.svg'),picture);fs.writeFileSync(path.join(d,'assets/screen.css'),css);
  const {source:htmlSource,blocks}=importHtml(Buffer.from(source),d);
  const clean=exportHtml({htmlSource,blocks});
  a.match(clean,/data:image\/svg\+xml;base64,/);a.match(clean,/viewBox="0 0 90 40"/);
  a.match(Buffer.from(clean.match(/data:text\/css;base64,([^"]+)/)[1],'base64').toString(),/url\("data:image\/svg\+xml/);
  a.doesNotMatch(clean,/data-dr-|<script/);
 }finally{fs.rmSync(d,{recursive:true,force:true})}
});
test('original page edits and comments in place, isolates scripts and switches back to Word',{skip:process.env.DOCREVIEW_BROWSER_TEST!=='1',timeout:45000},async()=>{
 const {chromium}=require('playwright'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'layout-test-'));
 const url='http://127.0.0.1:24648';
 const proc=spawn(process.execPath,[path.join(__dirname,'../server/daemon.js')],{env:{...process.env,DOCREVIEW_DATA:dir,DOCREVIEW_PORT:'24648',DOCREVIEW_AUTODISPATCH:'0'},windowsHide:true,stdio:'ignore'});
 let browser;
 try{
  for(let i=0;i<100;i++){try{if((await fetch(url+'/api/ping')).ok)break}catch{}await new Promise(r=>setTimeout(r,50))}
  browser=await chromium.launch({channel:'msedge',headless:true});const page=await browser.newPage();
  const errors=[];page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(6500);
  await page.goto(url);await page.locator('#file').setInputFiles([['sheet.htm',source],['pic.svg',picture],['screen.css',css]].map(([name,s])=>({name,buffer:Buffer.from(s),mimeType:'application/octet-stream'})));
  const f=page.frameLocator('#htmlFrame');
  await f.locator('h1[contenteditable]').waitFor();
  a.equal(await f.locator('.grid').evaluate(el=>getComputedStyle(el).display),'grid');
  a.equal(await f.locator('figure img').evaluate(el=>el.naturalWidth),90);
  a.ok((await f.locator('svg circle').boundingBox()).width>0);
  a.equal(await f.locator('script').count(),0);
  const select=async()=>f.locator('p').evaluate(el=>{el.focus();const r=document.createRange();r.selectNodeContents(el);getSelection().removeAllRanges();getSelection().addRange(r)});
  await select();await page.locator('#fab').click();await page.locator('#ct').fill('Private note');await page.locator('#csave').click();
  await f.locator('p mark').waitFor();await page.locator('#commentClose').click();
  await f.locator('p mark').click();await page.locator('#commentPopup').waitFor();await page.locator('#commentClose').click();
  await select();await page.locator('[data-format="bold"]').click();await page.evaluate(()=>formatWork);
  a.equal(await f.locator('p span').first().evaluate(el=>getComputedStyle(el).fontWeight),'700');
  await f.locator('h1').fill('Edited title');await page.locator('#title').click();
  await page.waitForFunction(()=>V.blocks.some(b=>b.text==='Edited title'));await page.evaluate(()=>layoutReady);
  await f.locator('td').last().fill('Edited cell');await page.locator('#title').click();
  await page.waitForFunction(()=>V.blocks.some(b=>b.rows?.[0][1].text==='Edited cell'));await page.evaluate(()=>layoutReady);
  await page.locator('#layoutMode').selectOption('interactive');await page.evaluate(()=>layoutReady);
  await f.locator('button').click();a.equal(await f.locator('h1').innerText(),'Preview only');
  a.equal(await page.locator('#htmlFrame').getAttribute('sandbox'),'allow-scripts');
  await page.locator('#layoutMode').selectOption('review');await f.locator('h1[contenteditable]').waitFor();
  a.equal(await f.locator('h1').innerText(),'Edited title');
  const clean=await(await fetch(url+'/api/export.html')).text();
  a.match(clean,/Edited cell/);a.match(clean,/Edited title/);a.doesNotMatch(clean,/Private note|data-dr-|<script|contenteditable/);
  await fetch(url+'/api/open',{method:'POST',body:JSON.stringify({name:'plain.txt',b64:Buffer.from('test').toString('base64')})});
  await page.locator('#page .blk').waitFor();a.equal(await page.locator('#htmlFrame').count(),0);a.deepEqual(errors,[]);
 }finally{if(browser)await browser.close();if(proc.exitCode===null){const done=new Promise(r=>proc.once('exit',r));proc.kill();await done}fs.rmSync(dir,{recursive:true,force:true})}
});
