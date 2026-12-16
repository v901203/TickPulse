'use strict';

const krakenIntervals = {'1分':1,'5分':5,'15分':15,'1時':60,'4時':240,'1日':1440,'1週':10080,'1月':1440};

function watchKraken(code, period, onCandles, onQuote, onStatus) {
  const interval = krakenIntervals[period];
  const symbol = code + '/USD';
  const pair = (code === 'BTC' ? 'XBT' : code) + 'USD';
  const url = 'https://api.kraken.com/0/public/OHLC?' + new URLSearchParams({pair,interval});
  const controller = new AbortController();
  const daily = new Map();
  let socket;
  let retry;
  let watchdog;
  let retryDelay = 1000;
  let receivedHistory = false;
  let receivedCandles = false;

  function publish() {
    const ordered = [...daily.values()].sort((a,b) => a.timestamp - b.timestamp);
    const overflow = Math.max(0,ordered.length - 1500);
    for (const row of ordered.splice(0,overflow)) daily.delete(row.timestamp);
    if (period !== '1月') {
      onCandles(ordered);
      return;
    }
    const months = new Map();
    for (const row of ordered) {
      const date = new Date(row.timestamp);
      const timestamp = Date.UTC(date.getUTCFullYear(),date.getUTCMonth(),1);
      const month = months.get(timestamp);
      if (month) {
        month.high = Math.max(month.high,row.high);
        month.low = Math.min(month.low,row.low);
        month.close = row.close;
        month.volume += row.volume;
      } else months.set(timestamp,{...row,timestamp});
    }
    onCandles([...months.values()]);
  }

  async function loadHistory(streamed) {
    const response = await fetch(url,{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(10000)])});
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const payload = await response.json();
    const rows = Object.entries(payload.result || {}).find(([key]) => key !== 'last')?.[1];
    if (!Array.isArray(rows) || !rows.length) throw new Error('Empty history');
    if (controller.signal.aborted) return;
    for (const [time,open,high,low,close,,volume] of rows) {
      const timestamp = time * 1000;
      if (!streamed.has(timestamp)) daily.set(timestamp,{timestamp,open:+open,high:+high,low:+low,close:+close,volume:+volume});
    }
    receivedHistory = true;
    publish();
    onStatus(receivedCandles ? 'Kraken 即時行情' : 'Kraken 歷史資料 · 等待串流');
  }

  function connect() {
    if (controller.signal.aborted) return;
    receivedCandles = false;
    onStatus(daily.size ? 'Kraken · 重新連線中' : 'Kraken · 連線中');
    const streamed = new Set();
    loadHistory(streamed).catch(() => {
      if (!controller.signal.aborted && !receivedCandles && daily.size === 0) onStatus('Kraken · 歷史資料暫時無法載入');
    });
    socket = new WebSocket('wss://ws.kraken.com/v2');
    const resetTimeout = () => {
      clearTimeout(watchdog);
      watchdog = setTimeout(() => socket.close(),15000);
    };
    resetTimeout();
    socket.addEventListener('open',() => {
      socket.send(JSON.stringify({method:'subscribe',params:{channel:'ohlc',symbol:[symbol],interval}}));
      socket.send(JSON.stringify({method:'subscribe',params:{channel:'ticker',symbol:[symbol]}}));
    });
    socket.addEventListener('message',event => {
      if (controller.signal.aborted) return;
      resetTimeout();
      const message = JSON.parse(event.data);
      if (message.method === 'subscribe' && message.success === false) {
        socket.close();
        return;
      }
      if (message.channel === 'ticker') {
        const quote = message.data.find(row => row.symbol === symbol);
        if (quote && Number.isFinite(quote.last)) onQuote(quote.last,quote.change,quote.change_pct);
      }
      if (message.channel !== 'ohlc') return;
      retryDelay = 1000;
      for (const row of message.data) {
        const timestamp = Date.parse(row.interval_begin);
        if (row.symbol !== symbol || row.interval !== interval || !Number.isFinite(timestamp)) continue;
        streamed.add(timestamp);
        daily.set(timestamp,{timestamp,open:row.open,high:row.high,low:row.low,close:row.close,volume:row.volume});
      }
      receivedCandles = daily.size > 0;
      if (receivedCandles) {
        publish();
        onStatus(receivedHistory ? 'Kraken 即時行情' : 'Kraken 即時行情 · 歷史載入中');
      }
    });
    socket.addEventListener('close',() => {
      clearTimeout(watchdog);
      if (controller.signal.aborted) return;
      onStatus(daily.size ? 'Kraken · 串流中斷，顯示最後資料' : 'Kraken · 無法連線');
      retry = setTimeout(connect,retryDelay);
      retryDelay = Math.min(retryDelay * 2,30000);
    });
  }

  connect();
  return () => {
    controller.abort();
    clearTimeout(retry);
    clearTimeout(watchdog);
    socket?.close();
  };
}

