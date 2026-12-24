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

const twseIntervals = ['1日','1週','1月'];
const usIntervals = ['1時',...twseIntervals];

async function delayedQuote(ticker,signal,hourly=false) {
  const fields = ['time','open','high','low','close','volume'];
  const suffixes = ticker === 'TAIFEX:TXF1!' ? ['[2]','[1]',''] : [''];
  const columns = suffixes.flatMap(suffix=>fields.map(field=>field+suffix));
  if (hourly) columns.push(...fields.slice(0,5).map(field=>field+'|60'));
  const params = new URLSearchParams({symbol:ticker,fields:[...columns,'change','change_abs','update_mode'].join(',')});
  const response = await fetch('https://scanner.tradingview.com/symbol?'+params,{
    signal:AbortSignal.any([signal,AbortSignal.timeout(10000)]),cache:'no-store'
  });
  if (!response.ok) throw new Error('報價連線失敗');
  const quote = await response.json();
  const rows = [];
  for (const suffix of suffixes) {
    const [time,open,high,low,close,volume] = fields.map(field=>quote[field+suffix]);
    if (![time,open,high,low,close].every(Number.isFinite)) continue;
    rows.push({timestamp:time*1000,open,high,low,close,volume:volume ?? undefined});
  }
  if (!rows.length || rows.at(-1).timestamp !== quote.time*1000) throw new Error('暫無最新報價');
  const delay = /^delayed_streaming_(\d+)$/.exec(quote.update_mode || '');
  const caption = delay ? '延遲 '+Math.ceil(Number(delay[1])/60)+' 分鐘' : '可能延遲';
  const [time,open,high,low,close] = fields.slice(0,5).map(field=>quote[field+'|60']);
  const hour = [time,open,high,low,close].every(Number.isFinite) ? {timestamp:time*1000,open,high,low,close} : null;
  return {rows,hour,delta:quote.change_abs,percent:quote.change,caption};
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

function watchStockHours(code,onCandles,setQuote,onStatus) {
  const controller = new AbortController();
  const key = 'pulse-delayed-hours-'+code;
  const bars = new Map();
  try {
    for (const row of JSON.parse(localStorage.getItem(key) || '[]')) bars.set(row.timestamp,row);
  } catch {}
  const ordered = () => [...bars.values()].sort((a,b)=>a.timestamp-b.timestamp).slice(-150);
  if (bars.size) onCandles(ordered());
  onStatus('讀取 '+code+' 延遲小時線');
  const names = ['time','open','high','low','close','volume'];
  const fields = ['[1]',''].flatMap(offset=>names.map(name=>name+offset+'|60'));
  const query = new URLSearchParams({symbol:'TWSE:'+code,fields:[...fields,'change','change_abs'].join(',')});
  let timer;
  async function refresh() {
    try {
      const response = await fetch('https://scanner.tradingview.com/symbol?'+query,{
        signal:AbortSignal.any([controller.signal,AbortSignal.timeout(10000)]),cache:'no-store'
      });
      if (!response.ok) throw new Error();
      const quote = await response.json();
      if (controller.signal.aborted) return;
      let received = false;
      for (const offset of ['[1]','']) {
        const [time,open,high,low,close,volume] = names.map(name=>quote[name+offset+'|60']);
        if (![time,open,high,low,close].every(Number.isFinite)) continue;
        const timestamp = time*1000;
        bars.set(timestamp,{timestamp,open,high,low,close,volume:volume ?? undefined});
        received = true;
      }
      if (!received) throw new Error();
      const rows = ordered();
      try { localStorage.setItem(key,JSON.stringify(rows)); } catch {}
      onCandles(rows);
      setQuote(rows.at(-1).close,quote.change_abs,Number.isFinite(quote.change_abs) ? quote.change : null);
      onStatus('TradingView · 可能延遲 · '+rows.length+' 根小時線');
    } catch {
      if (!controller.signal.aborted) onStatus(bars.size ? '更新中斷 · 顯示已儲存小時線' : '暫無小時行情 · 可匯入成交 CSV');
    } finally {
      if (!controller.signal.aborted) timer=setTimeout(refresh,60000);
    }
  }
  refresh();
  return () => { controller.abort(); clearTimeout(timer); };
}
