'use strict';
const byId = id => document.getElementById(id);
const money = n => (n/1e8).toLocaleString('zh-TW',{maximumFractionDigits:2});
const pct = n => n.toFixed(2)+'%';
const change = n => (n>0?'+':'')+n.toFixed(2)+' 個百分點';
const dayLabel = day => day.slice(0,4)+'/'+day.slice(4,6)+'/'+day.slice(6);
async function readDay(day) {
  const query = new URLSearchParams({response:'json'});
  if (day) query.set('date',day);
  const response = await fetch('https://www.twse.com.tw/rwd/zh/afterTrading/BFIAMU?'+query,{signal:AbortSignal.timeout(10000)});
  if (!response.ok) throw new Error('證交所連線失敗');
  const payload = await response.json();
  if (!Array.isArray(payload.data) || !payload.data.length) return null;
  const nameIndex = payload.fields.indexOf('分類指數名稱');
  const valueIndex = payload.fields.indexOf('成交金額');
  const amounts = new Map();
  for (const row of payload.data) {
    const name = row[nameIndex]?.trim();
    if (!name?.endsWith('類指數') || ['電子類指數','化學生技醫療類指數'].includes(name)) continue;
    const raw = String(row[valueIndex]).replaceAll(',','');
    if (!/^\d+$/.test(raw)) throw new Error('產業成交金額不完整');
    amounts.set(name.replace(/類指數$/,''),Number(raw));
  }
  const total = [...amounts.values()].reduce((sum,n) => sum+n,0);
  if (!total || !/^\d{8}$/.test(payload.date)) throw new Error('產業資料格式異常');
  return {date:payload.date,total,amounts};
}
let frames=[];
let position=0;
let selected='';
let timer;
let bounds;
const plot=byId('bubbles');
const buttons=new Map();
const scale=value=>Math.asinh(value/0.15);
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
  for(const button of buttons.values()) button.hidden=true;
  for(const item of frame.items) {
    let button=buttons.get(item.name);
    if(!button) {
      button=document.createElement('button');
      button.className='orbit';
      button.onclick=()=>select(item.name);
      buttons.set(item.name,button);plot.append(button);
    }
    button.hidden=false;
    const radius=Math.sqrt(item.amount/bounds.amount);
    button.style.width=(radius*16)+'%';
    button.style.left=(50+40*scale(item.delta)/bounds.x)+'%';
    button.style.top=(50-36*scale(item.accel)/bounds.y)+'%';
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
    const latest=await readDay();
    if(!latest) throw new Error('尚無盤後資料');
    const reports=[latest];
    const cursor=new Date(dayLabel(latest.date).replaceAll('/','-')+'T12:00:00Z');
    for(let batch=0;reports.length<22 && batch<16;batch++) {
      const dates=[];
      while(dates.length<Math.min(3,22-reports.length)) {
        cursor.setUTCDate(cursor.getUTCDate()-1);
        if(![0,6].includes(cursor.getUTCDay())) dates.push(cursor.toISOString().slice(0,10).replaceAll('-',''));
      }
      const days=await Promise.all(dates.map(readDay));
      days.forEach((report,i)=>{if(report?.date===dates[i]) reports.push(report);});
    }
    if(reports.length<3) throw new Error('比較日期不足');
    const nextFrames=makeFrames(reports.reverse());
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
  if(position===frames.length-1)position=0;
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
