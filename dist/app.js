'use strict';
const $ = id => document.getElementById(id);
const instruments = [
  ['TXF1!','台指期近月連續合約（日夜盤）','期貨','點'],
  ['BTC','Bitcoin','加密','USD'], ['ETH','Ethereum','加密','USD'], ['SOL','Solana','加密','USD'],
  ['TAIEX','台灣大盤（加權指數）','台股','點'], ['2330','台積電','台股','TWD'], ['2317','鴻海','台股','TWD'],
  ['2454','聯發科','台股','TWD'], ['0050','元大台灣50','台股','TWD'],
  ['AAPL','Apple','美股','USD'], ['NVDA','NVIDIA','美股','USD'], ['TSLA','Tesla','美股','USD'],
  ['MSFT','Microsoft','美股','USD'], ['GOOGL','Alphabet','美股','USD'], ['AMZN','Amazon','美股','USD'],
  ['META','Meta','美股','USD'], ['SPY','S&P 500 ETF','美股','USD'], ['QQQ','Nasdaq 100 ETF','美股','USD']
].map(([code,name,market,currency]) => ({code,name,market,currency}));
const groups = ['全部','自選','台股','期貨','美股','加密'];
const dateFormatter = new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'});
const format = number => number.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const signed = number => (number >= 0 ? '+' : '') + format(number);
const tone = number => number >= 0 ? 'up' : 'down';
let favorites = new Set(['2330','BTC']);
try {
  const saved = JSON.parse(localStorage.getItem('pulse-favorites'));
  if (Array.isArray(saved)) favorites = new Set(saved);
} catch {}
let selected = instruments.find(symbol=>symbol.code==='BTC');
const isFuture = symbol => symbol.code === 'TXF1!';
let period = '1日';
let group = '全部';
let data = [];
let drawing = null;
let drawings = {};
try { drawings = JSON.parse(localStorage.getItem('pulse-drawings')) || {}; } catch {}
let drawContext;
let restoringDrawings = false;
let stopLive;
let stopSnapshot;
const quoteRows = new Map();
const lastQuotes = new Map();

