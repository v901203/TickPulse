'use strict';
const get = id => document.getElementById(id);
const dateText = value => [value.slice(0,4),value.slice(4,6),value.slice(6)].join('/');
const money = value => (value/1e8).toLocaleString('zh-TW',{minimumFractionDigits:2,maximumFractionDigits:2})+' 億元';
const signed = value => (value>0 ? '+' : '')+value.toFixed(2)+'%';
let stocks = [];
function render() {
  const term = get('query').value.trim().toLowerCase();
  const matches = stocks.filter(stock=>(stock.name+stock.code).toLowerCase().includes(term));
  const limit = Number(get('limit').value) || matches.length;
  get('detail').textContent = matches.length ? '點選股票查看收盤價與成交額' : '找不到符合的股票';
  get('tiles').replaceChildren(...matches.slice(0,limit).map(stock=>{
    const tile = document.createElement('button');
    const lightness = 40-Math.min(Math.abs(stock.percent),10)*1.8;
    tile.style.setProperty('--tile',stock.percent ? 'hsl('+(stock.percent>0?350:162)+' 53% '+lightness+'%)' : '#626e73');
    for (const [tag,text] of [['small',stock.code],['b',stock.name],['span',signed(stock.percent)]]) {
      const part = document.createElement(tag);
      part.textContent = text;
      tile.append(part);
    }
    tile.onclick = ()=>{get('detail').textContent = stock.code+' '+stock.name+'　收盤 '+stock.close+' 元　'+signed(stock.percent)+'　成交 '+money(stock.turnover);};
    return tile;
  }));
}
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