const twseIntervals = ['1分','1時','1日','1週','1月'];

function watchTwIntraday(code,period,key,onCandles,onQuote,onStatus) {
  const minutes = period === '1分' ? 1 : 60;
  const label = minutes+' 分 K';
  const symbol = code === 'TAIEX' ? 'IX0001' : code;
  const controller = new AbortController();
  const candles = new Map();
  let timer;
  const futures = code === 'TXF1!';
  const historyLoaded = new Set();
  async function load(source,session) {
    const historical = source === 'historical';
    const market = futures ? 'futopt' : 'stock';
    const ticker = futures && historical ? 'TXF' : symbol;
    const params = new URLSearchParams({timeframe:minutes});
    if (futures && historical) params.set('contractMonth','1!');
    if (session === 'afterhours') params.set('session',session);
    const url = 'https://api.fugle.tw/marketdata/v1.0/'+market+'/'+source+'/candles/'+encodeURIComponent(ticker)+'?'+params;
    const response = await fetch(url,{
      headers:{'X-API-KEY':key},cache:'no-store',redirect:'error',
      signal:AbortSignal.any([controller.signal,AbortSignal.timeout(10000)])
    });
    if (response.status === 404) return;
    if ([401,403].includes(response.status)) throw new Error('金鑰無效或權限不足');
    if (response.status === 429) throw new Error('已達查詢上限');
    if (!response.ok) throw new Error('無法載入分 K');
    const result = await response.json();
    const matches = futures ? (historical ? result.product === 'TXF' : result.symbol?.startsWith('TXF')) : result.symbol === symbol;
    if (!matches || !Array.isArray(result.data)) throw new Error('行情格式異常');
    for (const bar of result.data) {
      const timestamp = Date.parse(bar.date);
      const {open,high,low,close,volume} = bar;
      if (Number.isFinite(timestamp) && [open,high,low,close].every(Number.isFinite)) {
        candles.set(timestamp,{timestamp,open,high,low,close,volume:volume ?? 0});
      }
    }
  }
  async function refresh() {
    let issue = '';
    if (document.hidden) {
      timer = setTimeout(refresh,minutes === 1 ? 15000 : 60000);
      return;
    }
    for (const session of futures ? ['regular','afterhours'] : ['regular']) {
      for (const source of historyLoaded.has(session) ? ['intraday'] : ['historical','intraday']) {
        try {
          await load(source,session);
          if (source === 'historical') historyLoaded.add(session);
        } catch (error) {
          issue = error.name === 'Error' ? error.message : '行情連線失敗';
        }
        if (controller.signal.aborted) return;
      }
    }
    const rows = [...candles.values()].sort((first,second)=>first.timestamp-second.timestamp);
    if (rows.length) {
      onCandles(rows);
      const close = rows.at(-1).close;
      const prior = rows.at(-2)?.close;
      onQuote(close,prior ? close-prior : null,prior ? (close/prior-1)*100 : null);
    }
    onStatus('富果 · '+(issue || (rows.length ? label : '暫無分 K')));
    timer = setTimeout(refresh,minutes === 1 ? 15000 : 60000);
  }
  onStatus('富果 · 讀取'+label);
  refresh();
  return () => { controller.abort(); clearTimeout(timer); };
}

