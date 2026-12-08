'use strict';
const $ = id => document.getElementById(id);
const instruments = [
  ['2330','台積電','台股','TWD',1085], ['2317','鴻海','台股','TWD',172],
  ['2454','聯發科','台股','TWD',1380], ['0050','元大台灣50','台股','TWD',64],
  ['AAPL','Apple','美股','USD',231], ['NVDA','NVIDIA','美股','USD',141],
  ['MSFT','Microsoft','美股','USD',421], ['SPY','S&P 500 ETF','美股','USD',601],
  ['BTC','Bitcoin','加密','USD',95120], ['ETH','Ethereum','加密','USD',3110],
  ['SOL','Solana','加密','USD',152]
].map(([code,name,market,currency,base], seed) => ({code,name,market,currency,base,seed}));
const periods = {'1日':1,'1週':7,'1月':30};
const groups = ['全部','自選','台股','美股','加密'];
const dateFormatter = new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'});
const format = number => number.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const signed = number => (number >= 0 ? '+' : '') + format(number);
const tone = number => number >= 0 ? 'up' : 'down';
let favorites = new Set(['2330','AAPL','BTC']);
try {
  const saved = JSON.parse(localStorage.getItem('pulse-favorites'));
  if (Array.isArray(saved)) favorites = new Set(saved);
} catch {}
let selected = instruments[0];
let period = '1日';
let group = '全部';
let data = [];
let drawing = null;
let average = true;
let subpane;
const rise = '#ff758e';
const fall = '#37cda2';
const chart = klinecharts.init('chart', {timezone:'Asia/Taipei',styles:{
  grid:{horizontal:{color:'#26344a'},vertical:{color:'#26344a'}},
  candle:{bar:{upColor:rise,downColor:fall,upBorderColor:rise,downBorderColor:fall,upWickColor:rise,downWickColor:fall},tooltip:{showRule:'none'}},
  indicator:{bars:[{upColor:rise,downColor:fall,noChangeColor:'#8090aa'}]},
  xAxis:{axisLine:{color:'#26344a'},tickText:{color:'#a4b2c8'}},
  yAxis:{axisLine:{color:'#26344a'},tickText:{color:'#a4b2c8'}}
}});
new ResizeObserver(() => chart.resize()).observe($('chart'));
function makeDaily(symbol) {
  let randomState = 97 + symbol.seed * 3853;
  const random = () => {
    randomState = (Math.imul(randomState, 1664525) + 1013904223) >>> 0;
    return randomState / 4294967296;
  };
  const day = 86400000;
  const rows = [];
  let price = symbol.base * .75;
  for (let daysAgo = 950; daysAgo >= 0; daysAgo--) {
    const timestamp = Date.UTC(2026,11,7,6) - daysAgo * day;
    const weekday = new Date(timestamp).getUTCDay();
    if (symbol.market !== '加密' && (weekday === 0 || weekday === 6)) continue;
    const open = price * (.994 + random() * .012);
    const trend = .00045 + Math.sin(daysAgo / 18 + symbol.seed) * .004;
    const close = open * (1 + trend + (random() - .5) * .046);
    const high = Math.max(open,close) * (1 + random() * .013);
    const low = Math.min(open,close) * (1 - random() * .013);
    const volume = Math.round(10000 + random() * 650000 + Math.abs(close / open - 1) * 14000000);
    rows.push({timestamp,open,high,low,close,volume});
    price = close;
  }
  const scale = symbol.base / price;
  return rows.map(row => ({...row,open:row.open * scale,high:row.high * scale,low:row.low * scale,close:row.close * scale}));
}
const histories = new Map(instruments.map(symbol => [symbol.code,makeDaily(symbol)]));
function getSeries(symbol) {
  const daily = histories.get(symbol.code);
  if (period === '1日') return daily;
  const bars = new Map();
  for (const day of daily) {
    const date = new Date(day.timestamp);
    const key = period === '1週'
      ? day.timestamp - ((date.getUTCDay() + 6) % periods[period]) * 86400000
      : Date.UTC(date.getUTCFullYear(),date.getUTCMonth(),1,6);
    const bar = bars.get(key);
    if (bar) {
      bar.high = Math.max(bar.high,day.high);
      bar.low = Math.min(bar.low,day.low);
      bar.close = day.close;
      bar.volume += day.volume;
    } else bars.set(key,{...day,timestamp:key});
  }
  return [...bars.values()];
}
function quote(symbol) {
  const daily = histories.get(symbol.code);
  const latest = daily.at(-1).close;
  const previous = daily.at(-2).close;
  return {latest, delta:latest - previous, percent:(latest / previous - 1) * 100};
}
function showCandle(row) {
  if (!row) return;
  const values = [['開',format(row.open)],['高',format(row.high)],['低',format(row.low)],['收',format(row.close)],['量',Math.round(row.volume).toLocaleString()]];
  $('ohlc').innerHTML = '<span>' + dateFormatter.format(row.timestamp) + '</span>' + values.map(([label,value]) => '<span>'+label+' <b>'+value+'</b></span>').join('');
}
function showSymbol() {
  const {latest,delta,percent} = quote(selected);
  $('instrument').textContent = selected.name + ' · ' + selected.code;
  $('exchange').textContent = selected.market + ' / ' + selected.currency;
  $('price').textContent = format(latest);
  $('change').textContent = signed(delta) + ' (' + signed(percent) + '%)';
  $('change').className = tone(percent);
  data = getSeries(selected);
  chart.applyNewData(data);
  chart.setBarSpace(period === '1月' ? 12 : 7);
  chart.scrollToRealTime();
  showCandle(data.at(-1));
}
function listButtons(node, labels, current, select) {
  node.replaceChildren(...labels.map(label => {
    const button = document.createElement('button');
    button.textContent = label;
    button.setAttribute('aria-pressed',String(label === current));
    button.addEventListener('click', () => select(label));
    return button;
  }));
}
function renderPeriods() {
  listButtons($('periods'), Object.keys(periods), period, value => {
    period = value;
    clearDrawings();
    showSymbol();
    renderPeriods();
  });
}
function pickSymbol(symbol) {
  if (selected !== symbol) clearDrawings();
  selected = symbol;
  showSymbol();
  renderSymbols();
}
function renderSymbols() {
  const query = $('search').value.trim().toLowerCase();
  const matches = instruments.filter(symbol => {
    const inGroup = group === '全部' || symbol.market === group || (group === '自選' && favorites.has(symbol.code));
    return inGroup && (symbol.code + ' ' + symbol.name).toLowerCase().includes(query);
  });
  $('symbols').replaceChildren();
  if (!matches.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = '找不到符合的商品';
    $('symbols').append(empty);
  }
  for (const symbol of matches) {
    const {latest,percent} = quote(symbol);
    const row = document.createElement('div');
    row.className = 'symbol' + (selected === symbol ? ' selected' : '');
    const star = document.createElement('button');
    star.className = 'star';
    star.textContent = favorites.has(symbol.code) ? '★' : '☆';
    star.setAttribute('aria-label',symbol.code + ' 自選');
    star.setAttribute('aria-pressed',String(favorites.has(symbol.code)));
    star.addEventListener('click',() => {
      if (favorites.has(symbol.code)) favorites.delete(symbol.code);
      else favorites.add(symbol.code);
      try { localStorage.setItem('pulse-favorites',JSON.stringify([...favorites])); } catch {}
      renderSymbols();
    });
    const pick = document.createElement('button');
    pick.className = 'pick';
    pick.setAttribute('aria-current',String(selected === symbol));
    pick.innerHTML = '<span><b>'+symbol.code+'</b><small>'+symbol.name+'</small></span><span class="numeric">'+format(latest)+'<small><span class="'+tone(percent)+'">'+signed(percent)+'%</span></small></span>';
    pick.addEventListener('click',() => pickSymbol(symbol));
    row.append(star,pick);
    $('symbols').append(row);
  }
}
function renderGroups() {
  listButtons($('markets'),groups,group,value => {
    group = value;
    renderGroups();
    renderSymbols();
  });
}
for (const [code,title] of [['2330','台股 · 台積電'],['SPY','美股 · S&P 500 ETF'],['BTC','加密 · 比特幣']]) {
  const symbol = instruments.find(item => item.code === code);
  const {latest,percent} = quote(symbol);
  const card = document.createElement('button');
  card.className = 'overview';
  card.innerHTML = '<small>'+title+'</small><span class="'+tone(percent)+'">'+signed(percent)+'%</span><strong>'+format(latest)+'</strong>';
  card.addEventListener('click', () => pickSymbol(symbol));
  $('overview').append(card);
}
function updateIndicator() {
  if (subpane) chart.removeIndicator(subpane);
  subpane = $('indicator').value ? chart.createIndicator($('indicator').value) : undefined;
}
function clearDrawings() {
  chart.removeOverlay();
  drawing = null;
  $('draw').value = '';
  $('chartHint').textContent = '捲動縮放 · 拖曳瀏覽 · 手機可雙指縮放';
}
$('indicator').addEventListener('change',updateIndicator);
$('search').addEventListener('input',renderSymbols);
$('ma').addEventListener('click',() => {
  average = !average;
  if (average) chart.createIndicator('MA',true,{id:'candle_pane'});
  else chart.removeIndicator('candle_pane','MA');
  $('ma').setAttribute('aria-pressed',String(average));
});
$('fit').addEventListener('click',() => { chart.setBarSpace(period === '1月' ? 12 : 7); chart.scrollToRealTime(); });
$('draw').addEventListener('change',() => {
  if (drawing) chart.removeOverlay({id:drawing});
  drawing = null;
  const value = $('draw').value;
  if (value === 'clear') { clearDrawings(); return; }
  if (!value) { $('chartHint').textContent = '捲動縮放 · 拖曳瀏覽 · 手機可雙指縮放'; return; }
  $('chartHint').textContent = value === 'segment' ? '在主圖選兩個點畫趨勢線' : '在主圖選一個價位畫水平線';
  drawing = chart.createOverlay({name:value,paneId:'candle_pane',onDrawEnd:() => {
    drawing = null;
    $('draw').value = '';
    $('chartHint').textContent = '已完成畫線';
    return false;
  }});
});
$('export').addEventListener('click',() => {
  const rows = data.map(row => [dateFormatter.format(row.timestamp),...['open','high','low','close'].map(key => row[key].toFixed(2)),row.volume].join(','));
  const url = URL.createObjectURL(new Blob(['\ufeffdate,open,high,low,close,volume\r\n',rows.join('\r\n')],{type:'text/csv;charset=utf-8'}));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = selected.code + '-' + period + '-demo.csv';
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url),1000);
});
window.addEventListener('beforeinstallprompt',event => {
  event.preventDefault();
  $('install').hidden = false;
  $('install').onclick = async () => {
    await event.prompt();
    $('install').hidden = true;
  };
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(console.warn);
chart.createIndicator('MA',true,{id:'candle_pane'});
chart.subscribeAction('onCrosshairChange', event => showCandle(event?.kLineData || data.at(-1)));
updateIndicator();
showSymbol();
renderPeriods();
renderGroups();
renderSymbols();