const nyseArcaEtfs = new Set(['SPY']);
let resultLimit = 50;
const drawingSteps = {segment:2,horizontalStraightLine:1,rayLine:2,priceLine:1,fibonacciLine:2,parallelStraightLine:3,straightLine:2,horizontalRayLine:2,verticalStraightLine:1,priceChannelLine:3,priceRectangle:2,priceMeasure:2};
let candleHovered = false;
const isLive = symbol => symbol.market === '加密';
const isUs = symbol => symbol.market === '美股';
const chartHint = '捲動縮放 · 拖曳右側價格軸調整高度 · 雙擊價格軸重設';
function twoPointOverlay(name, figures) {
  klinecharts.registerOverlay({
    name,totalStep:3,needDefaultPointFigure:true,needDefaultXAxisFigure:true,needDefaultYAxisFigure:true,
    createPointFigures:args => args.coordinates.length < 2 ? [] : figures(args)
  });
}
twoPointOverlay('priceRectangle',({coordinates:[first,second]}) => ({
  type:'rect',
  attrs:{x:Math.min(first.x,second.x),y:Math.min(first.y,second.y),width:Math.abs(first.x-second.x),height:Math.abs(first.y-second.y)},
  styles:{style:'stroke_fill',color:'#4eb1a329',borderColor:'#138778',borderSize:1}
}));
twoPointOverlay('priceMeasure',({coordinates:[first,second],overlay}) => {
  const [start,end] = overlay.points;
  if (!Number.isFinite(start?.value) || !Number.isFinite(end?.value)) return [];
  const difference = end.value - start.value;
  const percent = start.value ? ' (' + signed(difference / start.value * 100) + '%)' : '';
  return [
    {type:'line',attrs:{coordinates:[first,second]}},
    {type:'text',attrs:{x:second.x,y:second.y - 14,text:signed(difference) + percent,align:'center'}}
  ];
});
const rise = '#d64268';
const fall = '#148b7b';
const chart = klinecharts.init('chart', {timezone:'Asia/Taipei',layout:[{type:'candle',options:{axisOptions:{scrollZoomEnabled:true}}}],styles:{
  grid:{horizontal:{color:'#e4ebed'},vertical:{color:'#e4ebed'}},
  candle:{bar:{upColor:rise,downColor:fall,upBorderColor:rise,downBorderColor:fall,upWickColor:rise,downWickColor:fall},tooltip:{showRule:'none'}},
  indicator:{bars:[{upColor:rise,downColor:fall,noChangeColor:'#8090aa'}]},
  xAxis:{axisLine:{color:'#e4ebed'},tickText:{color:'#53686e'}},
  yAxis:{axisLine:{color:'#e4ebed'},tickText:{color:'#53686e'}}
}});
new ResizeObserver(() => chart.resize()).observe($('chart'));
function showCandle(row) {
  if (!row) return;
  const time = period.endsWith('分') || period.endsWith('時')
    ? new Date(row.timestamp).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false})
    : dateFormatter.format(row.timestamp);
  const volumeLabel = isFuture(selected) ? '量（口）' : '量';
  const values = [['開',format(row.open)],['高',format(row.high)],['低',format(row.low)],['收',format(row.close)],[volumeLabel,row.volume?.toLocaleString('en-US',{maximumFractionDigits:4}) ?? '—']];
  $('ohlc').innerHTML = '<span>' + time + '</span>' + values.map(([label,value]) => '<span>'+label+' <b>'+value+'</b></span>').join('');
}
function watchSnapshot(symbol,onCandles,setQuote) {
  const futures = isFuture(symbol);
  const hourly = symbol.code === 'TAIEX' && period === '1時';
  const recentHours = new Map();
  const ticker = futures ? 'TAIFEX:TXF1!' : 'TWSE:'+(symbol.code === 'TAIEX' ? 'IX0001' : symbol.code);
  const controller = new AbortController();
  let timer;
  let running = false;
  let history = [];
  $('snapshotPrice').textContent = '讀取延遲行情中';
  $('snapshotMove').textContent = '';
  $('snapshotTime').textContent = '';
  async function refresh() {
    if (document.hidden || running || controller.signal.aborted) return;
    running = true;
    clearTimeout(timer);
    try {
      if ((futures || hourly) && !history.length) {
        try {
          const response = await fetch(hourly ? './data/taiex_hours.json' : './data/tx_daily.json',{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(8000)]),cache:'no-cache'});
          if (response.ok) {
            const saved = await response.json();
            history = hourly ? Object.values(saved).flat() : saved;
          }
          if (controller.signal.aborted) return;
          if (history.length) {
            onCandles(history);
            if (hourly) $('feed').textContent = '證交所 · 歷史小時線';
          }
        } catch {
          if (controller.signal.aborted) return;
        }
      }
      const {rows,hour,delta,percent,caption} = await delayedQuote(ticker,controller.signal,hourly);
      if (controller.signal.aborted) return;
      const latest = rows.at(-1);
      const date = dateFormatter.format(latest.timestamp);
      const time = new Date().toLocaleTimeString('zh-TW',{timeZone:'Asia/Taipei',hour12:false});
      $('snapshotPrice').textContent = (futures ? '台指期日夜盤 ' : '行情 ')+format(latest.close);
      $('snapshotMove').textContent = [delta,percent].every(Number.isFinite) ? signed(delta)+' ('+signed(percent)+'%)' : '—';
      $('snapshotMove').className = delta ? tone(delta) : '';
      $('snapshotTime').textContent = 'TradingView · '+caption+' · 日 K 起始日 '+date+' · 查詢 '+time+'（台北）';
      updateListQuote(symbol.code,latest.close,delta,percent,date+' · '+caption);
      if (hourly) {
        if (hour && hour.timestamp>(history.at(-1)?.timestamp ?? 0)) recentHours.set(hour.timestamp,hour);
        const candles=history.concat([...recentHours.values()].sort((first,second)=>first.timestamp-second.timestamp));
        if (candles.length) onCandles(candles);
        setQuote(latest.close,delta,percent);
        $('feed').textContent = '加權指數 · '+candles.length+' 根小時線';
        return;
      }
      const bars = history.length ? history.concat(rows.filter(row=>row.timestamp>history.at(-1).timestamp)) : rows;
      onCandles(bars);
      if (futures) {
        setQuote(latest.close,delta,percent);
        $('feed').textContent = caption+' · '+bars.length+' 根日 K';
      }
    } catch {
      if (controller.signal.aborted) return;
      $('snapshotPrice').textContent = '行情暫時無法更新';
      $('snapshotMove').textContent = '';
      $('snapshotTime').textContent = '稍後自動重試';
      if (futures) $('feed').textContent = '期貨報價中斷';
    } finally {
      running = false;
      if (!controller.signal.aborted) timer = setTimeout(refresh,60000);
    }
  }
  document.addEventListener('visibilitychange',refresh);
  refresh();
  return () => {
    clearTimeout(timer);
    controller.abort();
    document.removeEventListener('visibilitychange',refresh);
  };
}
function configureUsPreview(us) {
  const showPreview = us;
  const host = $('usPreview');
  document.querySelector('.terminal').classList.toggle('us-preview',showPreview);
  host.hidden = !showPreview;
  $('draw').disabled = showPreview;
  $('manageDrawings').disabled = showPreview;
  $('magnet').disabled = showPreview;
  $('fit').disabled = showPreview;
  $('indicatorSettings').disabled = showPreview || !$('mainIndicators').childElementCount;
  if (!us) {
    host.replaceChildren();
    return false;
  }
  const exchange = nyseArcaEtfs.has(selected.code) ? 'AMEX' : 'NASDAQ';
  const ticker = exchange + ':' + selected.code;
  $('usExternal').href = 'https://www.tradingview.com/symbols/' + exchange + '-' + selected.code + '/';

  const query = new URLSearchParams({
    symbol:ticker, interval:{'1時':'60','1日':'D','1週':'W','1月':'M'}[period], theme:'light',style:'1',
    locale:'zh_TW',timezone:'America/New_York',hideideas:'1',hidesidetoolbar:'0',symboledit:'0'
  });
  const url = 'https://s.tradingview.com/widgetembed/?' + query;
  if (host.firstElementChild?.src !== url) {
    const frame = document.createElement('iframe');
    frame.title = selected.code + ' TradingView 美股圖表';
    frame.sandbox = 'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox';
    frame.referrerPolicy = 'strict-origin-when-cross-origin';
    frame.src = url;
    host.replaceChildren(frame);
  }
  return true;
}
function showSymbol() {
  $('privateHours').hidden = !(selected.market === '台股' && selected.code !== 'TAIEX' && period === '1時');
  $('fileStatus').textContent = '';
  stopLive?.();
  stopSnapshot?.();
  reloadDrawings();
  stopLive = undefined;
  candleHovered = false;
  $('instrument').textContent = selected.name + ' · ' + selected.code;
  $('exchange').textContent = selected.market + ' / ' + selected.currency;
  const live = isLive(selected);
  const us = isUs(selected);
  $('usPanel').hidden = !us;

  const setQuote = (latest,delta,percent) => {
    if (live) updateListQuote(selected.code,latest,delta,percent,'24h · '+new Date().toLocaleTimeString('zh-TW',{timeZone:'Asia/Taipei',hour12:false}));
    $('price').textContent = format(latest);
    const caption = live ? '24h' : (isFuture(selected) || (selected.market === '台股' && period === '1時')) ? '日漲跌' : '盤後';
    $('change').textContent = Number.isFinite(percent) ? signed(delta) + ' (' + signed(percent) + '%) · '+caption : '';
    $('change').className = tone(percent);
  };
  data = [];
  chart.applyNewData(data);
  chart.setBarSpace(Number($('spacing').value));
  chart.scrollToRealTime();
  $('ohlc').replaceChildren();
  $('export').disabled = true;
  $('price').textContent = '—';
  $('change').textContent = '';
  $('snapshot').hidden = live || us;
  $('nightMarket').hidden = selected.code !== 'TAIEX';
  $('twseLink').hidden = isFuture(selected);
  $('twseLink').href = selected.code === 'TAIEX' ? 'https://mis.twse.com.tw/stock/index.jsp' : 'https://mis.twse.com.tw/stock/fibest.jsp?stock='+encodeURIComponent(selected.code);
  if (configureUsPreview(us)) { $('feed').textContent = '美股 · TradingView'; return; }

  const onCandles = rows => {
      const previous = data;
      data = rows;
      const last = previous.at(-1);
      const next = rows.at(-1);
      if (last && next && previous[0].timestamp === rows[0].timestamp &&
          ((previous.length === rows.length && last.timestamp === next.timestamp) ||
           (previous.length + 1 === rows.length && last.timestamp === rows.at(-2).timestamp))) {
        if (next.timestamp !== last.timestamp) chart.updateData(rows.at(-2));
        chart.updateData(next);
      } else chart.applyNewData(rows);
      $('export').disabled = !rows.length;
      if (!candleHovered) showCandle(next);
  };
  const onStatus = status => { $('feed').textContent = status; };
  if (!$('privateHours').hidden) {
    $('snapshot').hidden = true;
    let rows;
    try { rows = JSON.parse(localStorage.getItem('private-hours-' + selected.code)); } catch {}
    if (rows?.length) {
      onCandles(rows);
      $('price').textContent = format(rows.at(-1).close);
      onStatus('私人資料 · ' + rows.length + ' 根小時線');
    } else stopLive = watchStockHours(selected.code,onCandles,setQuote,onStatus);
    return;
  }
  if (live) {
    stopLive = watchKraken(selected.code,period,onCandles,setQuote,onStatus);
    return;
  }
  if (isFuture(selected) || (selected.code === 'TAIEX' && period === '1時')) {
    onStatus('讀取行情中');
    stopSnapshot = watchSnapshot(selected,onCandles,setQuote);
    return;
  }
  let history = [];
  let current;
  function publishDaily() {
    const last = history.at(-1);
    if (!current || period !== '1日' || (last && current.timestamp <= last.timestamp)) {
      onCandles(history);
    } else {
      onCandles([...history,current]);
    }
  }
  stopLive = watchTwse(selected.code,period,rows=>{
    history = rows;
    publishDaily();
  },setQuote,onStatus);
  stopSnapshot = watchSnapshot(selected,rows=>{
    if (period !== '1日') return;
    const latest = rows.at(-1);
    const timestamp = new Date(latest.timestamp).setUTCHours(6,0,0,0);
    current = {...latest,timestamp};
    publishDaily();
  },setQuote);
}
function listButtons(node, labels, current, select) {
  node.replaceChildren(...labels.map(label => {
    const button = document.createElement('button');
    button.textContent = label === '1時' ? '1小時' : label;
    button.setAttribute('aria-pressed',String(label === current));
    button.addEventListener('click', () => select(label));
    return button;
  }));
}
function privateTradeHours(text, code) {
  const lines = text.trim().split(/\r?\n/);
  const cells = line => line.split(',').map(cell=>cell.trim().replace(/^"(.*)"$/, '$1'));
  const header = cells(lines.shift()).map(name=>name.toLowerCase());
  const columns = ['symbol','date','time','price','volume'].map(name=>header.indexOf(name));
  if (columns.includes(-1)) throw new Error('缺少必要欄位，請核對 CSV 標題');
  const hours = new Map();
  for (const [index,line] of lines.entries()) {
    if (!line.trim()) continue;
    const values = cells(line);
    const [symbol,date,time,priceText,volumeText] = columns.map(column=>values[column]);
    if (symbol !== code) continue;
    const stamp = Date.parse(date+'T'+time+'+08:00');
    const price = Number(priceText), volume = Number(volumeText);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?$/.test(time) ||
        !Number.isFinite(stamp) || !Number.isFinite(price) || price<=0 || !volumeText || !Number.isSafeInteger(volume) || volume<0)
      throw new Error('第 '+(index+2)+' 列的時間、成交價或成交量有誤');
    if (time<'09:00:00' || time.slice(0,8)>'13:30:00') continue;
    const timestamp = Math.floor(stamp/3600000)*3600000;
    const bar = hours.get(timestamp) || {timestamp,first:stamp,last:stamp,open:price,high:price,low:price,close:price,volume:0};
    if (stamp<bar.first) { bar.first=stamp; bar.open=price; }
    if (stamp>=bar.last) { bar.last=stamp; bar.close=price; }
    bar.high=Math.max(bar.high,price);
    bar.low=Math.min(bar.low,price);
    bar.volume+=volume;
    hours.set(timestamp,bar);
  }
  if (!hours.size) throw new Error('找不到 '+code+' 的一般交易時段成交資料');
  return [...hours.values()].sort((a,b)=>a.timestamp-b.timestamp);
}
$('tradeFile').onchange = async event => {
  const file = event.target.files[0], symbol = selected;
  event.target.value = '';
  if (!file) return;
  try {
    const rows = privateTradeHours(await file.text(),symbol.code);
    localStorage.setItem('private-hours-'+symbol.code,JSON.stringify(rows));
    if (selected===symbol && period==='1時') showSymbol();
  } catch (error) {
    if (selected===symbol) $('fileStatus').textContent = '匯入失敗：'+error.message;
  }
};
function renderPeriods() {
  const periods = isFuture(selected) ? ['1日'] : isLive(selected) ? Object.keys(krakenIntervals) : isUs(selected) || selected.market === '台股' ? usIntervals : twseIntervals;
  listButtons($('periods'), periods, period, value => {

    period = value;
    showSymbol();
    renderPeriods();
  });
}
function pickSymbol(symbol) {
  if (selected === symbol) return;
  selected = symbol;
  if (isFuture(selected) || (!isLive(selected) && !(isUs(selected) || selected.market === '台股' ? usIntervals : twseIntervals).includes(period))) period = '1日';
  showSymbol();
  renderPeriods();
  renderSymbols();
}
function updateListQuote(code,price,delta,percent,caption) {
  const quote = {price,delta,percent,caption};
  lastQuotes.set(code,quote);
  paintListQuote(quoteRows.get(code),quote);
}
function paintListQuote(cells,quote) {
  if (!cells || !quote) return;
  cells.numeric.firstChild.textContent = format(quote.price);
  cells.status.textContent = quote.caption;
  for (const [cell,value,suffix] of [[cells.delta,quote.delta,''],[cells.percent,quote.percent,'%']]) {
    cell.className = 'movement' + (Number.isFinite(value) && value !== 0 ? ' '+tone(value) : '');
    cell.textContent = Number.isFinite(value) ? signed(value)+suffix : '—';
  }
}
const usQuoteCache = new Map();
const pendingUsQuotes = new Set();
async function refreshUsQuote(symbol) {
  const code = symbol.code;
  if (document.hidden || pendingUsQuotes.has(code) || Date.now() < (usQuoteCache.get(code) || 0)) return;
  pendingUsQuotes.add(code);
  try {
    const exchange = nyseArcaEtfs.has(code) ? 'AMEX' : 'NASDAQ';
    const params = new URLSearchParams({symbol:exchange+':'+code,fields:'close,change,change_abs,update_mode,time,currency'});
    const response = await fetch('https://scanner.tradingview.com/symbol?'+params,{signal:AbortSignal.timeout(8000)});
    if (!response.ok) throw new Error('Quote unavailable');
    const quote = await response.json();
    if (quote.currency !== 'USD' || ![quote.close,quote.change_abs,quote.change].every(Number.isFinite)) throw new Error('Incomplete quote');
    const delay = /^delayed_streaming_(\d+)$/.exec(quote.update_mode || '');
    const caption = delay ? '延遲 '+ Math.ceil(Number(delay[1])/60)+' 分鐘' : '美股行情';
    const date = Number.isFinite(quote.time) ? new Date(quote.time*1000).toLocaleDateString('zh-TW',{timeZone:'America/New_York',month:'numeric',day:'numeric'})+' · ' : '';
    updateListQuote(code,quote.close,quote.change_abs,quote.change,date+caption);
    usQuoteCache.set(code,Date.now()+60000);
  } catch {
    const cells = quoteRows.get(code);
    if (cells) cells.status.textContent = lastQuotes.has(code) ? '更新中斷' : '報價暫未取得';
    usQuoteCache.set(code,Date.now()+15000);
  } finally {
    pendingUsQuotes.delete(code);
  }
}
function refreshVisibleUsQuotes() {
  for (const symbol of instruments) if (isUs(symbol) && quoteRows.has(symbol.code)) refreshUsQuote(symbol);
}
document.addEventListener('visibilitychange',refreshVisibleUsQuotes);
setInterval(refreshVisibleUsQuotes,60000);