function watchTwse(code, period, onCandles, onQuote, onStatus) {
  const controller = new AbortController();
  const [year, month] = new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Taipei'}).split('-').map(Number);
  const requests = Array.from({length:12},(_,offset) => {
    const date = new Date(Date.UTC(year,month - 1 - offset,1));
    return date.toISOString().slice(0,10).replaceAll('-','');
  });
  const rows = [];
  let loaded = 0;
  onStatus('證交所 · 載入日線');
  async function loadMonth(date) {
    const index = code === 'TAIEX';
    const query = new URLSearchParams({date,response:'json'});
    if (!index) query.set('stockNo',code);
    const path = index ? 'TAIEX/MI_5MINS_HIST' : 'afterTrading/STOCK_DAY';
    const response = await fetch('https://www.twse.com.tw/rwd/zh/'+path+'?' + query,
      {signal:AbortSignal.any([controller.signal,AbortSignal.timeout(8000)])});
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const payload = await response.json();
    if (!Array.isArray(payload.data)) return [];
    const value = text => Number(text.replaceAll(',',''));
    return payload.data.flatMap(fields => {
      const [date,open,high,low,close] = index ? fields : [fields[0],...fields.slice(3,7)];
      const [roc,month,day] = date.split('/').map(Number);
      const row = {timestamp:Date.UTC(roc+1911,month-1,day,6),open:value(open),high:value(high),low:value(low),close:value(close)};
      if (!index) row.volume = value(fields[1]);
      return Object.values(row).every(Number.isFinite) ? [row] : [];
    });
  }
  function publish() {
    if (controller.signal.aborted || !rows.length) return;
    rows.sort((a,b) => a.timestamp - b.timestamp);
    const close = rows.at(-1).close;
    const previous = rows.at(-2)?.close;
    onQuote(close,previous ? close - previous : null,previous ? (close / previous - 1) * 100 : null);
    if (period === '1日') {
      onCandles([...rows]);
      return;
    }
    const buckets = new Map();
    for (const row of rows) {
      const date = new Date(row.timestamp);
      const timestamp = period === '1週'
        ? row.timestamp - (date.getUTCDay() + 6) % 7 * 86400000
        : Date.UTC(date.getUTCFullYear(),date.getUTCMonth(),1,6);
      const bar = buckets.get(timestamp);
      if (bar) {
        bar.high = Math.max(bar.high,row.high);
        bar.low = Math.min(bar.low,row.low);
        bar.close = row.close;
        if (Number.isFinite(row.volume)) bar.volume += row.volume;
      } else buckets.set(timestamp,{...row,timestamp});
    }
    onCandles([...buckets.values()]);
  }
  async function load() {
    for (let start = 0; start < requests.length && !controller.signal.aborted; start += 3) {
      const results = await Promise.allSettled(requests.slice(start,start+3).map(loadMonth));
      if (controller.signal.aborted) return;
      for (const result of results) {
        if (result.status === 'fulfilled') {
          loaded++;
          rows.push(...result.value);
        }
      }
      publish();
    }
    if (controller.signal.aborted) return;
    onStatus(rows.length ? (loaded === requests.length ? '證交所 · 盤後日線' : '證交所 · 部分歷史資料') : '證交所 · 暫時無法載入');
  }
  load();
  return () => controller.abort();
}

