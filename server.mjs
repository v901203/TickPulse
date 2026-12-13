import {createServer} from 'node:http';
import {createReadStream} from 'node:fs';
import {stat} from 'node:fs/promises';
import {resolve,sep,extname} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('./dist/',import.meta.url));
const port = 8765;
const types = {'.json':'application/json; charset=utf-8','.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.webmanifest':'application/manifest+json','.png':'image/png','.txt':'text/plain; charset=utf-8'};
const snapshots = new Map();
const price = text => typeof text === 'string' && /^\d+(\.\d+)?$/.test(text) ? Number(text) : null;

async function getSnapshot(code) {
  const recent = snapshots.get(code);
  if (recent && Date.now() < recent.expires) return recent.request;
  const request = (async () => {
    const url = new URL('https://mis.twse.com.tw/stock/api/getStockInfo.jsp');
    const channel = code === 'TAIEX' ? 't00' : code;
    url.search = new URLSearchParams({ex_ch:'tse_'+channel+'.tw',json:'1'});
    const response = await fetch(url,{cache:'no-store',signal:AbortSignal.timeout(8000)});
    if (!response.ok) throw new Error('MIS HTTP '+response.status);
    const payload = await response.json();
    const row = payload.msgArray?.find(item=>item.c===channel);
    const timestamp = Number(row?.tlong);
    if (!row || !Number.isFinite(timestamp) || timestamp <= 0) return null;
    return {code,timestamp,trade:price(row.z),previousClose:price(row.y)};
  })();
  snapshots.set(code,{request,expires:Date.now()+8000});
  if (snapshots.size>256) snapshots.delete(snapshots.keys().next().value);
  return request;
}

createServer(async (request,response) => {
  if (request.method !== 'GET') {
    response.writeHead(405,{Allow:'GET'}).end();
    return;
  }
  try {
    const url = new URL(request.url,'http://127.0.0.1:'+port);
    if (url.pathname === '/api/twse-snapshot') {
      const code = url.searchParams.get('code');
      if (code !== 'TAIEX' && !/^\d{4,6}[A-Z]?$/.test(code || '')) {
        response.writeHead(400).end();
        return;
      }
      try {
        const quote = await getSnapshot(code);
        response.writeHead(quote ? 200 : 404,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({quote}));
      } catch (error) {
        console.warn('TWSE quote unavailable:',error.message);
        response.writeHead(502,{'Cache-Control':'no-store'}).end();
      }
      return;
    }
    const path = resolve(root,'.'+decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
    const type = types[extname(path)];
    if (!path.startsWith(resolve(root)+sep) || !type || !(await stat(path)).isFile()) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200,{'Content-Type':type});
    createReadStream(path).on('error',()=>response.destroy()).pipe(response);
  } catch {
    if (!response.headersSent) response.writeHead(404);
    response.end();
  }
}).listen(port,'127.0.0.1',()=>console.log('http://127.0.0.1:'+port));
