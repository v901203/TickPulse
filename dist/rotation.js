'use strict';
const byId = id => document.getElementById(id);
const money = n => (n/1e8).toLocaleString('zh-TW',{maximumFractionDigits:2});
const pct = n => n.toFixed(2)+'%';
const change = n => (n>0?'+':'')+n.toFixed(2)+' 個百分點';
const dayLabel = day => day.slice(0,4)+'/'+day.slice(4,6)+'/'+day.slice(6);
let frames=[];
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
// When both signs flip, separate the two axis crossings in the visual transition.
function opposite(a,b) {
  return a.delta*b.delta<0 && a.accel*b.accel<0;
}
function interpolate(start,end,t) {
  const mix=(a,b,u)=>a+(b-a)*u;
  const ease=u=>u*u*(3-2*u);
  const turn=opposite(start,end);
  const horizontal=turn ? ease(Math.max(0,2*t-1)) : ease(t);
  const vertical=turn ? ease(Math.min(1,2*t)) : ease(t);
  return {delta:mix(start.delta,end.delta,horizontal),accel:mix(start.accel,end.accel,vertical)};
}
function place(button,item) {
  const [x,y]=coordinates(item);
  button.style.left=x+'%';
  button.style.top=y+'%';
  button.dataset.phase=item.delta>=0?(item.accel>=0?'advance':'ease'):(item.accel>=0?'recover':'retreat');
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
    .map(end=>({start:starts.get(end.name),end,button:buttons.get(end.name)}));
  const began=performance.now();
  plot.classList.add('moving');
  function paint(now) {
    const progress=Math.min(1,(now-began)/moveMs);
    for (const {start,end,button} of pairs) place(button,interpolate(start,end,progress));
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
  let previous;
  for (const frame of frames.slice(Math.max(0,position-4),position+1)) {
    const item=frame.items.find(item=>item.name===name);
    if (item) {
      if (previous && opposite(previous,item)) path.push(coordinates({delta:previous.delta,accel:item.accel}).join(','));
      path.push(coordinates(item).join(','));
    } else path.length=0;
    previous=item;
  }
  byId('track').setAttribute('points',path.join(' '));
}
function stop() {
  finishMotion();
  clearInterval(timer);
  timer=undefined;
  byId('play').textContent=frames.length && position===frames.length-1 ? '重播' : '播放';
}
function makeFrames(reports) {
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
  return reports.slice(period+1).map((today,i)=>{
    const index = i+period+1;
    const items=[];
    for (const [name,{average,delta}] of heatHistory[index]) {
      const prior = heatHistory[index-1].get(name);
      if (!prior) continue;
      const amount=today.amounts.get(name);
      items.push({name,amount,average,share:100*amount/today.total,delta,accel:delta-prior.delta});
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
  const details=byId('details');
  details.replaceChildren();
  for(const [k,v] of [['成交金額',money(item.amount)+' 億元'],['當日占比',pct(item.share)],['前 20 日均額',money(item.average)+' 億元'],['相對均額',signedPercent(item.delta)],['熱度日變化',change(item.accel)]]) {
    const dt=document.createElement('dt'),dd=document.createElement('dd');
    dt.textContent=k;dd.textContent=v;details.append(dt,dd);
  }
  for(const [key,el] of buttons) el.setAttribute('aria-pressed',String(name===key));
  for(const el of byId('sectorRows').querySelectorAll('button')) el.setAttribute('aria-pressed',String(el.textContent===name));
}
function draw() {
  const frame=frames[position];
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
    button.title=item.name+' · 相對均額 '+signedPercent(item.delta)+' · 熱度日變化 '+change(item.accel);
    button.setAttribute('aria-label',button.title);
    const row=byId('sectorRows').insertRow(),choice=document.createElement('button');
    choice.textContent=item.name;choice.onclick=()=>select(item.name);
    row.insertCell().append(choice);
    for(const value of [money(item.amount),pct(item.share),signedPercent(item.delta),change(item.accel)]) row.insertCell().textContent=value;
  }
  select(frame.items.some(item=>item.name===selected)?selected:frame.items[0].name);
}
async function refresh() {
  stop();
  byId('reload').disabled=true;
  try {
    const response = await fetch('./data/sector_data.json', {cache:'no-cache'});
    if (!response.ok) throw new Error('無法讀取盤後資料檔');
    const history = await response.json();
    const reports = history.map(({date, amounts}) => ({
      date, amounts: new Map(Object.entries(amounts)),
      total: Object.values(amounts).reduce((sum, value) => sum + value, 0)
    }));
    if (reports.length < period+2) throw new Error('比較日期不足');
    const nextFrames = makeFrames(reports);
    if(nextFrames.some(frame=>!frame.items.length)) throw new Error('缺少可比較產業');
    frames=nextFrames;
    const all=frames.flatMap(frame=>frame.items);
    bounds={x:Math.max(50,50*Math.ceil(Math.max(...all.map(i=>i.delta))/50)),
            y:Math.max(50,50*Math.ceil(Math.max(...all.map(i=>Math.abs(i.accel)))/50)),
            amount:Math.max(...all.map(i=>i.amount))};
    axisTicks();
    position=0;
    byId('timeline').max=frames.length-1;
    for(const id of ['timeline','play']) byId(id).disabled=frames.length<2;
    draw();
    if (!document.hidden && frames.length>1 && !matchMedia("(prefers-reduced-motion: reduce)").matches) start();
  } catch(error) { byId('dates').textContent='無法更新 · '+error.message; }
  finally { byId('reload').disabled=false; }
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
byId('reload').onclick=refresh;
document.addEventListener('visibilitychange',()=>{if(document.hidden)stop();});
refresh();