async function loadTwseCatalog() {
  const url = 'https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?type=ALLBUT0999&response=json';
  const response = await fetch(url,{signal:AbortSignal.timeout(8000)});
  if (!response.ok) throw new Error('TWSE HTTP ' + response.status);
  const payload = await response.json();
  const date = String(payload.date || '').replace(/^(\d{4})(\d{2})(\d{2})$/,'$1/$2/$3');
  const table = payload.tables?.find(table => table.fields?.includes('證券代號') && table.fields.includes('收盤價'));
  if (!table?.data?.length) throw new Error('Missing TWSE market table');
  const column = name => table.fields.indexOf(name);
  const codeIndex = column('證券代號');
  const nameIndex = column('證券名稱');
  const closeIndex = column('收盤價');
  const signIndex = column('漲跌(+/-)');
  const changeIndex = column('漲跌價差');
  const indexTable = payload.tables.find(item => item.fields?.includes('收盤指數'));
  const indexRow = indexTable?.data?.find(row => row[0] === '發行量加權股價指數');
  let indexQuote;
  if (indexRow) {
    const field = label => String(indexRow[indexTable.fields.indexOf(label)] ?? '').replace(/<[^>]*>/g,'').replaceAll(',','').trim();
    const sign = field('漲跌(+/-)');
    const close = Number(field('收盤指數'));
    const signedField = label => {
      const raw = field(label);
      if (!raw || !Number.isFinite(Number(raw))) return null;
      if (Number(raw) === 0) return 0;
      return ['+','-'].includes(sign) ? Math.abs(Number(raw)) * (sign === '-' ? -1 : 1) : null;
    };
    if (Number.isFinite(close) && close > 0) indexQuote = {code:'TAIEX',close,date,delta:signedField('漲跌點數'),percent:signedField('漲跌百分比(%)')};
  }
  const catalog = table.data.flatMap(row => {
    const code = row[codeIndex];
    const name = row[nameIndex];
    if (typeof code !== 'string' || !/^\d{4,6}[A-Z]?$/.test(code) || typeof name !== 'string') return [];
    const close = Number(String(row[closeIndex] ?? '').replaceAll(',',''));
    const sign = String(row[signIndex] ?? '').replace(/<[^>]*>/g,'').trim();
    const changeText = String(row[changeIndex] ?? '').replaceAll(',','').trim();
    const amount = /^\d+(\.\d+)?$/.test(changeText) ? Number(changeText) : null;
    const delta = amount === 0 ? 0 : amount !== null && ['+','-'].includes(sign) ? amount * (sign === '-' ? -1 : 1) : null;
    const previous = delta === null ? 0 : close - delta;
    return [{code,name,market:'台股',currency:'TWD',close:close>0?close:null,date,delta,percent:close>0 && previous>0 ? delta / previous * 100 : null}];
  });
  return {catalog,indexQuote};
}

function watchLocalTwseSnapshot(code,onSnapshot,onStatus) {
  const controller = new AbortController();
  let timer;
  let lastTimestamp = 0;
  let running = false;
  let supported = true;
  async function poll() {
    if (controller.signal.aborted || document.hidden || running || !supported) return;
    running = true;
    try {
      const response = await fetch('./api/twse-snapshot?code='+encodeURIComponent(code),{
        cache:'no-store',signal:AbortSignal.any([controller.signal,AbortSignal.timeout(8500)])
      });
      if (response.status === 404 && !response.headers.get('content-type')?.includes('application/json')) {
        supported = false;
        onStatus('請用本機行情服務，或開啟證交所即時頁');
        return;
      }
      if (!response.ok) throw new Error('Snapshot unavailable');
      const {quote} = await response.json();
      if (controller.signal.aborted || !quote?.timestamp || quote.timestamp < lastTimestamp) return;
      lastTimestamp = quote.timestamp;
      const time = new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',dateStyle:'short',timeStyle:'medium',hour12:false}).format(quote.timestamp);
      const fresh = Math.abs(Date.now()-quote.timestamp)<30000;
      onSnapshot(quote,time,fresh);
    } catch {
      if (!controller.signal.aborted) onStatus(lastTimestamp?'更新中斷，保留上一筆':'暫時無法取得成交快照');
    } finally {
      running = false;
      if (!controller.signal.aborted && supported && !document.hidden) timer=setTimeout(poll,10000);
    }
  }
  function visibility() {
    clearTimeout(timer);
    if (!document.hidden) poll();
  }
  document.addEventListener('visibilitychange',visibility);
  poll();
  return () => {
    controller.abort();
    clearTimeout(timer);
    document.removeEventListener('visibilitychange',visibility);
  };
}

