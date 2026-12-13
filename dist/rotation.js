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
const scale=value=>Math.asinh(value/0.15);
const coordinates=item=>[50+40*scale(item.delta)/bounds.x,50-36*scale(item.accel)/bounds.y];
function track(name) {
  const path=[];
  for (const frame of frames.slice(Math.max(0,position-4),position+1)) {
    const item=frame.items.find(item=>item.name===name);
    if (item) path.push(coordinates(item).join(','));
    else path.length=0;
  }
  byId('track').setAttribute('points',path.join(' '));
}
function stop() {
  clearInterval(timer);
  timer=undefined;
  byId('play').textContent='播放';
}
function makeFrames(reports) {
  return reports.slice(2).map((today,i)=>{
    const before=reports[i+1],older=reports[i];
    const items=[];
    for(const [name,amount] of today.amounts) {
      if(!before.amounts.has(name)||!older.amounts.has(name)) continue;
      const share=100*amount/today.total;
      const prior=100*before.amounts.get(name)/before.total;
      const delta=share-prior;
      const accel=delta-(prior-100*older.amounts.get(name)/older.total);
      items.push({name,amount,share,prior,delta,accel});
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
  for(const [k,v] of [['成交金額',money(item.amount)+' 億元'],['當日占比',pct(item.share)],['前日占比',pct(item.prior)],['占比變化',change(item.delta)],['變化加速度',change(item.accel)]]) {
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
    button.style.width=(radius*16)+'%';
    const [x,y]=coordinates(item);
    button.style.left=x+'%';
    button.style.top=y+'%';
    button.style.zIndex=String(100-Math.round(radius*90));
    button.dataset.phase=item.delta>=0?(item.accel>=0?'advance':'ease'):(item.accel>=0?'recover':'retreat');
    button.textContent=radius>.3 ? item.name : '';
    button.title=item.name+' · 占比變化 '+change(item.delta)+' · 加速度 '+change(item.accel);
    button.setAttribute('aria-label',button.title);
    const row=byId('sectorRows').insertRow(),choice=document.createElement('button');
    choice.textContent=item.name;choice.onclick=()=>select(item.name);
    row.insertCell().append(choice);
    for(const value of [money(item.amount),pct(item.share),change(item.delta),change(item.accel)]) row.insertCell().textContent=value;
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
    if (reports.length < 3) throw new Error('比較日期不足');
    const nextFrames = makeFrames(reports);
    if(nextFrames.some(frame=>!frame.items.length)) throw new Error('缺少可比較產業');
    frames=nextFrames;
    const all=frames.flatMap(frame=>frame.items);
    bounds={x:Math.max(.01,...all.map(i=>Math.abs(scale(i.delta)))),y:Math.max(.01,...all.map(i=>Math.abs(scale(i.accel)))),amount:Math.max(...all.map(i=>i.amount))};
    position=frames.length-1;
    byId('timeline').max=position;
    for(const id of ['timeline','play']) byId(id).disabled=frames.length<2;
    draw();
  } catch(error) { byId('dates').textContent='無法更新 · '+error.message; }
  finally { byId('reload').disabled=false; }
}
byId('play').onclick=()=>{
  if(timer){stop();return;}
  if(position===frames.length-1){
    plot.classList.add('rewind');
    position=0;
    draw();
    plot.getBoundingClientRect();
    plot.classList.remove('rewind');
  }
  draw();byId('play').textContent='暫停';
  timer=setInterval(()=>{position++;draw();if(position===frames.length-1)stop();},1000);
};
function jump(n){stop();position=Math.max(0,Math.min(frames.length-1,n));draw();}
byId('timeline').oninput=e=>jump(Number(e.target.value));
byId('prev').onclick=()=>jump(position-1);
byId('next').onclick=()=>jump(position+1);
byId('reload').onclick=refresh;
document.addEventListener('visibilitychange',()=>{if(document.hidden)stop();});
refresh();