function renderSymbols() {
  quoteRows.clear();
  const query = $('search').value.trim().toLowerCase();
  const matches = instruments.filter(symbol => {
    const inGroup = group === '全部' || symbol.market === group || (group === '自選' && favorites.has(symbol.code));
    return inGroup && (symbol.code + ' ' + symbol.name + (symbol.code === 'TAIEX' ? ' 台灣加權指數 發行量加權股價指數 ^TWII' : '')).replaceAll('臺','台').toLowerCase().includes(query.replaceAll('臺','台'));
  });
  $('symbols').replaceChildren();
  if (!matches.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = '找不到符合的商品';
    $('symbols').append(empty);
  }
  for (const symbol of matches.slice(0,resultLimit)) {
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
    const identity = document.createElement('span');
    const code = document.createElement('b');
    const name = document.createElement('small');
    code.textContent = symbol.code;
    name.textContent = symbol.name;
    identity.className = 'identity';
    identity.append(code,name);
    const numeric = document.createElement('span');
    numeric.className = 'numeric';
    numeric.textContent = isLive(symbol) ? 'Kraken' : isUs(symbol) ? '—' : symbol.close ? format(symbol.close) : '證交所';
    const status = document.createElement('small');
    status.textContent = isLive(symbol) ? '即時' : isUs(symbol) ? '讀取報價' : symbol.date ? symbol.date + ' 盤後' : '盤後';
    if (isFuture(symbol)) {
      numeric.textContent = '台指期';
      status.textContent = '日夜盤';
    }
    numeric.append(status);
    const movement = (value,suffix='') => {
      const cell = document.createElement('span');
      cell.className = 'movement' + (Number.isFinite(value) && value !== 0 ? ' ' + tone(value) : '');
      cell.textContent = Number.isFinite(value) ? (value === 0 ? format(value) : signed(value)) + suffix : '—';
      return cell;
    };
    const cells = {numeric,status,delta:movement(symbol.delta),percent:movement(symbol.percent,'%')};
    quoteRows.set(symbol.code,cells);
    paintListQuote(cells,lastQuotes.get(symbol.code));
    row.append(star,pick);
    pick.append(identity,numeric,cells.delta,cells.percent);
    pick.addEventListener('click',() => pickSymbol(symbol));
    if (isUs(symbol)) refreshUsQuote(symbol);
    $('symbols').append(row);
  }
  if (matches.length > resultLimit) {
    const more = document.createElement('button');
    more.textContent = '顯示更多（' + resultLimit + ' / ' + matches.length + '）';
    more.addEventListener('click',() => { resultLimit += 50; renderSymbols(); });
    $('symbols').append(more);
  }
}
function renderGroups() {
  listButtons($('markets'),groups,group,value => {
    group = value;
    resultLimit = 50;
    renderGroups();
    renderSymbols();
  });
}
function loadIndicatorSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem('pulse-indicators'));
    if (Array.isArray(saved?.main) && Array.isArray(saved?.panes)) return saved;
  } catch {}
  return {main:['MA'],panes:['VOL']};
}
const indicatorSettings = loadIndicatorSettings();
const indicatorPanes = new Map();
const mainCandidates = ['MA','EMA','SMA','BOLL','SAR','BBI','DMA'];
const displayNames = {MA:'MA 均線',EMA:'EMA 指數均線',BOLL:'BOLL 布林通道',VOL:'VOL 成交量',RSI:'RSI 相對強弱',MACD:'MACD 指數平滑異同均線',KDJ:'KDJ 隨機指標'};
const favoriteIndicators = new Set(Array.isArray(indicatorSettings.favorites) ? indicatorSettings.favorites : []);
function filterIndicators() {
  const query = $('indicatorSearch').value.trim().toLowerCase();
  const filter = $('indicatorFilter').value;
  let visible = 0;
  let active = 0;
  for (const row of document.querySelectorAll('.indicatorEntry')) {
    const checked = row.querySelector('input').checked;
    if (checked) active++;
    row.hidden = !row.textContent.toLowerCase().includes(query) ||
      (filter === 'active' && !checked) || (filter === 'favorite' && !favoriteIndicators.has(row.dataset.name));
    if (!row.hidden) visible++;
  }
  $('indicatorCount').textContent = '顯示 '+visible+' 項 · 已開啟 '+active+' 項';
}
$('indicatorFilter').addEventListener('change',filterIndicators);
$('indicatorSearch').addEventListener('input',filterIndicators);
function setupIndicators() {
  const supported = klinecharts.getSupportedIndicators();
  for (const [target, placement, candidates] of [
    ['mainIndicators','main',mainCandidates.filter(name => supported.includes(name))],
    ['paneIndicators','panes',supported.filter(name => !mainCandidates.includes(name)).sort()]
  ]) {
    for (const name of candidates) {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = indicatorSettings[placement].includes(name);
      const toggle = enabled => {
        if (placement === 'main') {
          if (enabled) chart.createIndicator(name,true,{id:'candle_pane'});
          else chart.removeIndicator('candle_pane',name);
        } else {
          if (enabled) indicatorPanes.set(name,chart.createIndicator(name));
          else {
            const pane = indicatorPanes.get(name);
            if (pane) chart.removeIndicator(pane);
            indicatorPanes.delete(name);
          }
          $('chart').style.minHeight = indicatorPanes.size > 2 ? (380 + indicatorPanes.size * 112)+'px' : '';
        }
      };
      if (input.checked) toggle(true);
      input.addEventListener('change',() => {
        toggle(input.checked);
        filterIndicators();
        indicatorSettings[placement] = indicatorSettings[placement].filter(value => value !== name);
        if (input.checked) indicatorSettings[placement].push(name);
        try { localStorage.setItem('pulse-indicators',JSON.stringify(indicatorSettings)); } catch {}
      });
      label.append(input,displayNames[name] || name);
      const row = document.createElement('div');
      row.className = 'indicatorEntry';
      row.dataset.name = name;
      const star = document.createElement('button');
      star.type = 'button';
      star.setAttribute('aria-label','收藏 '+name);
      function refreshStar() {
        star.textContent = favoriteIndicators.has(name) ? '★' : '☆';
        star.setAttribute('aria-pressed',String(favoriteIndicators.has(name)));
      }
      refreshStar();
      star.addEventListener('click',() => {
        if (favoriteIndicators.has(name)) favoriteIndicators.delete(name);
        else favoriteIndicators.add(name);
        indicatorSettings.favorites = [...favoriteIndicators];
        try { localStorage.setItem('pulse-indicators',JSON.stringify(indicatorSettings)); } catch {}
        refreshStar();
        filterIndicators();
      });
      row.append(label,star);
      $(target).append(row);
    }
  }
}
function renderDrawingManager() {
  const list = $('drawingList');
  list.replaceChildren();
  const items = Object.entries(drawings[drawContext] || {});
  if (!items.length) {
    list.textContent = '這張圖目前沒有畫線';
    return;
  }
  for (const [index,[id,item]] of items.entries()) {
    const row = document.createElement('div');
    row.className = 'drawingRow';
    const label = document.createElement('strong');
    label.textContent = (drawingLabel(item.name) || item.name) + ' ' + (index+1);
    row.append(label);
    const action = (text,callback) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = text;
      button.setAttribute('aria-label',label.textContent+' '+text);
      button.addEventListener('click',callback);
      row.append(button);
    };
    action(item.visible === false ? '顯示' : '隱藏',() => {
      item.visible = item.visible === false;
      chart.overrideOverlay({id,visible:item.visible});
      saveDrawings();
      renderDrawingManager();
    });
    action(item.lock ? '解鎖' : '鎖定',() => {
      item.lock = !item.lock;
      chart.overrideOverlay({id,lock:item.lock});
      saveDrawings();
      renderDrawingManager();
    });
    action('刪除',() => {
      chart.removeOverlay({id});
      renderDrawingManager();
    });
    list.append(row);
  }
}
const drawingLabel = name => [...$('draw').options].find(option => option.value === name)?.textContent;
for (const [button,dialog] of [['indicatorSettings','indicatorDialog'],['manageDrawings','drawingDialog']]) {
  $(button).addEventListener('click',() => {
    if (dialog === 'drawingDialog') renderDrawingManager();
    else filterIndicators();
    $(dialog).showModal();
  });
}

