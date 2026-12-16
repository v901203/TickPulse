'use strict';
const byId = id => document.getElementById(id);
const money = n => (n/1e8).toLocaleString('zh-TW',{maximumFractionDigits:2});
const pct = n => n.toFixed(2)+'%';
const change = n => (n>0?'+':'')+n.toFixed(2)+' 個百分點';
const dayLabel = day => day.slice(0,4)+'/'+day.slice(4,6)+'/'+day.slice(6);
let frames=[];
let themes={};
let historyRows=[];
let themeMode=true;
let position=0;
let selected='';
let timer;
let bounds;
const plot=byId('bubbles');
const buttons=new Map();
const period = 20;
const moveMs = 1800;
const holdMs = 600;
const signedPercent = n => (n > 0 ? '+' : '') + n.toFixed(0) + '%';
const coordinates = item => [
  item.delta < 0 ? 72 + 64 * item.delta / 100 : 72 + 21 * item.delta / bounds.x,
  50 - 42 * item.accel / bounds.y
];
function place(button,item) {
  setPoint(button,...coordinates(item));
}
function setPoint(button,x,y) {
  button.style.left=x+'%';
  button.style.top=y+'%';
  button.dataset.phase=x>=72?(y<=50?'advance':'ease'):(y<=50?'recover':'retreat');
}
let motion;
function finishMotion() {
  if (motion===undefined) return;
  cancelAnimationFrame(motion);
  motion=undefined;
  for (const item of frames[position].items) place(buttons.get(item.name),item);
  plot.classList.remove('moving');
}
function transition(previous) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const starts=new Map(previous.items.map(item=>[item.name,item]));
  const pairs=frames[position].items.filter(end=>starts.has(end.name))
    .map(end=>({from:coordinates(starts.get(end.name)),to:coordinates(end),button:buttons.get(end.name)}));
  const began=performance.now();
  plot.classList.add('moving');
  function paint(now) {
    const progress=Math.min(1,(now-began)/moveMs);
    const t=progress*progress*(3-2*progress);
    for (const {from,to,button} of pairs) {
      setPoint(button,from[0]+(to[0]-from[0])*t,from[1]+(to[1]-from[1])*t);
    }
    if (progress<1) motion=requestAnimationFrame(paint);
    else finishMotion();
  }
  paint(began);
}
function axisTicks() {
  const ticks = byId('ticks');
  ticks.replaceChildren();
  function add(label, x, y, axis) {
    const tick = document.createElement('i');
    tick.className = axis;
    tick.textContent = label;
    tick.style.left = x + '%';
    tick.style.top = y + '%';
    ticks.append(tick);
  }
  for (const v of [-100,-50,0,bounds.x]) add(signedPercent(v),coordinates({delta:v,accel:0})[0],50,'tickX');
  for (const v of [-bounds.y,-bounds.y/2,0,bounds.y/2,bounds.y]) add(String(v),0,coordinates({delta:0,accel:v})[1],'tickY');
}
function track(name) {
  const path=[];
  for (const frame of frames.slice(Math.max(0,position-4),position+1)) {
    const item=frame.items.find(item=>item.name===name);
    if (item) {
      path.push(coordinates(item).join(','));
    } else path.length=0;
  }
  byId('track').setAttribute('points',path.join(' '));
}
function stop() {
  finishMotion();
  clearInterval(timer);
  timer=undefined;
  byId('play').textContent=frames.length && position===frames.length-1 ? '重播' : '播放';
}
function makeFrames(reports,days) {
  const weightSum = days*(days+1)/2;
  const heatHistory = reports.map((report, index) => {
    const heat = new Map();
    if (index < period) return heat;
    const previous = reports.slice(index-period,index);
    for (const [name,amount] of report.amounts) {
      const values = previous.map(day=>day.amounts.get(name));
      if (!values.every(Number.isFinite)) continue;
      const average = values.reduce((sum,n)=>sum+n,0)/period;
      if (average>0) heat.set(name,{average,delta:100*(amount/average-1)});
    }
    return heat;
  });
  function weightedHeat(index,name) {
    let total = 0;
    for (let offset=0; offset<days; offset++) {
      const entry = heatHistory[index-offset].get(name);
      if (!entry) return NaN;
      total += entry.delta*(days-offset);
    }
    return total/weightSum;
  }
  const first = Math.max(period+days,reports.length-20);
  return reports.slice(first).map((today,i)=>{
    const index = i+first;
    const items=[];
    const yesterday=reports[index-1];
    for (const [name,{average}] of heatHistory[index]) {
      const delta = weightedHeat(index,name);
      const prior = weightedHeat(index-1,name);
      if (!Number.isFinite(delta) || !Number.isFinite(prior)) continue;
      const amount=today.amounts.get(name);
      const share=100*amount/today.total;
      const shareGain=share-100*yesterday.amounts.get(name)/yesterday.total;
      items.push({name,amount,average,share,shareGain,delta,accel:delta-prior});
    }
    return {date:today.date,items:items.sort((a,b)=>b.amount-a.amount)};
  });
}
function select(name) {
  const item=frames[position].items.find(item=>item.name===name);
  if(!item) return;
  selected=name;
  track(name);
  byId('sectorName').textContent=name;
  byId('members').textContent=themeMode ? '代表股　'+Object.entries(themes[name]).map(([code,label])=>label+' '+code).join('、') : '';
  const details=byId('details');
  details.replaceChildren();
  for(const [k,v] of [['成交金額',money(item.amount)+' 億元'],['當日占比',pct(item.share)],['占比較昨日',change(item.shareGain)],['前 20 日均額',money(item.average)+' 億元'],['成交熱度',signedPercent(item.delta)],['熱度日變化',change(item.accel)]]) {
    const dt=document.createElement('dt'),dd=document.createElement('dd');
    dt.textContent=k;dd.textContent=v;details.append(dt,dd);
  }
  for(const [key,el] of buttons) el.setAttribute('aria-pressed',String(name===key));
  for(const el of byId('sectorRows').querySelectorAll('button')) el.setAttribute('aria-pressed',String(el.textContent===name));
}
function relay(frame) {
  const sorted=[...frame.items].sort((a,b)=>b.shareGain-a.shareGain);
  const gaining=sorted.find(item=>item.shareGain>0 && item.accel>0 && item.delta>0);
  const fading=sorted.slice().reverse().find(item=>item.shareGain<0 && item.accel<0);
  for(const [id,item] of [['gaining',gaining],['fading',fading]]) {
    const button=byId(id);
    button.disabled=!item;
    button.textContent=item ? item.name+'　'+change(item.shareGain) : '今日無符合題材';
    button.onclick=item ? ()=>select(item.name) : null;
  }
}
function draw() {
  const frame=frames[position];
  if(themeMode) relay(frame);
  byId('timeline').value=position;
  byId('dates').textContent=dayLabel(frame.date)+' 盤後 · '+(position+1)+' / '+frames.length+' 個交易日';
  byId('prev').disabled=position===0;
  byId('next').disabled=position===frames.length-1;
  byId('sectorRows').replaceChildren();
  const visible=new Set(frame.items.map(item=>item.name));
  for(const [name,button] of buttons) button.hidden=!visible.has(name);
  for(const item of frame.items) {
    let button=buttons.get(item.name);
    if(!button) {
      button=document.createElement('button');
      button.className='orbit';
      button.dataset.name=item.name;
      button.onclick=()=>select(item.name);
      buttons.set(item.name,button);plot.append(button);
    }
    button.hidden=false;
    const radius=Math.sqrt(item.amount/bounds.amount);
    button.style.width=(4+radius*8)+'%';
    place(button,item);
    button.style.zIndex=String(100-Math.round(radius*90));
    button.textContent=item.name;
    button.dataset.value=signedPercent(item.delta);
    button.title=item.name+' · 成交熱度 '+signedPercent(item.delta)+' · 熱度日變化 '+change(item.accel);
    button.setAttribute('aria-label',button.title);
    const row=byId('sectorRows').insertRow(),choice=document.createElement('button');
    choice.textContent=item.name;choice.onclick=()=>select(item.name);
    row.insertCell().append(choice);
    for(const value of [money(item.amount),pct(item.share),signedPercent(item.delta),change(item.accel)]) row.insertCell().textContent=value;
  }
  select(frame.items.some(item=>item.name===selected)?selected:frame.items[0].name);
}
function showView(date) {
    const reports=historyRows.map(row=>{
      const amounts=new Map(Object.entries(row.amounts));
      if (!themeMode) return {date:row.date,amounts,total:[...amounts.values()].reduce((a,b)=>a+b,0)};
      const groups=new Map();
      for(const [name,members] of Object.entries(themes)) {
        const values=Object.keys(members).map(code=>row.stocks?.[code]);
        if(!values.every(Number.isFinite)) throw new Error('題材成分股資料不完整');
        groups.set(name,values.reduce((a,b)=>a+b,0));
      }
      const total=[...groups.values()].reduce((a,b)=>a+b,0);
      if(!total) throw new Error('題材成交資料不足');
      return {date:row.date, amounts:groups,total};
    });
    if (reports.length < period+2) throw new Error('比較日期不足');
    const days = Number(byId('smoothing').value);
    const daily = makeFrames(reports,1);
    const nextFrames = days === 1 ? daily : makeFrames(reports,days);
    if(!nextFrames.length || nextFrames.some(frame=>!frame.items.length)) throw new Error('缺少可比較產業');
    frames=nextFrames;
    const all=[...daily,...makeFrames(reports,3),...makeFrames(reports,5)].flatMap(frame=>frame.items);
    bounds={x:Math.max(50,50*Math.ceil(Math.max(...all.map(i=>i.delta))/50)),
            y:Math.max(50,50*Math.ceil(Math.max(...all.map(i=>Math.abs(i.accel)))/50)),
            amount:Math.max(...all.map(i=>i.amount))};
    axisTicks();
    const found=frames.findIndex(frame=>frame.date===date);
    position=found<0 ? frames.length-1 : found;
    byId('relay').hidden=!themeMode;
    byId('groupLabel').textContent=themeMode?'題材':'產業';
    byId('source').href='https://www.twse.com.tw/zh/trading/'+(themeMode?'historical/mi-index.html':'indices/bfiamu.html');
    byId('scope').textContent=themeMode?'占比以所列題材代表股成交金額合計為分母，每檔股票只計入一個題材。':'占比以所列產業成交金額合計為分母，電子與化學生技醫療採子類別計算。';
    byId('timeline').max=frames.length-1;
    for(const id of ['timeline','play']) byId(id).disabled=frames.length<2;
    draw();
    stop();
}
async function refresh() {
  stop();
  byId('reload').disabled=true;
  byId('view').disabled=true;
  byId('smoothing').disabled=true;
  try {
    const [history,groups]=await Promise.all(['sector_data.json','themes.json'].map(async file=>{
      const response=await fetch('./data/'+file,{cache:'no-cache'});
      if(!response.ok) throw new Error('無法讀取盤後資料檔');
      return response.json();
    }));
    historyRows=history;
    themes=groups;
    showView();

  } catch(error) { byId('dates').textContent='無法更新 · '+error.message; }
  finally { byId('reload').disabled=false;byId('view').disabled=!frames.length;byId('smoothing').disabled=!frames.length; }
}
function start(){
  finishMotion();
  if(position===frames.length-1){
    plot.classList.add('rewind');
    position=0;
    draw();
    plot.getBoundingClientRect();
    plot.classList.remove('rewind');
  }
  draw();byId('play').textContent='暫停';
  timer=setInterval(()=>{
    finishMotion();
    if(position===frames.length-1){stop();return;}
    const previous=frames[position++];
    draw();
    transition(previous);
  },moveMs+holdMs);
}
byId('play').onclick=()=>timer ? stop() : start();
function jump(n){
  stop();
  const previous=position;
  position=Math.max(0,Math.min(frames.length-1,n));
  draw();
  if (position===frames.length-1) byId('play').textContent='重播';
  else byId('play').textContent='播放';
  if(Math.abs(previous-position)===1) transition(frames[previous]);
}
byId('timeline').oninput=e=>jump(Number(e.target.value));
byId('prev').onclick=()=>jump(position-1);
byId('next').onclick=()=>jump(position+1);
byId('smoothing').onchange=byId('view').onchange=()=>{
  stop();
  themeMode=byId('view').value==='theme';
  showView(frames[position].date);
};
byId('reload').onclick=refresh;
document.addEventListener('visibilitychange',()=>{if(document.hidden)stop();});
refresh();
