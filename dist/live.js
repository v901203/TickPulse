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
    const query = new URLSearchParams({date,stockNo:code,response:'json'});
    const response = await fetch('https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY?' + query,
      {signal:AbortSignal.any([controller.signal,AbortSignal.timeout(8000)])});
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const payload = await response.json();
    if (!Array.isArray(payload.data)) return [];
    const value = text => Number(text.replaceAll(',',''));
    return payload.data.flatMap(([date,volume,,open,high,low,close]) => {
      const [roc,month,day] = date.split('/').map(Number);
      const row = {timestamp:Date.UTC(roc+1911,month-1,day,6),open:value(open),high:value(high),low:value(low),close:value(close),volume:value(volume)};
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
        bar.volume += row.volume;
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
