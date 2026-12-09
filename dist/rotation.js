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
async function previousReport(latest) {
  const cursor = new Date(dayLabel(latest.date).replaceAll('/','-')+'T12:00:00Z');
  for (let i=0;i<30;i++) {
    cursor.setUTCDate(cursor.getUTCDate()-1);
    if ([0,6].includes(cursor.getUTCDay())) continue;
    const day = cursor.toISOString().slice(0,10).replaceAll('-','');
    const report = await readDay(day);
    if (report && report.date === day) return report;
  }
  throw new Error('找不到前一交易日');
}
function placeBubbles(items) {
  const circles = [];
  for (const item of items) {
    if (!item.amount) continue;
    const r = Math.sqrt(item.amount/items[0].amount)*100;
    let x=0,y=0;
    for (let step=0;circles.some(c => Math.hypot(x-c.x,y-c.y)<r+c.r+2);step++) {
      const angle = step*2.399963;
      const distance = Math.sqrt(step)*3;
      x = Math.cos(angle)*distance;
      y = Math.sin(angle)*distance;
    }
    circles.push({item,x,y,r});
  }
  return circles;
}
function render(items) {
  const plot = byId('bubbles');
  const rows = byId('sectorRows');
  plot.replaceChildren();
  rows.replaceChildren();
  const buttons = [];
  function select(item) {
    byId('sectorName').textContent = item.name;
    const list = byId('details');
    list.replaceChildren();
    for (const [label,value] of [['成交金額',money(item.amount)+' 億元'],['當日成交占比',pct(item.share)],['前日成交占比',pct(item.before)],['占比變化',change(item.delta)]]) {
      const term=document.createElement('dt'),detail=document.createElement('dd');
      term.textContent=label; detail.textContent=value; list.append(term,detail);
    }
    for (const button of buttons) button.setAttribute('aria-pressed',String(button.dataset.name===item.name));
  }
  const circles=placeBubbles(items);
  const left=Math.min(...circles.map(c=>c.x-c.r))-4, top=Math.min(...circles.map(c=>c.y-c.r))-4;
  const width=Math.max(...circles.map(c=>c.x+c.r))-left+4, height=Math.max(...circles.map(c=>c.y+c.r))-top+4;
  plot.style.aspectRatio=width+'/'+height;
  for (const {item,x,y,r} of circles) {
    const button=document.createElement('button');
    button.className='sectorBubble '+(item.delta>0?'gain':item.delta<0?'loss':'flat');
    button.style.left=(x-r-left)/width*100+'%'; button.style.top=(y-r-top)/height*100+'%';
    button.style.width=2*r/width*100+'%'; button.style.height=2*r/height*100+'%';
    button.title=item.name+' · '+money(item.amount)+' 億元 · '+change(item.delta);
    button.setAttribute('aria-label',button.title); button.dataset.name=item.name;
    if (r/width>0.06) button.textContent=item.name;
    button.onclick=()=>select(item);
    plot.append(button); buttons.push(button);
  }
  for (const item of items) {
    const row=rows.insertRow(),button=document.createElement('button');
    button.textContent=item.name; button.onclick=()=>select(item); button.dataset.name=item.name;
    row.insertCell().append(button); buttons.push(button);
    for (const value of [money(item.amount),pct(item.share),change(item.delta)]) row.insertCell().textContent=value;
  }
  select(items[0]);
}
async function refresh() {
  byId('reload').disabled=true;
  try {
    const today=await readDay();
    if (!today) throw new Error('最近交易日尚無資料');
    const before=await previousReport(today);
    const items=[];
    for (const [name,amount] of today.amounts) {
      if (!before.amounts.has(name)) throw new Error('兩日產業分類不一致');
      const share=amount/today.total*100, prior=before.amounts.get(name)/before.total*100;
      items.push({name,amount,share,before:prior,delta:share-prior});
    }
    render(items.sort((a,b)=>b.amount-a.amount));
    byId('dates').textContent=dayLabel(today.date)+' 盤後 · 比較 '+dayLabel(before.date)+' · '+items.length+' 個產業';
  } catch(error) { byId('dates').textContent='資料更新失敗 · '+error.message; }
  finally { byId('reload').disabled=false; }
}
byId('reload').onclick=refresh;
refresh();
