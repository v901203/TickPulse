'use strict';
const get = id => document.getElementById(id);
const dateText = value => [value.slice(0,4),value.slice(4,6),value.slice(6)].join('/');
const money = value => (value/1e8).toLocaleString('zh-TW',{minimumFractionDigits:2,maximumFractionDigits:2})+' 億元';
const signed = value => (value>0 ? '+' : '')+value.toFixed(2)+'%';
let stocks = [];
function layout(items,x,y,width,height,visit) {
  if (!items.length) return;
  if (items.length===1) { visit(items[0],x,y,width,height); return; }
  const total=items.reduce((sum,item)=>sum+item.weight,0);
  let split=1, first=items[0].weight;
  while(split<items.length-1 && Math.abs(total/2-first-items[split].weight)<Math.abs(total/2-first)) {
    first+=items[split++].weight;
  }
  const fraction=first/total;
  if(width>=height) {
    layout(items.slice(0,split),x,y,width*fraction,height,visit);
    layout(items.slice(split),x+width*fraction,y,width*(1-fraction),height,visit);
  } else {
    layout(items.slice(0,split),x,y,width,height*fraction,visit);
    layout(items.slice(split),x,y+height*fraction,width,height*(1-fraction),visit);
  }
}
function place(element,x,y,width,height) {
  Object.assign(element.style,{position:'absolute',left:x+'px',top:y+'px',width:width+'px',height:height+'px'});
}
function render() {
  const term=get('query').value.trim().toLowerCase(), key=get('weight').value;
  const matches=stocks.filter(stock=>stock[key]>0 && (stock.name+stock.code+stock.sector).toLowerCase().includes(term))
    .sort((a,b)=>b[key]-a[key]);
  const visible=matches.slice(0,Number(get('limit').value)||matches.length);
  const groups=new Map(), root=get('tiles');
  const total=visible.reduce((sum,stock)=>sum+stock[key],0);
  for(const stock of visible) {
    if(!groups.has(stock.sector)) groups.set(stock.sector,{name:stock.sector,weight:0,items:[]});
    const group=groups.get(stock.sector);
    group.weight+=stock[key];
    group.items.push({stock,weight:stock[key]});
  }
  root.replaceChildren();
  get('detail').textContent=visible.length?'點選股票查看價格與圖中權重':'找不到符合的股票';
  layout([...groups.values()].sort((a,b)=>b.weight-a.weight),0,0,root.clientWidth,root.clientHeight,(group,x,y,w,h)=>{
    const box=document.createElement('section');
    place(box,x,y,w,h);
    root.append(box);
    const title=document.createElement('strong');
    title.textContent=group.name;
    const header=Math.min(18,h*0.13);
    place(title,0,0,w,header);
    box.append(title);
    layout(group.items,0,header,w,h-header,({stock,weight},left,top,width,height)=>{
      const tile=document.createElement('button');
      place(tile,left,top,width,height);
      const strength=Math.min(Math.abs(stock.percent),10);
      tile.style.background=stock.percent?'hsl('+(stock.percent>0?352:158)+' 55% '+(48-strength*2)+'%)':'#68747a';
      tile.title=stock.code+' '+stock.name+' '+signed(stock.percent);
      tile.setAttribute('aria-label',tile.title);
      if(width>22 && height>14) {
        const size=Math.max(9,Math.min(30,width/(stock.name.length+0.6),height/3));
        tile.style.fontSize=size+'px';
        tile.textContent=stock.name+(height>size*2.5?'\n'+signed(stock.percent):'');
      }
      tile.onclick=()=>{get('detail').textContent=group.name+' · '+tile.title+'　收盤 '+stock.close+' 元　成交 '+money(stock.turnover)+'　圖中權重 '+(100*weight/total).toFixed(2)+'%';};
      box.append(tile);
    });
  });
}
new ResizeObserver(render).observe(get('tiles'));
get('weight').onchange=render;
async function load() {
  const response = await fetch('./data/heatmap.json',{cache:'no-cache'});
  if (!response.ok) throw new Error();
  const snapshot = await response.json();
  stocks = snapshot.stocks;
  get('date').textContent = dateText(snapshot.date)+' 盤後 · '+stocks.length+' 檔有成交與有效漲跌資料的上市股票';
  get('marginDate').textContent = dateText(snapshot.marginDate)+' 信用交易報表';
  get('balance').textContent = money(snapshot.balance);
  get('move').textContent = (snapshot.balance>snapshot.previous?'+':'')+money(snapshot.balance-snapshot.previous);
  get('ratio').textContent = snapshot.ratio.toFixed(2)+'%';
  get('coverage').textContent = '估值涵蓋 '+snapshot.coverage+'% 的融資交易單位。';
  render();
}
get('query').oninput = render;
get('limit').onchange = render;
load().catch(()=>{get('date').textContent='無法讀取熱力圖資料，請重新整理。';});
