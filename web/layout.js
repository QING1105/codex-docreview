'use strict';
// Original-layout review uses a same-origin frame with scripts disabled. Interactive
// preview always gets a different frame, with an opaque origin and no editor access.
let htmlMode='review', htmlFrame=null, htmlKey=null,htmlGeneration=0,layoutReady=Promise.resolve();
let lastHtmlDoc=null,scrollInPage=0;
const isLayout=()=>V?.doc?.kind==='html'&&htmlMode==='review';
const frameDoc=()=>isLayout()?htmlFrame?.contentDocument:null;
const reviewSelection=()=>frameDoc()?.getSelection()||window.getSelection();
function frameRect(rect){
  if(!isLayout())return rect;
  const r=htmlFrame.getBoundingClientRect();
  return new DOMRect(r.left+rect.left,r.top+rect.top,rect.width,rect.height);
}
function blockElement(id,row,col){
  const scope=frameDoc()||document;
  const cell=row==null?'':'[data-row="'+row+'"][data-col="'+col+'"]';
  return scope.querySelector('.blk[data-id="'+id+'"]'+cell);
}
function clearLayout(){
  htmlGeneration++;htmlFrame?.remove();htmlFrame=null;htmlKey=null;
  $('#doc').hidden=false;document.body.classList.remove('interactive');
}
function layoutControls(){
  const html=V?.doc?.kind==='html';
  $('#layoutMode').hidden=!html;
  if(!html){if(htmlFrame)clearLayout();lastHtmlDoc=null;htmlMode='review';return}
  const id=V.doc.sourceKey||V.doc.name;
  if(lastHtmlDoc!==id){clearLayout();htmlMode='review';scrollInPage=0;lastHtmlDoc=id}
  $('#layoutMode').value=htmlMode;
  document.body.classList.toggle('interactive',htmlMode==='interactive');
  if(htmlMode==='document'&&htmlFrame)clearLayout();
}
async function chooseLayout(mode){
  const el=focusedBlk();
  if(el)await flush(el);
  await pendingEdit;
  scrollInPage=frameDoc()?.scrollingElement?.scrollTop??scrollInPage;
  reviewSelection()?.removeAllRanges();editing=null;sel=null;formatSelection=null;
  $('#fab').style.display='none';closePopup();askClose();
  htmlMode=mode;clearLayout();renderedDocKey=null;render();
}
function renderLayout(){
  $('#title').textContent=V.doc.title;document.title=V.doc.title+' · Doc Review';
  const key=JSON.stringify([V.doc,htmlMode,V.blocks]);
  if(htmlKey===key){
    if(frameDoc()?.body)decorateLayout(frameDoc());
    return;
  }
  if(editing||formatting){dirtyRender=true;return}
  dirtyRender=false;htmlKey=key;
  const generation=++htmlGeneration,interactive=htmlMode==='interactive';
  layoutReady=(async()=>{
    const {html}=await api(interactive?'/api/html-interactive':'/api/html-layout');
    if(generation!==htmlGeneration)return;
    if(editing&&!formatting){htmlKey=null;dirtyRender=true;return}
    const top=frameDoc()?.scrollingElement?.scrollTop??scrollInPage;
    const iframe=document.createElement('iframe');
    iframe.title=interactive?'网页交互预览':'原网页审阅';
    iframe.id='htmlFrame';iframe.referrerPolicy='no-referrer';
    iframe.setAttribute('sandbox',interactive?'allow-scripts':'allow-same-origin');
    const loaded=new Promise(resolve=>iframe.addEventListener('load',resolve,{once:true}));
    if(interactive)iframe.src='data:text/html;charset=utf-8,'+encodeURIComponent(html);
    else iframe.srcdoc=html;
    htmlFrame?.remove();htmlFrame=iframe;$('#doc').hidden=true;$('#docwrap').prepend(iframe);
    await loaded;
    if(generation!==htmlGeneration||interactive)return;
    const doc=iframe.contentDocument;
    const style=doc.createElement('style');
    style.textContent='html{scroll-padding-bottom:150px}body{padding-bottom:145px!important}'+
      '[data-dr-block][contenteditable=true]:focus{outline:1px dashed #268780;outline-offset:3px}'+
      'mark[data-dr-note]{background:#ffe79b!important;color:inherit;cursor:pointer;padding:0}'+
      '[data-dr-changed]{outline:2px solid #15815f;outline-offset:3px}';
    doc.head.append(style);
    const byId=new Map(V.blocks.map(b=>[b.id,b]));
    for(const el of doc.querySelectorAll('[data-dr-block]')){
      const b=byId.get(el.dataset.drBlock);
      if(!b||el.matches('table,img'))continue;
      el.classList.add('blk');el.dataset.id=b.id;
      if(el.hasAttribute('data-dr-row')){
        el.dataset.row=el.dataset.drRow;el.dataset.col=el.dataset.drCol;
      }
      el.spellcheck=false;
    }
    wireEditing(doc);
    doc.addEventListener('pointerdown',e=>{
      selecting=true;$('#fab').style.display='none';closeMenus();
      if(popupMode&&popupMode!=='compose'&&!e.target.closest('mark[data-dr-note]'))closePopup();
    });
    doc.addEventListener('pointerup',()=>{selecting=false;requestAnimationFrame(updateSelection)});
    doc.addEventListener('selectionchange',updateSelection);
    doc.addEventListener('scroll',()=>{positionPopup();updateSelection()},{passive:true,capture:true});
    doc.addEventListener('submit',e=>e.preventDefault());
    doc.addEventListener('click',e=>{
      const link=e.target.closest('a[href]');
      if(link){
        e.preventDefault();
        if(link.hash&&!reviewSelection().toString()&&link.getAttribute('href').startsWith('#')){
          try{doc.getElementById(decodeURIComponent(link.hash.slice(1)))?.scrollIntoView()}catch{}
        }
      }
      const mark=e.target.closest('mark[data-dr-note]');
      if(mark&&!reviewSelection().toString())openThread(mark.dataset.drNote,frameRect(mark.getBoundingClientRect()));
    });
    doc.addEventListener('change',e=>{
      if(e.target.matches('input[type=checkbox]')&&V.mode!=='view'){
        const id=blkOf(e.target)?.dataset.id;
        if(V.blocks.some(b=>b.id===id&&b.type==='todo'))api('/api/block/check',{id,checked:e.target.checked});
      }
    });
    decorateLayout(doc);doc.scrollingElement.scrollTop=top;
    if(wantFocus){
      const el=blockElement(wantFocus.id);
      if(el){const end=wantFocus.atEnd;wantFocus=null;caretTo(el,end?el.textContent.length:0)}
    }
  })().catch(e=>{if(generation===htmlGeneration){htmlKey=null;toast('网页布局加载失败：'+e.message)}});
}
function decorateLayout(doc){
  const byId=new Map(V.blocks.map(b=>[b.id,b]));
  const notes=V.comments.filter(c=>c.quote&&c.status!=='resolved');
  for(const el of doc.querySelectorAll('[data-dr-block].blk')){
    const b=byId.get(el.dataset.id);
    if(!b)continue;
    const editable=V.mode!=='view'&&!b.locked;
    if(el.contentEditable!==String(editable))el.contentEditable=String(editable);
    el.toggleAttribute('data-dr-changed',showRev&&b.state!=='same');
    const list=notes.filter(c=>c.blockId===b.id&&(c.row==null||(+el.dataset.row===c.row&&+el.dataset.col===c.col)));
    const signature=list.map(c=>c.id).join(',');
    if((el.dataset.drNotes||'')===signature)continue;
    el.dataset.drNotes=signature;
    for(const m of el.querySelectorAll('mark[data-dr-note]'))m.replaceWith(...m.childNodes);
    if(!list.length)continue;
    // Wrap text fragments separately to preserve links, nested spans and grid children.
    for(const c of list){
      const str=el.textContent;
      let start=str.indexOf(c.quote,Math.max(0,c.start-5));
      if(start<0)start=str.indexOf(c.quote);
      if(start<0)continue;
      const w=doc.createTreeWalker(el,NodeFilter.SHOW_TEXT),hits=[];
      let pos=0,n;
      while(n=w.nextNode()){
        const lo=Math.max(0,start-pos),hi=Math.min(n.length,start+c.quote.length-pos);
        if(hi>lo)hits.push([n,lo,hi]);
        pos+=n.length;
      }
      for(const [node,lo,hi] of hits){
        const range=doc.createRange();range.setStart(node,lo);range.setEnd(node,hi);
        const mark=doc.createElement('mark');mark.dataset.drNote=c.id;range.surroundContents(mark);
      }
    }
  }
}