function saveDrawings() {
  try { localStorage.setItem('pulse-drawings',JSON.stringify(drawings)); } catch {}
}
function drawingConfig(name, id) {
  const key = drawContext;
  const save = ({overlay}) => {
    if (!restoringDrawings && overlay.points.length === drawingSteps[name]) {
      drawings[key] ??= {};
      drawings[key][id] = {name,points:overlay.points.map(({timestamp,value}) => ({timestamp,value})),lock:overlay.lock,visible:overlay.visible};
      saveDrawings();
    }
    return false;
  };
  return {
    name,id,onPressedMoveEnd:save,
    onDrawEnd:event => {
      save(event);
      drawing = null;
      $('draw').value = '';
      updateDrawingRail();
      $('chartHint').textContent = '畫線已儲存';
      return false;
    },
    onRemoved:() => {
      if (!restoringDrawings && drawings[key]?.[id]) {
        delete drawings[key][id];
        saveDrawings();
      }
      return false;
    }
  };
}
function reloadDrawings() {
  restoringDrawings = true;
  clearDrawings();
  drawContext = selected.code + ':' + period;
  for (const [id,item] of Object.entries(drawings[drawContext] || {})) {
    if (!Object.hasOwn(drawingSteps,item?.name) || !Array.isArray(item.points)) continue;
    chart.createOverlay({...drawingConfig(item.name,id),points:item.points,lock:Boolean(item.lock),visible:item.visible !== false},'candle_pane');
  }
  restoringDrawings = false;
}
function updateDrawingRail() {
  for (const button of $('drawingRail').children) button.setAttribute('aria-pressed',String(button.dataset.tool === $('draw').value));
}
function clearDrawings() {
  chart.removeOverlay();
  if (!restoringDrawings) {
    delete drawings[drawContext];
    saveDrawings();
  }
  drawing = null;
  $('draw').value = '';
  updateDrawingRail();
  $('chartHint').textContent = chartHint;
}
$('search').addEventListener('input',() => { resultLimit = 50; renderSymbols(); });
$('chartType').addEventListener('change',() => chart.setStyles({candle:{type:$('chartType').value}}));
$('axis').addEventListener('change',() => chart.setStyles({yAxis:{type:$('axis').value}}));
$('spacing').addEventListener('input',() => chart.setBarSpace(Number($('spacing').value)));
$('fit').addEventListener('click',() => {
  $('spacing').value = period === '1月' ? '12' : '7';
  chart.setBarSpace(Number($('spacing').value));
  chart.scrollToRealTime();
});
$('chartHint').textContent = chartHint;
$('draw').addEventListener('change',() => {
  if (drawing) chart.removeOverlay({id:drawing});
  drawing = null;
  const value = $('draw').value;
  updateDrawingRail();
  if (value === 'clear') { clearDrawings(); return; }
  if (!value) { $('chartHint').textContent = chartHint; return; }
  $('chartHint').textContent = '在主圖選擇 ' + drawingSteps[value] + ' 個點';
  const id = crypto.randomUUID();
  drawing = chart.createOverlay({...drawingConfig(value,id),mode:$('magnet').getAttribute('aria-pressed') === 'true' ? 'weak_magnet' : 'normal'},'candle_pane');
});
$('magnet').addEventListener('click',() => {
  const enabled = $('magnet').getAttribute('aria-pressed') !== 'true';
  $('magnet').setAttribute('aria-pressed',String(enabled));
  if (drawing) chart.overrideOverlay({id:drawing,mode:enabled ? 'weak_magnet' : 'normal'});
});
const shortcuts = {'':'⌖',segment:'╱',horizontalStraightLine:'━',verticalStraightLine:'┃',rayLine:'↗',fibonacciLine:'≋',priceChannelLine:'⫽',priceRectangle:'▱',priceMeasure:'↔',clear:'×'};
for (const [tool,glyph] of Object.entries(shortcuts)) {
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.tool = tool;
  button.textContent = glyph;
  const label = tool ? [...$('draw').options].find(option => option.value === tool).textContent : '游標';
  button.title = label;
  button.setAttribute('aria-label',label);
  button.addEventListener('click',() => {
    $('draw').value = tool;
    $('draw').dispatchEvent(new Event('change'));
  });
  $('drawingRail').append(button);
}
updateDrawingRail();
const fullscreen = $('fullscreen');
fullscreen.hidden = !document.fullscreenEnabled;
fullscreen.addEventListener('click',async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.querySelector('.terminal').requestFullscreen();
  } catch { $('chartHint').textContent = '此瀏覽器無法開啟全螢幕'; }
});
document.addEventListener('fullscreenchange',() => {
  fullscreen.textContent = document.fullscreenElement ? '離開全螢幕' : '全螢幕';
});
$('export').addEventListener('click',() => {
  const rows = data.map(row => [new Date(row.timestamp).toISOString(),...['open','high','low','close'].map(key => row[key].toFixed(2)),row.volume].join(','));
  const url = URL.createObjectURL(new Blob(['\ufeffdate,open,high,low,close,volume\r\n',rows.join('\r\n')],{type:'text/csv;charset=utf-8'}));
  const anchor = document.createElement('a');
  anchor.href = url;
  const source = !$('privateHours').hidden ? 'private' : isLive(selected) ? 'kraken' : isFuture(selected) ? 'tradingview' : 'twse';
  anchor.download = selected.code + '-' + period + '-' + source + '.csv';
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
chart.subscribeAction('onCrosshairChange', event => {
  candleHovered = Boolean(event?.kLineData);
  showCandle(event?.kLineData || data.at(-1));
});
$('nightMarket').onclick = () => pickSymbol(instruments.find(isFuture));

try { setupIndicators(); } catch (error) {
  $('indicatorSettings').disabled = true;
  console.error('Indicator initialization failed',error);
}
showSymbol();
renderPeriods();
renderGroups();
renderSymbols();
loadTwseCatalog().then(({catalog,indexQuote}) => {
  if (indexQuote) Object.assign(instruments.find(item=>item.code==='TAIEX'),indexQuote);
  const existing = new Map(instruments.map(symbol => [symbol.code,symbol]));
  for (const symbol of catalog) {
    if (existing.has(symbol.code)) Object.assign(existing.get(symbol.code),symbol);
    else instruments.push(symbol);
  }
  $('catalog').textContent = '證交所盤後清單 · ' + catalog.length.toLocaleString() + ' 檔';
  renderSymbols();
}).catch(() => { $('catalog').textContent = '證交所盤後清單暫時無法載入'; });
