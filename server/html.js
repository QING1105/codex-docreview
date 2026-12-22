'use strict';
// Map source elements to review blocks. Editor attributes are scoped to the layout preview.
const {parse,parseFragment,serialize,serializeOuter}=require('./parse5');
const {tableText}=require('./rich');
const fs=require('fs'), path=require('path');
const attr=(node,name)=>node.attrs?.find(a=>a.name===name)?.value;
const has=(node,name)=>attr(node,name)!==undefined;
const children=n=>n.childNodes||[];
const tag=n=>n.tagName;
const fragment=s=>parseFragment(s).childNodes;
const esc=s=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const isImage=s=>/^data:image\/(?:png|jpeg|webp|gif|avif|svg\+xml);base64,[a-z0-9+/=\s]+$/i.test(s);
const blocks=new Set('article aside section main div header footer nav address figure figcaption details summary blockquote p h1 h2 h3 h4 h5 h6 ul ol li dl dt dd pre table hr img center fieldset legend'.split(' '));
const inert=new Set('script noscript iframe frame frameset embed object applet template base portal'.split(' '));
function clean(n){
  n.childNodes=children(n).filter(x=>!inert.has(tag(x))&&x.nodeName!=='#comment'&&
    !(tag(x)==='meta'&&(has(x,'http-equiv')||has(x,'charset')))&&
    !(tag(x)==='link'&&attr(x,'rel')!=='stylesheet'));
  for(const x of n.childNodes){
    if(x.attrs)x.attrs=x.attrs.filter(a=>!/^data-dr-|^on|^(srcdoc|formaction|action|ping|autofocus)$/i.test(a.name)&&
      !(/^(href|src|poster)$/i.test(a.name)&&/^(javascript|vbscript|data:text\/html):?/i.test(a.value.replace(/[\x00-\x20]/g,''))));
    if(x.childNodes)clean(x);
  }
}
// Resolve only explicitly supplied assets or regular files under the HTML directory.
function bundleResources(source,dir,attachments){
  if(!dir&&!attachments?.length)return source;
  const files=new Map((attachments||[]).map(f=>[path.basename(f.name),f.b64]));
  let remaining=64*1024*1024;
  const cache=new Map();
  function read(ref,base,css=false){
    if(!ref||/^(?:[a-z]+:|[\\/]|#)/i.test(ref))return;
    try{
      const name=decodeURIComponent(ref.split(/[?#]/)[0]);
      if(!name||/^[\\/]|[:\\]/.test(name))return;
      if(css?!/\.css$/i.test(name):!/\.(?:png|jpe?g|gif|webp|avif|svg)$/i.test(name))return;
      const file=base?path.resolve(base,name):path.basename(name);
      if(cache.has(file))return cache.get(file);
      let bytes;
      if(dir){
        const rel=path.relative(dir,file);
        if(rel.startsWith('..')||path.isAbsolute(rel))return;
        const real=fs.realpathSync(file),target=path.relative(fs.realpathSync(dir),real);
        if(target.startsWith('..')||path.isAbsolute(target))return;
        const st=fs.statSync(real);
        if(!st.isFile()||st.size>Math.min(remaining,12000000))return;
        bytes=fs.readFileSync(real);
      }else if(files.has(file))bytes=Buffer.from(files.get(file),'base64');
      if(!bytes||bytes.length>remaining)return;
      remaining-=bytes.length;
      let result;
      if(css)result='data:text/css;base64,'+Buffer.from(rewrite(bytes.toString(),dir?path.dirname(file):null)).toString('base64');
      else{
        const mime=imageType(bytes);
        if(mime)result='data:image/'+mime+';base64,'+bytes.toString('base64');
      }
      cache.set(file,result);return result;
    }catch{return}
  }
  function rewrite(css,base){
    return css.replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/gi,(all,_,ref)=>{
      const data=read(ref.trim(),base);return data?'url("'+data+'")':all;
    });
  }
  function visit(n){
    if(tag(n)==='style')for(const c of children(n))if(c.nodeName==='#text')c.value=rewrite(c.value,dir);
    for(const a of n.attrs||[]){
      if(a.name==='style')a.value=rewrite(a.value,dir);
      if(a.name==='href'&&tag(n)==='link'&&attr(n,'rel')==='stylesheet')a.value=read(a.value,dir,true)||a.value;
      if((a.name==='src'&&tag(n)==='img')||(a.name==='href'&&tag(n)==='image'))a.value=read(a.value,dir)||a.value;
      if(a.name==='srcset'&&['img','source'].includes(tag(n))&&!a.value.includes('data:'))
        a.value=a.value.split(',').map(item=>item.trim().replace(/^\S+/,ref=>read(ref,dir)||ref)).join(', ');
    }
    children(n).forEach(visit);
  }
  const doc=parse(source);visit(doc);return serialize(doc);
}
function imageType(bytes){
  const sig=bytes.toString('hex',0,12);
  if(/<svg[\s>]/i.test(bytes.toString('utf8',0,600)))return 'svg+xml';
  return sig.startsWith('89504e470d0a1a0a')?'png':sig.startsWith('ffd8ff')?'jpeg':sig.startsWith('47494638')?'gif':
    /^52494646.{8}57454250/.test(sig)?'webp':/^.{8}6674797061766966/.test(sig)?'avif':null;
}
function styleOf(n){
  const s={},t=tag(n);
  if(['strong','b'].includes(t))s.bold=true;
  if(['em','i'].includes(t))s.italic=true;
  if(t==='u')s.underline=true;
  if(['s','strike','del'].includes(t))s.strike=true;
  if(t==='mark')s.highlight='#ffff00';
  for(const prop of (attr(n,'style')||'').split(';')){
    const [key,v]=prop.split(':').map(x=>x.trim().toLowerCase());
    if(!v)continue;
    if(key==='font-weight')s.bold=v==='bold'||Number(v)>=600;
    if(key==='font-style')s.italic=/italic|oblique/.test(v);
    if(key==='text-decoration'){s.underline=v.includes('underline');s.strike=v.includes('line-through')}
    if(key==='font-size'&&/^\d+(\.\d+)?(px|pt)$/.test(v))s.size=Math.min(96,parseFloat(v)*(v.endsWith('px')?.75:1));
    if(key==='font-family'&&/^[\w\s\u0080-\uffff'"-]+$/.test(v.split(',')[0]))s.font=v.split(',')[0].replace(/['"]/g,'');
    if(['color','background-color','background'].includes(key)&&/^(#[a-f0-9]{3,8}|[a-z]+|rgba?\([\d., %]+\))$/.test(v))s[key==='color'?'color':'highlight']=v;
  }
  return s;
}
function mapDocument(source){
  const doc=parse(source);clean(doc);
  const html=children(doc).find(n=>tag(n)==='html'),body=children(html).find(n=>tag(n)==='body');
  const head=children(html).find(n=>tag(n)==='head');
  const refs=[],out=[],wrappers=[];
  function inline(root,pre=false){
    let text='',formats=[];
    function add(v,style,lineBreak=false){
      if(!pre&&!lineBreak){
        v=v.replace(/[ \r\n\t\f]+/g,' ');
        if(!text||/[ \n]$/.test(text))v=v.replace(/^ /,'');
      }
      if(!v)return;
      formats.push({start:text.length,end:text.length+v.length,style});text+=v;
    }
    function visit(n,style){
      if(n.nodeName==='#text')return add(n.value,style);
      if(tag(n)==='br')return add('\n',style,true);
      if(['style','link','input','meta','img','svg','select','textarea'].includes(tag(n))||has(n,'hidden'))return;
      const next={...style,...styleOf(n)};
      if(n!==root&&['a','span','code','sup','sub','abbr','cite','time','small','kbd','label'].includes(tag(n))){
        next.htmlTags=[...(style.htmlTags||[]),wrappers.push(n)-1];
      }
      if(n!==root&&blocks.has(tag(n))&&text&&!text.endsWith('\n'))add('\n',style,true);
      children(n).forEach(x=>visit(x,next));
    }
    visit(root,{});
    if(!pre&&text.endsWith(' ')){text=text.slice(0,-1);formats.at(-1).end--;if(formats.at(-1).end===formats.at(-1).start)formats.pop()}
    return {text,formats};
  }
  function record(n,b,extra={}){
    b.htmlIndex=out.length;out.push(b);refs.push({node:n,...extra});
  }
  function listPrefix(n){
    const p=n.parentNode;
    return tag(p)==='ol'?((Number(attr(p,'start'))||1)+children(p).filter(x=>tag(x)==='li').indexOf(n))+'. ':'• ';
  }
  function walk(n){
    const t=tag(n);
    if(has(n,'hidden')||['style','link','meta','textarea','select','hr','svg','math','video','audio','canvas'].includes(t))return;
    if(t==='img'){
      const src=attr(n,'src')||'',data=isImage(src)?src:undefined;
      const img={alt:attr(n,'alt')||'图片',width:Math.min(1400,Number(attr(n,'width'))||600)};
      if(data)img.data=data;else img.unavailable=true;
      record(n,{type:'image',text:'',images:[img]});return;
    }
    if(t==='table'){
      const tr=children(n).flatMap(x=>['tbody','thead','tfoot'].includes(tag(x))?children(x):[x]).filter(x=>tag(x)==='tr');
      const cells=tr.map(x=>children(x).filter(c=>['td','th'].includes(tag(c))));
      const rows=cells.map(row=>row.map(c=>({...inline(c),colSpan:+attr(c,'colspan')||1,rowSpan:+attr(c,'rowspan')||1,heading:tag(c)==='th'})));
      if(rows.length)record(n,{type:'table',text:tableText(rows),rows},{cells});return;
    }
    const split=x=>blocks.has(tag(x))||['style','link','svg','math','video','audio','canvas'].includes(tag(x))||has(x,'hidden')||children(x).some(split);
    if(t==='body'||children(n).some(split)){
      let run=[];
      const flush=()=>{
        if(run.length){
          const group={childNodes:run},b=inline(group);
          if(b.text.trim()){
            b.type=t==='li'?'li':/^h[1-6]$/.test(t)?t:'p';
            if(t==='li')b.prefix=listPrefix(n);
            record(run[0],b,{run});
          }
          run=[];
        }
      };
      for(const child of children(n)){
        if(split(child)){flush();walk(child)}else run.push(child);
      }
      flush();return;
    }
    const b=inline(n,t==='pre');
    if(!b.text.trim())return;
    b.type=/^h[1-6]$/.test(t)?t:t==='pre'?'code':t==='li'?'li':'p';
    const checkbox=children(n).find(x=>tag(x)==='input'&&attr(x,'type')==='checkbox');
    if(checkbox){b.type='todo';b.checked=has(checkbox,'checked')}
    if(b.type==='li'){
      b.prefix=listPrefix(n);
    }
    const align=attr(n,'style')?.match(/text-align:\s*(left|center|right|justify)/i)?.[1];
    if(align)b.layout={align};
    record(n,b);
  }
  walk(body);
  return {doc,body,head,refs,out,wrappers};
}
function importHtml(buf,dir,attachments){
  const enc=buf.toString('latin1',0,1024).match(/<meta\b[^>]*charset\s*=\s*["']?([\w-]+)/i)?.[1]||'utf-8';
  let source;
  try{source=new TextDecoder(enc).decode(buf)}catch{source=buf.toString('utf8')}
  source=bundleResources(source,dir,attachments);
  const {out}=mapDocument(source);
  if(!out.length&&!/<(?:svg|figure|picture)\b/i.test(source))throw Error('没有找到可审阅的静态正文，请先将动态页面另存为包含正文的 HTML。');
  return {source,blocks:out};
}

function css(s){
  const rules=[];
  if(s.bold!=null)rules.push('font-weight:'+(s.bold?'bold':'normal'));
  if(s.italic!=null)rules.push('font-style:'+(s.italic?'italic':'normal'));
  if(s.underline!=null||s.strike!=null)rules.push('text-decoration:'+([s.underline?'underline':'',s.strike?'line-through':''].join(' ').trim()||'none'));
  if(s.color)rules.push('color:'+(s.color==='auto'?'#000':s.color));
  if(s.highlight)rules.push('background-color:'+s.highlight);
  if(s.size)rules.push('font-size:'+s.size+'pt');
  if(s.font||s.eastAsia)rules.push('font-family:'+ [s.font,s.eastAsia].filter(Boolean).map(f=>JSON.stringify(f)).join(','));
  return rules.join(';');
}
function exportHtml(state,preview=''){
  const annotate=(node,b,extra={})=>{
    if(preview!=='review')return;
    for(const [key,value] of Object.entries({block:b.id,...extra}))node.attrs.push({name:'data-dr-'+key,value:String(value)});
  };
  const {doc,body,head,refs,out,wrappers}=mapDocument(state.htmlSource);
  const byIndex=new Map(state.blocks.filter(b=>b.htmlIndex!=null).map(b=>[b.htmlIndex,b]));
  const inline=b=>{
    let output='',i=0;
    for(const f of b.formats||[]){
      output+=esc(b.text.slice(i,f.start));i=f.end;
      let s=esc(b.text.slice(f.start,f.end)),style=css(f.style);
      if(style)s='<span style="'+esc(style)+'">'+s+'</span>';
      for(const k of [...(f.style.htmlTags||[])].reverse()){
        const wrap=wrappers[k];
        if(wrap){
          const empty=serializeOuter({...wrap,childNodes:[]}),close='</'+tag(wrap)+'>';
          s=empty.slice(0,-close.length)+s+close;
        }
      }
      output+=s;
    }
    output+=esc(b.text.slice(i));
    if(b.type!=='code')output=output.replace(/\n/g,'<br>');
    if(b.type==='todo')output='<input type="checkbox"'+(b.checked?' checked':'')+'>'+output;
    return output;
  };
  const imgHtml=img=>'<img src="'+esc(img.data)+'" alt="'+esc(img.alt||'')+'" width="'+Number(img.width)+'">';
  function fresh(b){
    if(b.type==='table')return '<table><tbody>'+b.rows.map(row=>'<tr>'+row.map(c=>'<td>'+inline(c)+'</td>').join('')+'</tr>').join('')+'</tbody></table>';
    if(b.type==='image')return b.images.map(imgHtml).join('');
    const name=/^(h[1-6]|li)$/.test(b.type)?b.type:b.type==='code'?'pre':'p';
    return '<'+name+'>'+inline(b)+'</'+name+'>';
  }
  function appendNew(b,anchor,before){
    let parent=anchor?.parentNode||body;
    if(['ul','ol'].includes(tag(parent))&&!['li','todo'].includes(b.type)){anchor=parent;parent=anchor.parentNode}
    let markup=fresh(b);
    if(b.type==='li'&&!['ul','ol'].includes(tag(parent)))markup='<ul>'+markup+'</ul>';
    if(b.type==='todo'&&['ul','ol'].includes(tag(parent)))markup='<li>'+inline(b)+'</li>';
    const nodes=fragment(markup);annotate(nodes[0],b);
    nodes.forEach(x=>x.parentNode=parent);
    parent.childNodes.splice(anchor?parent.childNodes.indexOf(anchor)+(before?0:1):parent.childNodes.length,0,...nodes);
    return nodes.at(-1);
  }
  let last=null;
  const first=state.blocks.find(b=>b.htmlIndex!=null);
  for(const b of state.blocks){
    if(b.htmlIndex!=null){
      const r=refs[b.htmlIndex];last=r.run?.at(-1)||r.node;
    }else last=appendNew(b,last||(first&&refs[first.htmlIndex].node),!last);
  }
  function setContent(n,b){
    n.childNodes=fragment(inline(b));n.childNodes.forEach(x=>x.parentNode=n);
  }
  const changed=(a,b)=>a.text!==b.text||a.type!==b.type||!!a.checked!==!!b.checked||JSON.stringify(a.formats)!==JSON.stringify(b.formats);
  refs.forEach(({node,run,cells},index)=>{
    const b=byIndex.get(index),old=out[index],siblings=node.parentNode.childNodes;
    if(!b){siblings.splice(siblings.indexOf(node),run?.length||1);return}
    if(!run)annotate(node,b);
    if(cells){
      cells.forEach((row,r)=>row.forEach((cell,c)=>{
        annotate(cell,b,{row:r,col:c});
        if(changed(b.rows[r][c],old.rows[r][c]))setContent(cell,b.rows[r][c]);
      }));return;
    }
    if(b.type==='image'){
      const img=b.images[0];
      if(img?.data&&attr(node,'src')!==img.data)node.attrs=node.attrs.filter(a=>a.name!=='src'&&a.name!=='srcset').concat({name:'src',value:img.data});
      return;
    }
    if(run){
      if(preview==='review'){
        const wrap=fragment('<span style="display:contents"></span>')[0];
        wrap.childNodes=changed(b,old)?fragment(b.type===old.type?inline(b):fresh(b)):run;
        annotate(wrap,b);
        siblings.splice(siblings.indexOf(node),run.length,wrap);return;
      }
      if(!changed(b,old))return;
      const left=/^\s/.test(run[0].value||'')?' ':'';
      const right=/\s$/.test(run.at(-1).value||'')?' ':'';
      const replacement=fragment(left+(b.type===old.type?inline(b):fresh(b))+right);
      siblings.splice(siblings.indexOf(node),run.length,...replacement);return;
    }
    if(!changed(b,old))return;
    if(b.type!==old.type){
      const name=b.type==='code'?'pre':/^h[1-6]$/.test(b.type)?b.type:
        ['li','todo'].includes(b.type)&&['ul','ol'].includes(tag(node.parentNode))?'li':'p';
      node.nodeName=node.tagName=name;
      if(b.type==='li'&&name==='p'){
        node.nodeName=node.tagName='li';
        const list=fragment('<ul></ul>')[0];list.childNodes=[node];siblings.splice(siblings.indexOf(node),1,list);
      }
    }
    setContent(node,b);
  });
  if(preview==='interactive'){
    // Only an opaque-origin, script-only sandbox consumes this variant.
    const copyScripts=n=>{for(const x of children(n)){
      if(tag(x)==='script'&&!has(x,'src'))body.childNodes.push(x);
      else copyScripts(x);
    }};
    copyScripts(parse(state.htmlSource));
    head.childNodes.unshift(...fragment(`<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline' data:; img-src data: blob:; font-src data:; form-action 'none'; base-uri 'none'">`));
  }else if(preview==='review'){
    head.childNodes.unshift(...fragment(`<meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline' data: https:; img-src data: https:; font-src data: https:; form-action 'none'; base-uri 'none'">`));
  }else head.childNodes.unshift(...fragment('<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="script-src \'none\'; object-src \'none\'; frame-src \'none\'; form-action \'none\'; base-uri \'none\'">'));
  if(!doc.childNodes.some(n=>n.nodeName==='#documentType'))return '<!DOCTYPE html>\n'+serialize(doc);
  return serialize(doc);
}
module.exports={importHtml,exportHtml};
