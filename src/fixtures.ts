import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { cgUrl, fixtureKey, HttpError } from './http.ts';
import type { DataClient, Query } from './http.ts';
import type { Evidence } from './types.ts';

type Entry = { key: string; file: string; status: number; fetched_at: string };
export class FixtureMiss extends Error {
  key: string;
  constructor(key: string) { super(`FixtureMiss: no recorded answer for ${key}`); this.name = 'FixtureMiss'; this.key = key; }
}
export { fixtureKey } from './http.ts';

export class FixtureClient implements DataClient {
  calls = 0;
  fixtureMode = true;
  evidence = new Map<string, Evidence>();
  requestedKeys = new Set<string>();
  private entries: Promise<Map<string, Entry>>;
  private dir: string;
  constructor(dir: string) {
    this.dir = dir;
    this.entries = Promise.all([readFile(join(dir, 'index.jsonl'), 'utf8'),
      readFile(join(dir, 'recording.json'), 'utf8').catch(error => {
        if (error.code === 'ENOENT') return '{}'; throw error;
      })]).then(([text, metadata]) => {
      this.fixtureMode = JSON.parse(metadata).scope !== 'full';
      const entries = new Map<string, Entry>();
      for (const line of text.split('\n').filter(Boolean)) { const entry = JSON.parse(line); entries.set(entry.key, entry); }
      return entries;
    });
  }
  async cg(path: string, params: Query = {}, _ttlMs?: number): Promise<any> {
    this.calls++;
    return this.answer(fixtureKey(path, params), cgUrl(path, params));
  }
  async rpc(signature: string, method: 'getTransaction' | 'getAccountInfo' = 'getTransaction'): Promise<any> {
    const data = await this.answer(`rpc ${method} ${signature}`, `solana:${method}:jsonParsed:${method === 'getTransaction' ? 'v1:' : ''}${signature}`);
    if (data.error) throw new Error('Solana RPC returned an error');
    return data;
  }
  private async answer(key: string, url: string) {
    this.requestedKeys.add(key);
    const entry = (await this.entries).get(key);
    if (!entry) throw new FixtureMiss(key);
    this.evidence.set(url, { url, fetched_at: entry.fetched_at });
    if (entry.status === 0) throw new Error(`Recorded connection failure: ${key}`);
    if (entry.status < 200 || entry.status >= 300) throw new HttpError(entry.status);
    if (!/^[a-f0-9]+\.json(?:\.gz)?$/.test(entry.file)) throw new Error('Invalid fixture filename');
    let bytes: Buffer;
    try { bytes = await readFile(join(this.dir, 'r', entry.file)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new FixtureMiss(key); throw error; }
    return JSON.parse((entry.file.endsWith('.gz') ? gunzipSync(bytes) : bytes).toString('utf8'));
  }
}
