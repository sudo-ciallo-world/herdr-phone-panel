/* 玩法图谱（原 artifact E7e8，2026-11-15 并入总页面） */
(function(){
const SEC=document.getElementById("sec-plays");if(!SEC)return;
const G = {
  "发行与代币标准":"--s1", "积分与准入激励":"--s2", "行为奖励":"--s3",
  "社交与内容":"--s4", "发射台与费用分成":"--s5", "支付与市场部署":"--s6", "其他":"--s0"
};
// [名称, 类, 起源, 能参与/爆发, 能参与类型, 峰值(日期或[月初,月末]), 峰值数据, 说明, 是否近两年]
const M = [
 ["流动性挖矿","积分与准入激励","2019-07-11","2020-06-15","爆发","2020-08-14","Compound 锁仓量","Synthetix 给 LP 发 SNX；COMP 分发引爆 DeFi Summer",0],
 ["DePIN 覆盖","其他","2019-07-29",null,"","2021-11-07","锚定 HNT","Helium 白皮书",0],
 ["Play-to-Earn","行为奖励","2019-12-19","2019-12-19","能参与","2021-08-06","一手活跃","Axie Infinity",0],
 ["YAM 食物币","积分与准入激励","2020-08-11",null,"",null,"","rebase + 公平挖矿，2 天崩；峰值无数据",0],
 ["Move-to-Earn","行为奖励","2021-10-30","2021-12-26","能参与（约）",["2022-05-01","2022-05-31"],"一手活跃","STEPN",0],
 ["积分空投","积分与准入激励","2022-10-19",null,"","2023-03-02","一手成交","Blur 积分；Blast 等是后续迁移",0],
 ["Ordinals","发行与代币标准","2023-01-20","2023-01-20","能参与",["2023-05-01","2023-05-31"],"一手铭刻量","Casey Rodarmor 发布 ord",0],
 ["BRC-20","发行与代币标准","2023-03-08","2023-05-10","爆发","2023-12-06","锚定 ORDI","domo 规范 + ORDI 部署",0],
 ["再质押","积分与准入激励","2023-06-14",null,"","2024-06-06","一手 TVL","EigenLayer",0],
 ["Ethscriptions","发行与代币标准","2023-06-23",null,"",["2024-01-01","2024-01-31"],"一手铭刻量","Tom Lehman",0],
 ["friend.tech","社交与内容","2023-08-10","2023-08-11","能参与","2023-08-21","一手费用","Base 上的社交 Key 曲线",0],
 ["Runes","发行与代币标准","2023-09-25","2024-04-20","能参与","2024-04-26","一手交易","Casey 博客提出，减半当天上线",0],
 ["EVM 链铭文","发行与代币标准",null,"2023-11-16","爆发",["2023-12-01","2023-12-31"],"一手铭刻量","多链匿名部署，起源未知",0],
 ["tap-to-earn","行为奖励","2023-11-25","2023-11-28","爆发","2024-06-02","锚定 NOT","Notcoin → Hamster",0],
 ["ERC-404","发行与代币标准","2024-02-02",null,"","2024-02-09","锚定 PANDORA","Pandora",0],
 ["four.meme","发射台与费用分成","2024-07-03","2024-07-03","能参与","2025-03-21","一手发币量","BNB 链发射台，中文 meme 迁移",0],
 ["预测市场","其他",null,null,"","2024-11-06","一手成交","Polymarket 大选期",0],
 ["AI Agent 代币","发射台与费用分成",null,"2024-11-11","爆发","2025-01-02","一手发币量","ai16z / Virtuals / GOAT",0],
 ["Solana 发射台","发射台与费用分成",null,null,"","2025-01-24","一手费用","pump.fun，起源日未核",0],
 ["Zora 内容币","社交与内容","2025-01-23","2025-02-20","能参与","2025-02-21","一手费用","内容即代币，创作者分交易费",1],
 ["InfoFi 发帖积分","社交与内容",null,null,"","2025-02-21","锚定 KAITO","Kaito Yaps",0],
 ["Virtuals Genesis","积分与准入激励",null,"2025-04-17","能参与","2025-05-08","锚定 VIRTUAL","贡献积分配售新 Agent 代币",1],
 ["Alpha 积分","积分与准入激励","2025-04-25",null,"","2025-10-09","平台费用","Binance Alpha 积分门槛与消耗",1],
 ["HIP-3 永续部署","支付与市场部署","2025-05-01","2025-10-13","能参与","2026-03-23","Trade[XYZ] 费用","质押 HYPE 无许可部署永续",1],
 ["x402 按次付费","支付与市场部署","2025-05-06","2025-05-06","能参与","2025-11-03","转引 Dune","HTTP 402 收稳定币",1],
 ["pump 创作者分成","发射台与费用分成","2025-05-08","2025-05-13","能参与","2025-08-13","平台费用","发币人按交易量分成",1],
 ["Uniswap CCA","发行与代币标准","2025-07-09",null,"",null,"","连续清算拍卖；Dune 数据不连续，峰值未知",1],
 ["pump 返现币","发射台与费用分成","2026-02-17","2026-02-17","能参与","2026-08-22","锚定 PUMP","费用返还给交易者/持有人",1],
 ["ERC-8183 托管","支付与市场部署","2026-03-04",null,"",null,"","Agent 任务托管；只有模板和测试网",1]
];
// [组, 中位(起源→峰值), [名称, 类, 起源→峰值, 能参与→峰值, 锚定]]
const W = [
 ["2019–21",400,[["流动性挖矿","积分与准入激励",400,null,0],["Play-to-Earn","行为奖励",596,596,0],["Move-to-Earn","行为奖励",[183,213],[121,161],0],["DePIN 覆盖","其他",832,null,1]]],
 ["2022–23",134,[["friend.tech","社交与内容",11,10,0],["Ordinals","发行与代币标准",[101,131],[101,131],0],["积分空投","积分与准入激励",134,null,0],["tap-to-earn","行为奖励",190,null,1],["Ethscriptions","发行与代币标准",[192,222],null,0],["Runes","发行与代币标准",214,6,0],["BRC-20","发行与代币标准",273,null,1],["再质押","积分与准入激励",358,null,0]]],
 ["2024",[162,177],[["ERC-404","发行与代币标准",7,null,1],["AI Agent 代币","发射台与费用分成",[63,93],null,0],["four.meme","发射台与费用分成",261,261,0]]],
 ["2025–26",132,[["Virtuals Genesis","积分与准入激励",[21,36],21,1],["Zora 内容币","社交与内容",29,[0,1],0],["pump 创作者分成","发射台与费用分成",97,92,0],["Alpha 积分","积分与准入激励",167,null,0],["x402 按次付费","支付与市场部署",181,181,1],["pump 返现币","发射台与费用分成",186,186,1],["HIP-3 永续部署","支付与市场部署",326,161,0]]]
];
const FAMS = [
 ["发行与代币标准","Ordinals、BRC-20、Ethscriptions、Runes、EVM 铭文、ERC-404、Uniswap CCA","把新数据格式或新拍卖方式变成可发行的资产。原创标准慢热（BRC-20 起源到峰值 273 天），换链复制快（ERC-404 7 天）。中文冲量圈最强的一类。","起源→峰值 7–273 天"],
 ["积分与准入激励","流动性挖矿、YAM、积分空投、再质押、Binance Alpha 积分、Virtuals Genesis","用未来分配或资格换资金和交易量。近两年从链上协议转到交易所和平台自己办，规则写在 FAQ 里。","起源→峰值 21–400 天"],
 ["行为奖励","P2E、M2E、tap-to-earn","把劳动或动作变成代币。拉人头强，新增一停就到顶。近两年没有新成员。","起源→峰值 183–596 天"],
 ["社交与内容","friend.tech、InfoFi、Zora 内容币","把关注度、发帖、内容变成收益。到顶最快：friend.tech 能参与 10 天、Zora 当天。","能参与→峰值 0–10 天"],
 ["发射台与费用分成","Solana 发射台、four.meme、AI Agent 代币、pump 创作者分成、pump 返现币","先是降低发币门槛，现在改成分发射台的手续费。每次换链、换题材、改分成规则都是一轮新窗口。","能参与→峰值 92–261 天"],
 ["支付与市场部署","HIP-3、x402、ERC-8183","2025 年后的新方向：按次付费、无许可开市场、Agent 结算。机会多在给这些基础设施做工具和推广。","能参与→峰值 161–181 天"],
 ["其他","NFT PFP、DePIN、预测市场","持有即身份、硬件挖矿、事件下注。数据零散，周期长。",""]
];
const css = n => getComputedStyle(SEC).getPropertyValue(n).trim();
const NS="http://www.w3.org/2000/svg";
const el=(t,a,p)=>{const e=document.createElementNS(NS,t);for(const k in a)e.setAttribute(k,a[k]);p&&p.appendChild(e);return e};
const tip=document.getElementById("plays-tip");
function bindTip(node,html){
  node.setAttribute("tabindex","0");
  const show=e=>{tip.innerHTML=html;tip.classList.add("on");move(e)};
  const move=e=>{const r=node.getBoundingClientRect();const x=e&&e.clientX!=null?e.clientX:r.left+r.width/2;const y=e&&e.clientY!=null?e.clientY:r.top;
    tip.style.left=Math.max(8,Math.min(x+14,innerWidth-316))+"px";tip.style.top=(y+16)+"px"};
  node.addEventListener("mouseenter",show);node.addEventListener("mousemove",move);
  node.addEventListener("mouseleave",()=>tip.classList.remove("on"));
  node.addEventListener("focus",()=>show());node.addEventListener("blur",()=>tip.classList.remove("on"));
}
const d=s=>s?new Date(s+"T00:00:00Z").getTime():null;
const days=(a,b)=>Math.round((d(b)-d(a))/864e5);
const fmtR=v=>Array.isArray(v)?(v[0]===v[1]?v[0]:v[0]+"–"+v[1]):v;

function gantt(){
  const svg=document.getElementById("gantt");svg.innerHTML="";
  const L=150,R=20,T=28,RH=22,Wd=900,H=T+M.length*RH+14;
  svg.setAttribute("viewBox",`0 0 ${Wd} ${H}`);
  const x0=d("2019-06-01"),x1=d("2026-12-31"),now=d("2026-11-10");
  const X=t=>L+(t-x0)/(x1-x0)*(Wd-L-R);
  const ink=css("--ink"),mut=css("--muted"),rule=css("--rule"),surf=css("--surface");
  const recentX=X(d("2025-01-01"));
  el("rect",{x:recentX,y:T-6,width:Wd-R-recentX,height:H-T,fill:css("--accent-soft"),"fill-opacity":.6},svg);
  for(let y=2020;y<=2026;y++){const xx=X(d(y+"-01-01"));
    el("line",{x1:xx,x2:xx,y1:T-6,y2:H-8,stroke:rule,"stroke-width":1},svg);
    const t=el("text",{x:xx,y:T-12,"text-anchor":"middle","font-size":11,fill:mut,"font-family":css("--f-data")},svg);t.textContent=y;}
  M.forEach((m,i)=>{
    const [name,grp,o,l,lt,pk,px,desc,recent]=m;const c=css(G[grp]);const y=T+i*RH+RH/2;
    const lab=el("text",{x:L-10,y:y+4,"text-anchor":"end","font-size":12.5,fill:ink,"font-family":css("--f-body")},svg);lab.textContent=name+(recent?" ★":"");
    const g=el("g",{},svg);
    const pS=pk?(Array.isArray(pk)?d(pk[0]):d(pk)):null, pE=pk?(Array.isArray(pk)?d(pk[1]):d(pk)):null;
    const pMid=pk?(pS+pE)/2:null;
    if(o&&l&&d(l)>d(o)) el("rect",{x:X(d(o)),y:y-4.5,width:Math.max(2,X(d(l))-X(d(o))),height:9,rx:2,fill:c,"fill-opacity":.28},g);
    if(o&&!l&&pk) el("rect",{x:X(d(o)),y:y-4.5,width:Math.max(2,X(pMid)-X(d(o))),height:9,rx:2,fill:c,"fill-opacity":.28},g);
    if(l&&pk) el("rect",{x:X(d(l)),y:y-4.5,width:Math.max(3,X(pMid)-X(d(l))),height:9,rx:2,fill:c},g);
    if(!pk){const s=l?d(l):(o?d(o):null);if(s) el("line",{x1:X(s),x2:X(now),y1:y,y2:y,stroke:c,"stroke-width":2,"stroke-dasharray":"3 4"},g);}
    if(o) el("circle",{cx:X(d(o)),cy:y,r:4.5,fill:surf,stroke:c,"stroke-width":2},g);
    if(pk){
      if(Array.isArray(pk)){const a=X(pS),b=X(pE);
        el("path",{d:`M${a} ${y-7}V${y+7}M${b} ${y-7}V${y+7}M${a} ${y}H${b}`,stroke:ink,"stroke-width":2,fill:"none"},g);}
      else el("rect",{x:X(pS)-1.5,y:y-8,width:3,height:16,rx:1,fill:ink},g);
    }
    el("rect",{x:L,y:y-RH/2,width:Wd-L-R,height:RH,fill:"transparent"},g);
    const pkTxt=pk?(Array.isArray(pk)?pk[0].slice(0,7)+" 月内":pk):"未知";
    let h=`<b>${name}</b>${desc}<br>起源：${o||"未知"}<br>${lt||"能参与/爆发"}：${l||"未定位"}<br>峰值：${pkTxt}${px?"（"+px+"）":""}`;
    if(o&&pk&&!Array.isArray(pk)) h+=`<br>起源→峰值 ${days(o,pk)} 天`;
    if(l&&pk&&!Array.isArray(pk)) h+=`<br>${lt.replace("（约）","")}→峰值 ${days(l,pk)} 天`;
    bindTip(g,h);
  });
  const nx=X(now);el("line",{x1:nx,x2:nx,y1:T-6,y2:H-8,stroke:css("--accent"),"stroke-width":1.5,"stroke-dasharray":"2 3"},svg);
  const nt=el("text",{x:nx-4,y:H-2,"text-anchor":"end","font-size":11,fill:css("--accent"),"font-family":css("--f-data")},svg);nt.textContent="今天";
  const rt=el("text",{x:recentX+4,y:H-2,"font-size":11,fill:mut,"font-family":css("--f-data")},svg);rt.textContent="近两年";
}
function dots(){
  const svg=document.getElementById("dots");svg.innerHTML="";
  const L=150,R=50,T=26,RH=22,GH=24,Wd=900,MAX=850;
  let rows=0;W.forEach(g=>rows+=g[2].length);
  const H=T+rows*RH+W.length*GH+8;
  svg.setAttribute("viewBox",`0 0 ${Wd} ${H}`);
  const X=v=>L+v/MAX*(Wd-L-R);
  const ink=css("--ink"),mut=css("--muted"),rule=css("--rule"),surf=css("--surface"),acc=css("--accent");
  [0,100,200,300,400,500,600,700,800].forEach(v=>{const xx=X(v);
    el("line",{x1:xx,x2:xx,y1:T-6,y2:H-4,stroke:rule,"stroke-width":1},svg);
    const t=el("text",{x:xx,y:T-12,"text-anchor":"middle","font-size":11,fill:mut,"font-family":css("--f-data")},svg);t.textContent=v+(v===800?" 天":"");});
  let y=T;
  W.forEach(([grp,med,items])=>{
    const gy=y;
    const gt=el("text",{x:8,y:gy+GH/2+4,"font-size":12,"font-weight":700,fill:mut,"font-family":css("--f-data")},svg);gt.textContent=grp;
    const mv=Array.isArray(med)?(med[0]+med[1])/2:med;
    const top=gy+4,bot=gy+GH+items.length*RH;
    el("line",{x1:X(mv),x2:X(mv),y1:top,y2:bot,stroke:acc,"stroke-width":1.5,"stroke-dasharray":"4 3"},svg);
    const mt=el("text",{x:X(mv)+5,y:gy+GH/2+4,"font-size":11,fill:acc,"font-family":css("--f-data")},svg);mt.textContent="中位 "+fmtR(med);
    y+=GH;
    items.forEach(([n,f,op,lp,anc])=>{
      const cy=y+RH/2;const c=css(G[f]);
      const lab=el("text",{x:L-10,y:cy+4,"text-anchor":"end","font-size":12.5,fill:ink,"font-family":css("--f-body")},svg);lab.textContent=n+(anc?" ⚓":"");
      const g=el("g",{},svg);
      const mark=(v,shape)=>{
        if(v==null)return;
        if(Array.isArray(v)&&v[1]-v[0]>2) el("rect",{x:X(v[0]),y:cy-2,width:X(v[1])-X(v[0]),height:4,rx:2,fill:c,"fill-opacity":.5},g);
        const xv=X(Array.isArray(v)?(v[0]+v[1])/2:v);
        if(shape==="c") el("circle",{cx:xv,cy,r:5.5,fill:surf,stroke:c,"stroke-width":2.2},g);
        else el("rect",{x:xv-5,y:cy-5,width:10,height:10,rx:1.5,fill:c,stroke:surf,"stroke-width":1.5},g);
      };
      const ov=Array.isArray(op)?op[1]:op, lv=lp==null?null:(Array.isArray(lp)?lp[1]:lp);
      if(lv!=null) el("line",{x1:X(Math.min(ov,lv)),x2:X(Math.max(ov,lv)),y1:cy,y2:cy,stroke:c,"stroke-width":1.5,"stroke-opacity":.35},g);
      mark(op,"c");mark(lp,"s");
      const vt=el("text",{x:X(Math.max(ov,lv??0))+11,y:cy+4,"font-size":11.5,fill:ink,"font-family":css("--f-data")},g);
      vt.textContent=fmtR(op)+(lp!=null?" / "+fmtR(lp):"");
      el("rect",{x:L,y:y,width:Wd-L-R,height:RH,fill:"transparent"},g);
      bindTip(g,`<b>${n}</b>${f}${anc?" · 用锚定币数据":""}<br>起源→峰值 ${fmtR(op)} 天<br>能参与→峰值 ${lp==null?"未知":fmtR(lp)+" 天"}`);
      y+=RH;
    });
  });
}
function legend(){
  const lg=document.getElementById("legend");lg.textContent="";
  Object.keys(G).forEach(f=>{const s=document.createElement("span");const i=document.createElement("i");i.className="sw";
    i.style.background=`var(${G[f]})`;s.append(i,f);lg.appendChild(s)});
  const fam=document.getElementById("fam");fam.textContent="";
  FAMS.forEach(([n,mem,pat,w])=>{const c=document.createElement("div");c.className="famc";c.style.setProperty("--c",`var(${G[n]})`);
    c.innerHTML=`<h3>${n}</h3><div class="members">${mem}</div><p class="pat">${pat}</p>${w?`<span class="w">${w}</span>`:""}`;fam.appendChild(c)});
}
function draw(){gantt();dots()}
legend();draw();
document.fonts&&document.fonts.ready.then(draw);
matchMedia("(prefers-color-scheme: dark)").addEventListener("change",draw);
new MutationObserver(draw).observe(document.documentElement,{attributes:true,attributeFilter:["data-theme"]});
})();

