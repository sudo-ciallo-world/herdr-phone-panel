/* 8787 /crypto 新版（2026-12-07）：渲染逻辑照 claude.ai artifact「币圈机会全集」移植，数据来自同目录 data.json（history.build() 生成）。
   加了：来源（Opus / agy Neon / agy Carbon）筛选、二层玩法的触达/速度/证据/竞品/护城河、撤下旧卡折叠区、时间线标签、#day/日期 链接。 */
(function(){
const $=s=>document.querySelector(s);
const el=(t,c,txt)=>{const e=document.createElement(t);if(c)e.className=c;if(txt!=null)e.textContent=txt;return e};
const root=document.documentElement;
try{const t=localStorage.getItem('crypto-theme');if(t)root.dataset.theme=t}catch(e){}
$('#theme').onclick=()=>{const d=root.dataset.theme==='dark'||(!root.dataset.theme&&matchMedia('(prefers-color-scheme: dark)').matches);root.dataset.theme=d?'light':'dark';try{localStorage.setItem('crypto-theme',root.dataset.theme)}catch(e){}};

function show(t,noHash){
 if(!document.getElementById('t-'+t))t='opps';
 document.querySelectorAll('#nav button').forEach(x=>x.classList.toggle('on',x.dataset.t===t));
 document.querySelectorAll('.tab').forEach(x=>x.classList.toggle('on',x.id==='t-'+t));
 if(!noHash&&location.hash!=='#'+t)history.replaceState(null,'','#'+t);
 window.scrollTo(0,0)}
document.querySelectorAll('#nav button').forEach(b=>b.onclick=()=>show(b.dataset.t));

let LEG={};
const CODE_RX=/([价息迫序补发额租权规残]\d+)/;
function codes(str){
 const span=el('span');
 String(str||'').split(CODE_RX).forEach(p=>{
  if(/^[价息迫序补发额租权规残]\d+$/.test(p)){const c=el('span','code',p);c.title=LEG[p]||'（流派表里没有这个编号）';span.appendChild(c)}
  else if(p)span.appendChild(document.createTextNode(p))});
 return span}
const txt=v=>v==null?'':(typeof v==='string'?v:(Array.isArray(v)?v.map(txt).join('；'):(typeof v==='object'?Object.values(v).map(txt).join('；'):String(v))));
function sec(parent,title){const s=el('div','sec');s.appendChild(el('h4',null,title));parent.appendChild(s);return s}
function para(parent,t,cls){t=txt(t);if(!t)return;parent.appendChild(el('p',cls,t))}
function list(parent,arr){if(!arr||!arr.length)return;const u=el('ul');arr.forEach(x=>u.appendChild(el('li',null,txt(x))));parent.appendChild(u)}
const LG={direction:'方向',en_first:'英文最早',zh_first:'中文最早',gap_days:'相差',en_players:'英文在做',zh_players:'中文在做',window:'还能撑',checked:'查了哪'},XE={players:'已有几家',official:'官方会不会做',demand:'真实需求',edge:'差异化和获客',sensitive:'敏感点'},TR={tier:'档位',payer:'谁付',payer_type:'付钱方',buys:'买什么',amount:'金额',date:'日期',quote:'原文',url:'链接'};
function labeled(v,L){if(v==null)return null;if(typeof v!=='object')return txt(v);return Object.keys(v).filter(k=>txt(v[k])).map(k=>(L[k]||k)+'：'+txt(v[k])).join('；')}
function kv(parent,rows){const d=el('dl','kv');rows.forEach(([k,v,isCode])=>{v=txt(v);if(!v)return;d.appendChild(el('dt',null,k));const dd=el('dd');if(isCode)dd.appendChild(codes(v));else dd.textContent=v;d.appendChild(dd)});if(d.children.length)parent.appendChild(d)}
function link(parent,label,url){if(!url){if(label)parent.appendChild(document.createTextNode(label));return}const a=el('a',null,label||url);a.href=url;a.target='_blank';a.rel='noopener';parent.appendChild(a)}
const money=v=>v==null||v===''?null:(typeof v==='number'?'$'+v:String(v));
const SRC_NAME={Opus:'Opus 判断员',Neon:'agy Neon',Carbon:'agy Carbon'};
const TODAY=new Date().toLocaleDateString('sv');
const dayDiff=(a,b)=>Math.round((Date.parse(b)-Date.parse(a))/864e5);
const firstSeen=o=>{const g=o.background;const m=g&&typeof g==='object'&&/^\d{4}-\d{2}-\d{2}/.exec(g.first_seen||'');return m?m[0]:null};
function bgSec(b,o){
 const g=o.background;
 if(!g){b.appendChild(el('div','note','这张卡没写背景（2026-12-06 前的卡都没有这一项，之后的每张卡必填）。'));return}
 const x=sec(b,'背景：这是什么、为什么办');x.classList.add('bg');
 if(typeof g==='string'){para(x,g);return}
 const fs=firstSeen(o);
 kv(x,[['这是什么',g.what],['为什么办',g.why],['最早消息',fs?fs+'（距今 '+dayDiff(fs,TODAY)+' 天，比这张卡早 '+dayDiff(fs,o.date)+' 天）':g.first_seen]]);
 const src=g.first_seen_src;
 if(src){const p=el('p','small');p.appendChild(document.createTextNode('最早消息出处：'));if(typeof src==='string')link(p,src,/^https?:/.test(src)?src:null);else link(p,src.label,src.url);x.appendChild(p)}
 if(g.timeline&&g.timeline.length){x.appendChild(el('p',null,'时间线：'));list(x,g.timeline)}}

function oppCard(o){
 const d=el('details','card');d.dataset.lv=o.level||'';d.dataset.ty=o.type||'';d.dataset.dt=o.date;d.dataset.src=o.src;
 d.dataset.txt=JSON.stringify(o).toLowerCase();
 const s=el('summary');const m=el('div','meta');
 m.appendChild(el('span','tag lv-'+(o.level||'盯'),o.level||'?'));m.appendChild(el('span','tag',o.date.slice(5)));
 m.appendChild(el('span','tag src-'+o.src,SRC_NAME[o.src]||o.src));
 if(o.type)m.appendChild(el('span','tag',o.type));
 if(o.school){const t=el('span','tag');t.appendChild(codes(o.school));m.appendChild(t)}
 if(o.budget_usd!=null&&o.budget_usd!=='')m.appendChild(el('span','tag','预算 '+money(o.budget_usd)));
 if(o.max_reward)m.appendChild(el('span','tag','上限 '+txt(o.max_reward)));
 {const fs=firstSeen(o);if(fs)m.appendChild(el('span','tag','最早消息 '+fs.slice(5)+' · '+dayDiff(fs,TODAY)+' 天前'))}
 s.appendChild(m);s.appendChild(el('div','ttl',o.name||o.headline));
 if(o.one_liner)s.appendChild(el('div','one',txt(o.one_liner)));
 d.appendChild(s);
 const b=el('div','body');d.appendChild(b);
 if(o.src!=='Opus')b.appendChild(el('div','note','agy 头脑风暴，没经过 Opus 过滤：想法可以参考，具体数字、日期和链接动手前要自己点开核对。'));
 bgSec(b,o);
 if(o.headline&&o.headline!==o.name){const x=sec(b,'原始消息');para(x,o.headline)}
 let x=sec(b,'怎么想到的');
 kv(x,[['热点事件',o.hot_event==null?null:(o.hot_event?'是':'否')+(o.hot_reason?'：'+txt(o.hot_reason):'')],['中英时间差',labeled(o.lang_gap,LG)],['交易痕迹',Array.isArray(o.trace)?o.trace.map(t=>labeled(t,TR)).filter(Boolean).join(' ｜ '):labeled(o.trace,TR)],['名声风险',o.reputation_risk],['为什么是现在',o.why_now],['赚钱原理',o.primitive],['流派',o.school,true],['先手优势在哪',o.edge,true],['站的位置',o.position]]);
 if(o.analogs&&o.analogs.length){x.appendChild(el('p',null,'历史类比：'));o.analogs.forEach(a=>{const bx=el('div','box');if(typeof a==='string'){para(bx,a)}else{bx.appendChild(el('b',null,txt(a.case)));para(bx,a.then?'当时：'+txt(a.then):'');para(bx,a.derived?'长出来的：'+txt(a.derived):'')}x.appendChild(bx)})}
 if(o.direct||(o.steps&&o.steps.length)||o.capital_usd!=null||o.action){
  x=sec(b,'直接玩法（自己下场）');para(x,o.direct);
  if(o.steps&&o.steps.length){x.appendChild(el('p',null,'步骤：'));const ol=el('ol');o.steps.forEach(t=>ol.appendChild(el('li',null,txt(t))));x.appendChild(ol)}
  kv(x,[['要多少本金',money(o.capital_usd)],['花多少时间',o.time_cost],['截止',o.deadline],['最多赚',o.max_reward],['最坏亏',money(o.worst_loss_usd)],['最坏情况',o.worst_case],['违规风险',o.tos_risk],['现在该做',o.action]])}
 if(o.second_layer&&o.second_layer.length){x=sec(b,'二层玩法（卖铲子）');o.second_layer.forEach(l=>{const bx=el('div','box');if(typeof l==='string'){para(bx,l)}else{bx.appendChild(el('b',null,txt(l.idea)));kv(bx,[['怎么做',l.how],['钱从哪来',l.money_from],['适不适合你',l.fit],['受众从哪来',l.reach],['多快能做出',l.speed],['需求证据',l.evidence],['已有竞品',l.competitors],['护城河',l.moat],['中英时间差',labeled(l.lang_gap,LG)],['X 证据',labeled(l.x_evidence,XE)]])}x.appendChild(bx)})}
 if(o.risks&&o.risks.length){x=sec(b,'风险');list(x,o.risks)}
 if(o.unknowns&&o.unknowns.length){x=sec(b,'还不知道的（缺什么证据）');o.unknowns.forEach(u=>{const bx=el('div','box');if(typeof u==='string'){para(bx,u)}else{bx.appendChild(el('b',null,txt(u.what)));kv(bx,[['去哪查',u.where],['怎么查',u.how]])}x.appendChild(bx)})}
 if(o.missing){x=sec(b,'还缺');para(x,o.missing)}
 if(o.questions&&o.questions.length){x=sec(b,'问你的问题');list(x,o.questions)}
 if(o.stop_if||o.next_check){x=sec(b,'什么时候停 / 再查');kv(x,[['看到这个就停',o.stop_if],['下次查',o.next_check]])}
 if(o.sources&&o.sources.length){x=sec(b,'出处');const u=el('ul');o.sources.forEach(sv=>{const li=el('li');if(typeof sv==='string')link(li,sv,/^https?:/.test(sv)?sv:null);else link(li,sv.label,sv.url);u.appendChild(li)});x.appendChild(u)}
 return d}

function mechCard(m){
 const d=el('details','card');d.dataset.nv=m.novelty||'';d.dataset.pr=m.primitive||'';d.dataset.src=m.src;d.dataset.dt=m.date;d.dataset.txt=JSON.stringify(m).toLowerCase();
 const s=el('summary');const mt=el('div','meta');
 mt.appendChild(el('span','tag',m.date.slice(5)));mt.appendChild(el('span','tag src-'+m.src,SRC_NAME[m.src]||m.src));
 if(m.novelty)mt.appendChild(el('span','tag '+(String(m.novelty).includes('新')?'lv-想一想':''),m.novelty));
 if(m.primitive)mt.appendChild(el('span','tag',m.primitive));if(m.school){const t=el('span','tag');t.appendChild(codes(m.school));mt.appendChild(t)}
 s.appendChild(mt);s.appendChild(el('div','ttl',m.name));d.appendChild(s);
 const b=el('div','body');kv(b,[['触发',m.trigger],['流派',m.school,true],['钱从哪来',m.money_from],['成立条件',m.condition],['该动的信号',m.signal],['什么时候失效',m.dies_when],['能站的位置',m.positions],['来源',m.source]]);
 if(m.url){const p=el('p');link(p,'原文',m.url);b.appendChild(p)}
 d.appendChild(b);return d}

function stackTables(c){c.querySelectorAll('table').forEach(t=>{const hs=[...t.querySelectorAll('thead th')].map(h=>h.textContent);if(!hs.length)return;t.classList.add('stack');t.querySelectorAll('tbody tr').forEach(r=>[...r.children].forEach((x,i)=>x.dataset.h=hs[i]||''))})}
function htmlTab(id,html){const c=$(id);c.innerHTML=html||'<p class="warn">（这部分没生成出来）</p>';c.querySelectorAll('a[href^="http"]').forEach(a=>{a.target='_blank';a.rel='noopener'});stackTables(c);return c}
// 二层现场（12-09）：正文主要是列表，按表格行、列表项、段落一起筛
function blockFilter(input,c,counter){const items=[...c.querySelectorAll('tbody tr, li, p:not(.md-src)')].filter(x=>!x.parentElement.closest('li'));const f=()=>{const q=input.value.trim().toLowerCase();let n=0;items.forEach(r=>{const ok=!q||r.textContent.toLowerCase().includes(q);r.classList.toggle('hidden',!ok);if(ok)n++});c.querySelectorAll('.tbl').forEach(s=>s.classList.toggle('hidden',!!q&&!s.querySelector('tbody tr:not(.hidden)')));counter.textContent=q?('匹配 '+n+' 条'):('共 '+items.length+' 条')};input.oninput=f;f()}
function rowFilter(input,c,counter){const rows=[...c.querySelectorAll('tbody tr')];const f=()=>{const q=input.value.trim().toLowerCase();let n=0;rows.forEach(r=>{const ok=!q||r.textContent.toLowerCase().includes(q);r.classList.toggle('hidden',!ok);if(ok)n++});c.querySelectorAll('.tbl').forEach(s=>s.classList.toggle('hidden',!!q&&!s.querySelector('tbody tr:not(.hidden)')));counter.textContent=q?('匹配 '+n+' 行'):('共 '+rows.length+' 行')};input.oninput=f;f()}
const fill=(sel,vals)=>[...new Set(vals)].filter(Boolean).sort().forEach(v=>sel.appendChild(el('option',null,v)));

fetch('data.json?v='+(document.body.dataset.v||Date.now()),{cache:'no-cache'}).then(r=>{if(!r.ok)throw new Error('HTTP '+r.status);return r.json()}).then(D=>{
 LEG=D.legend||{};
 const LV=['动手','想一想','盯'],SR=['Opus','Neon','Carbon'];
 const O=D.opps.slice().sort((a,b)=>b.date.localeCompare(a.date)||SR.indexOf(a.src)-SR.indexOf(b.src)||LV.indexOf(a.level)-LV.indexOf(b.level));
 const cnt=f=>O.filter(f).length;
 const days=D.days;
 $('#sub').textContent='每日监测 '+days[days.length-1].date+' 至 '+days[0].date+'，共 '+days.length+' 天；'+O.length+' 张机会卡、'+D.mechs.length+' 条机制观察 · 重建于 '+D.built;
 [[cnt(o=>o.src==='Opus'),'张 Opus 卡（已按口径筛过）'],[cnt(o=>o.src!=='Opus'),'张 agy 头脑风暴卡'],[cnt(o=>o.level==='动手'),'张「动手」'],[cnt(o=>o.level==='想一想'),'张「想一想」'],[cnt(o=>o.level==='盯'),'张「盯」'],[D.mechs.length,'条机制观察']].forEach(([n,l])=>{const s=el('div','stat');s.appendChild(el('div','n',String(n)));s.appendChild(el('div','l',l));$('#stats').appendChild(s)});
 fill($('#ty'),O.map(o=>o.type));
 days.forEach(d=>$('#dt').appendChild(el('option',null,d.date)));
 const L=$('#oppList');O.forEach(o=>L.appendChild(oppCard(o)));
 const f1=()=>{const q=$('#q1').value.trim().toLowerCase(),lv=$('#lv').value,ty=$('#ty').value,dt=$('#dt').value,sr=$('#sr').value;let n=0;
  L.querySelectorAll('details.card').forEach(d=>{const ok=(!q||d.dataset.txt.includes(q))&&(!lv||d.dataset.lv===lv)&&(!ty||d.dataset.ty===ty)&&(!dt||d.dataset.dt===dt)&&(!sr||(sr==='agy'?d.dataset.src!=='Opus':d.dataset.src===sr));d.classList.toggle('hidden',!ok);if(ok)n++});
  $('#c1').textContent='显示 '+n+' / '+O.length;$('#none1').classList.toggle('hidden',n>0)};
 ['#q1','#lv','#ty','#dt','#sr'].forEach(s=>$(s).oninput=f1);f1();
 let opened=false;$('#openall').onclick=()=>{opened=!opened;L.querySelectorAll('details.card:not(.hidden)').forEach(d=>d.open=opened);$('#openall').textContent=opened?'全部收起':'全部展开'};
 // 撤下的旧卡
 const R=D.retired||[];
 if(R.length){const det=$('#retired');det.classList.remove('hidden');det.querySelector('summary').textContent='按历次反馈撤下的旧卡（'+R.length+' 张，点开看名字和理由）';const u=el('ul');R.forEach(r=>{const li=el('li');li.appendChild(el('span',null,r.date.slice(5)+' ['+(r.level||'')+'] '+r.name+' — '));li.appendChild(el('span','why',r.reason));u.appendChild(li)});det.appendChild(u)}
 // 每天小结
 const DL=$('#dayList');days.forEach(d=>{const x=el('div','day');x.dataset.dt=d.date;
  const c=d.cnt||{};const parts=LV.filter(k=>c[k]).map(k=>k+' '+c[k]);
  x.appendChild(el('div','d',d.date+'　Opus 卡 '+(d.n_opp||0)+' 张'+(parts.length?'（'+parts.join('、')+'）':'')+' · 机制 '+d.n_mech+' 条'+(d.n_retired?' · 撤下 '+d.n_retired:'')));
  x.appendChild(el('div',null,d.summary||'（当天没写小结）'));
  (d.bs||[]).forEach(b=>{const p=el('div','bs');p.appendChild(el('b',null,SRC_NAME[b.src]+' '+b.n+' 张：'));p.appendChild(document.createTextNode(b.summary||''));x.appendChild(p)});
  x.onclick=()=>goDay(d.date);DL.appendChild(x)});
 // 机制观察
 const M=D.mechs.slice().sort((a,b)=>b.date.localeCompare(a.date)||SR.indexOf(a.src)-SR.indexOf(b.src));
 fill($('#nv'),M.map(m=>m.novelty));fill($('#pr'),M.flatMap(m=>String(m.primitive||'').split(/[；;、+，,/]\s*/).map(s=>s.trim())));
 const ML=$('#mechList');M.forEach(m=>ML.appendChild(mechCard(m)));
 const f2=()=>{const q=$('#q2').value.trim().toLowerCase(),nv=$('#nv').value,pr=$('#pr').value,sr=$('#sr2').value;let n=0;ML.querySelectorAll('details').forEach(d=>{const ok=(!q||d.dataset.txt.includes(q))&&(!nv||d.dataset.nv===nv)&&(!pr||d.dataset.pr.includes(pr))&&(!sr||(sr==='agy'?d.dataset.src!=='Opus':d.dataset.src===sr));d.classList.toggle('hidden',!ok);if(ok)n++});$('#c2').textContent='显示 '+n+' / '+M.length};
 ['#q2','#nv','#pr','#sr2'].forEach(s=>$(s).oninput=f2);f2();
 // 文档类标签
 const docs=D.docs||{};
 htmlTab('#mapHtml',docs.method_html);
 htmlTab('#filterHtml',docs.filter_html);
 rowFilter($('#q3'),htmlTab('#schoolsHtml',docs.schools_html),$('#c3'));
 rowFilter($('#q4'),htmlTab('#playsHtml',docs.plays_html),$('#c4'));
 rowFilter($('#q5'),htmlTab('#casesHtml',docs.cases_html),$('#c5'));
 rowFilter($('#q6'),htmlTab('#patternsHtml',docs.patterns_html),$('#c6'));
 blockFilter($('#q7'),htmlTab('#liveHtml',docs.live_html),$('#c7'));
 srcTab(D.sources);
 route();
}).catch(e=>{$('#sub').textContent='数据加载失败：'+e.message});

// 信源（2026-12-07）：source_discovery.py 的早提榜、候选账号、群链接
function srcTab(S){
 const B=$('#srcBody'),ST=$('#srcStats');
 if(!S){B.appendChild(el('p','count','还没有信源数据：等下一次每日监测跑完 source_discovery.py。'));return}
 const st=S.stats||{};
 [[st.processed_days_total,'天历史推文'],[(S.callers||[]).length,'个早说中的账号'],[st.mutual_pairs_count,'对互相互动'],[(S.candidates||[]).length,'个候选新账号'],[(S.links||[]).length,'条群链接']].forEach(([n,l])=>{const s=el('div','stat');s.appendChild(el('div','n',String(n==null?'-':n)));s.appendChild(el('div','l',l));ST.appendChild(s)});
 B.appendChild(el('p','count','数据日期 '+(S.date||'')+' · 只算卡片出现前 '+(st.max_lead_hours||168)+' 小时内的提及'));
 const a=(h,t)=>{const x=el('a',null,t);x.href=h;x.target='_blank';x.rel='noopener';return x};
 const acct=n=>a('https://x.com/'+n,'@'+n);
 // 早提榜
 B.appendChild(el('h3',null,'谁比雷达早说中'));
 (S.callers||[]).forEach((c,i)=>{const d=el('details','card');const sm=el('summary');
  const m=el('div','meta');
  m.appendChild(el('span','tag','#'+(i+1)));
  m.appendChild(el('span','tag'+(c.in_catchers?'':' lv-想一想'),c.in_catchers?('名单内·'+(c.catcher_tier||'')):'名单外'));
  if(c.tier1_hits)m.appendChild(el('span','tag lv-动手','动手档 '+c.tier1_hits));
  if(c.low_confidence)m.appendChild(el('span','tag lv-盯','低置信·只中 1 次'));
  sm.appendChild(m);
  const t=el('div','ttl');t.appendChild(acct(c.author));t.appendChild(document.createTextNode('　'+c.score+' 分 · 说中 '+c.hits+' 次 · 平均提前 '+c.avg_lead_hours+' 小时'));sm.appendChild(t);
  const e0=(c.evidences||[])[0];if(e0)sm.appendChild(el('div','one','最早说中：'+(e0.opp_headline||e0.opp_name)+'（提前 '+e0.lead_hours+' 小时）'));
  d.appendChild(sm);const b=el('div','body');
  const s1=sec(b,'证据推文');(c.evidences||[]).forEach(e=>{const x=el('div','box');const h=el('b');h.appendChild(document.createTextNode((e.opp_day||'')+' ['+(e.opp_level||'')+'] '+(e.opp_headline||'')+' · 提前 '+e.lead_hours+' 小时 · '));h.appendChild(a(e.tweet_url,'原帖'));x.appendChild(h);x.appendChild(el('div','small',(e.tweet_excerpt||'')+'…'));x.appendChild(el('div','small','命中词：'+(e.matched_keywords||[]).join('、')));s1.appendChild(x)});
  if((c.top_peers||[]).length){const s2=sec(b,'常互动的人');const p=el('p');c.top_peers.forEach((q,j)=>{if(j)p.appendChild(document.createTextNode('、'));p.appendChild(acct(q.peer));p.appendChild(document.createTextNode(q.mutual?'（互相）':'（单向）'))});s2.appendChild(p)}
  d.appendChild(b);B.appendChild(d)});
 // 候选新账号
 if((S.candidates||[]).length){B.appendChild(el('h3',null,'候选新账号（不在名单里，但被 2 个以上早说中的人互动）'));
  const u=el('ul');S.candidates.forEach(c=>{const li=el('li');li.appendChild(acct(c.author));li.appendChild(document.createTextNode('　被 '+c.interactor_count+' 人互动（'+(c.high_score_interactors||[]).slice(0,5).map(x=>'@'+x).join('、')+'）'+(c.early_hits?(' · 自己也说中 '+c.early_hits+' 次'):'')));u.appendChild(li)});B.appendChild(u);
  B.appendChild(el('p','count','要不要加进名单由你决定：名单在 crypto-meta-history/data/catchers.json。'))}
 // 群链接
 B.appendChild(el('h3',null,'帖子里出现的群'));
 if(!(S.links||[]).length)B.appendChild(el('p','count','没有。'));
 (S.links||[]).slice().sort((x,y)=>(y.from_high_score?1:0)-(x.from_high_score?1:0)||(y.count||0)-(x.count||0)).forEach(g=>{const x=el('div','box');const h=el('b');
  if(g.scam_risk)h.appendChild(el('span','tag lv-想一想','疑似钓鱼 '));
  if(g.status!=='未展开')h.appendChild(a(g.url,g.url));else h.appendChild(document.createTextNode(g.url+'（短链没展开）'));
  h.appendChild(document.createTextNode('　出现 '+g.count+' 次 · '+(g.first_seen_day||'')+' 至 '+(g.last_seen_day||'')+(g.from_high_score?' · 早说中的人发过':'')));x.appendChild(h);
  if(g.scam_risk&&(g.scam_reasons||[]).length)x.appendChild(el('div','note','风险：'+g.scam_reasons.join('；')));
  (g.mentions||[]).forEach(mn=>{const r=el('div','small');r.appendChild(acct(mn.author));r.appendChild(document.createTextNode(' '+(mn.day||'')+' '));r.appendChild(a(mn.tweet_url,'原帖'));r.appendChild(document.createTextNode('：'+(mn.excerpt||'')));x.appendChild(r)});
  B.appendChild(x)});
 if((S.mentions||[]).length){const det=el('details','retired');det.appendChild(el('summary',null,'只写了「进群/TG群」但没附链接的帖子（'+S.mentions.length+' 条）'));const u=el('ul');S.mentions.forEach(mn=>{const li=el('li');li.appendChild(acct(mn.author));li.appendChild(document.createTextNode(' '+(mn.day||'')+' '));li.appendChild(a(mn.tweet_url,'原帖'));li.appendChild(document.createTextNode('：'+(mn.excerpt||'')));u.appendChild(li)});det.appendChild(u);B.appendChild(det)}
}

function goDay(day){show('opps',true);$('#dt').value=day;$('#dt').oninput();history.replaceState(null,'','#day/'+day);window.scrollTo(0,0)}
function route(){const h=decodeURIComponent(location.hash.slice(1));const m=h.match(/^day\/(\d{4}-\d{2}-\d{2})$/);if(m)goDay(m[1]);else show(h||'opps',!h)}
window.addEventListener('hashchange',route);
// 时间线标签里的两张图
document.querySelectorAll('.subnav .btn').forEach(b=>b.onclick=()=>{document.querySelectorAll('.subnav .btn').forEach(x=>x.classList.toggle('on',x===b));document.querySelectorAll('.tl').forEach(x=>x.classList.toggle('hidden',x.id!==b.dataset.s))});
})();
