import { createServer } from 'node:http';
import { readFile, realpath } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import runHandler from '../api/run.ts';
import askHandler from '../api/ask.ts';
import mcpHandler from '../api/mcp.ts';
import sealRpcHandler from '../api/seal-rpc.ts';
import recoverHandler from '../api/recover.ts';
import actionsHandler from '../api/actions.ts';

const web = fileURLToPath(new URL('../web', import.meta.url));
const types: Record<string,string> = {'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8',
  '.js':'text/javascript; charset=utf-8','.json':'application/json; charset=utf-8',
  '.csv':'text/csv; charset=utf-8','.woff2':'font/woff2','.txt':'text/plain; charset=utf-8',
  '.jpg':'image/jpeg','.jpeg':'image/jpeg','.png':'image/png','.svg':'image/svg+xml'};
export function createApp() {
  return createServer(async (req,res) => {
    try {
      const path = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
      if (path === '/api/run') {await runHandler(req,res);return;}
      if (path === '/api/ask') {await askHandler(req,res);return;}
      if (path === '/api/mcp' || path === '/mcp') {await mcpHandler(req,res);return;}
      if (path === '/api/seal-rpc') {await sealRpcHandler(req,res);return;}
      if (path === '/api/recover') {await recoverHandler(req,res);return;}
      if (path === '/actions.json' || path === '/api/actions' || path.startsWith('/api/actions/')) {await actionsHandler(req,res);return;}
      if (!['GET','HEAD'].includes(req.method ?? '')) {res.setHeader('Allow','GET, HEAD');res.writeHead(405).end();return;}
      const target=resolve(web, path==='/' ? 'index.html' : `.${path}`);
      if (!target.startsWith(web+sep) || path.split('/').some(s=>s.startsWith('.'))) {res.writeHead(404).end('Not found');return;}
      const file=await realpath(target);
      if (!file.startsWith(web+sep)) {res.writeHead(404).end('Not found');return;}
      const content=await readFile(file);
      res.writeHead(200,{'content-type':types[extname(file)] ?? 'application/octet-stream','x-content-type-options':'nosniff'});
      res.end(req.method==='HEAD' ? undefined : content);
    } catch(error) {
      if (!res.headersSent) res.writeHead(error instanceof URIError ? 400 : 404);
      res.end('Not found');
    }
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port=Number(process.env.PORT ?? 3000);
  createApp().listen(port,'127.0.0.1',()=>console.log(`PriceRoot: http://127.0.0.1:${port}`));
}