/* 时间差档案（原 artifact FoDiHMc9，2026-11-15 并入总页面） */
(function(){
  var SEC=document.getElementById('sec-timing'); if(!SEC) return;
  SEC.querySelectorAll('[data-w]').forEach(function(e){ e.style.width=e.getAttribute('data-w')+'%'; });
  var btns=SEC.querySelectorAll('button.f'), rows=SEC.querySelectorAll('#cases tbody tr');
  btns.forEach(function(b){b.addEventListener('click',function(){
    btns.forEach(function(x){x.classList.toggle('on',x===b)});
    var f=b.getAttribute('data-f');
    rows.forEach(function(r){r.hidden=!(f==='all'||r.getAttribute('data-g')===f)});
  })});
  var tip=document.getElementById('timing-tip');
  function show(ev,el){tip.textContent=el.getAttribute('data-tip');tip.hidden=false;
    var r=el.getBoundingClientRect();var x=(ev&&ev.clientX)||r.left, y=(ev&&ev.clientY)||r.top;
    tip.style.left=Math.max(8,Math.min(x+12,window.innerWidth-330))+'px';tip.style.top=(y+14)+'px';}
  SEC.querySelectorAll('circle.dot').forEach(function(c){
    c.addEventListener('mousemove',function(e){show(e,c)});
    c.addEventListener('focus',function(){show(null,c)});
    c.addEventListener('mouseleave',function(){tip.hidden=true});
    c.addEventListener('blur',function(){tip.hidden=true});
  });
})();