function watchFugleQuote(code,key,onSnapshot,onStatus) {
  const controller = new AbortController();
  const formatTime = new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',dateStyle:'short',timeStyle:'medium',hour12:false});
  let timer;
  let running = false;
  let stopped = false;
  let shown = false;
  async function poll() {
    if (running || stopped || controller.signal.aborted || document.hidden) return;
    running = true;
    let delay = 10000;
    try {
      const url = 'https://api.fugle.tw/marketdata/v1.0/stock/intraday/quote/'+encodeURIComponent(code);
      const response = await fetch(url,{
        headers:{'X-API-KEY':key},cache:'no-store',redirect:'error',
        signal:AbortSignal.any([controller.signal,AbortSignal.timeout(8000)])
      });
      if (controller.signal.aborted) return;
      if (response.status === 401 || response.status === 403) {
        stopped = true;
        onStatus('金鑰無效或沒有此行情權限',true);
        return;
      }
      if (response.status === 429) {
        delay = 60000;
        onStatus('已達查詢上限，約一分鐘後重試');
        return;
      }
      if (!response.ok) throw new Error('Quote unavailable');
      const quote = await response.json();
      if (controller.signal.aborted) return;
      const trade = quote.lastTrade?.price ?? quote.closePrice;
      const timestamp = (quote.lastTrade?.time ?? quote.closeTime) / 1000;
      if (quote.symbol !== code || !Number.isFinite(trade) || trade <= 0 || !Number.isFinite(timestamp) || timestamp <= 0) {
        onStatus('富果目前沒有這檔商品的成交資料');
        return;
      }
      const fresh = !quote.isClose && Math.abs(Date.now()-timestamp) < 30000;
      onSnapshot({trade,timestamp,previousClose:quote.previousClose},formatTime.format(timestamp),fresh);
      shown = true;
    } catch {
      if (!controller.signal.aborted) onStatus(shown ? '富果更新中斷，保留上一筆成交' : '暫時無法連線到富果');
    } finally {
      running = false;
      if (!stopped && !controller.signal.aborted && !document.hidden) timer = setTimeout(poll,delay);
    }
  }
  function visibility() {
    clearTimeout(timer);
    if (!document.hidden) poll();
  }
  document.addEventListener('visibilitychange',visibility);
  poll();
  return () => {
    controller.abort();
    clearTimeout(timer);
    document.removeEventListener('visibilitychange',visibility);
  };
}
const usIntervals = {'1時':'1h','1日':'1day','1週':'1week','1月':'1month'};
function watchUsStock(code,period,key,onCandles,onQuote,onStatus) {
  const controller = new AbortController();
  onStatus('Twelve Data · 載入美股');
  async function load() {
    const query = new URLSearchParams({symbol:code,interval:usIntervals[period],outputsize:'300',country:'United States'});
    if (period === '1時') query.set('timezone','UTC');
    const response = await fetch('https://api.twelvedata.com/time_series?'+query,{
      headers:{Authorization:'apikey '+key},cache:'no-store',redirect:'error',
      signal:AbortSignal.any([controller.signal,AbortSignal.timeout(10000)])
    });
    const payload = await response.json();
    if (controller.signal.aborted) return;
    const errorCode = Number(payload.code || response.status);
    if ([401,403].includes(errorCode)) { onStatus('Twelve Data · 金鑰無效或方案未開放'); return; }
    if (errorCode === 429) { onStatus('Twelve Data · 已達查詢上限'); return; }
    if (!response.ok || payload.meta?.symbol !== code || payload.meta.currency !== 'USD' || !Array.isArray(payload.values)) {
      onStatus('Twelve Data · 暫無此商品資料');
      return;
    }
    const rows = payload.values.flatMap(item => {
      const timestamp = Date.parse(period === '1時' ? item.datetime.replace(' ','T')+'Z' : item.datetime+'T12:00:00Z');
      const {open,high,low,close,volume} = item;
      const prices = [open,high,low,close].map(Number);
      if (!Number.isFinite(timestamp) || !prices.every(value => Number.isFinite(value) && value > 0)) return [];
      return [{timestamp,open:prices[0],high:prices[1],low:prices[2],close:prices[3],volume:Number(volume)||0}];
    }).sort((a,b) => a.timestamp-b.timestamp);
    if (!rows.length) { onStatus('Twelve Data · 暫無 K 線'); return; }
    onCandles(rows);
    const close = rows.at(-1).close;
    const previous = rows.at(-2)?.close;
    onQuote(close,previous ? close-previous : null,previous ? (close/previous-1)*100 : null);
    onStatus('Twelve Data · 美股 '+period+'線');
  }
  load().catch(() => { if (!controller.signal.aborted) onStatus('Twelve Data · 暫時無法連線'); });
  return () => controller.abort();
}
