import { serveStdio } from '../../src/mcp.ts';
import { FixtureClient } from '../../src/fixtures.ts';
await serveStdio({ method: 'v1', client: () => new FixtureClient(process.argv[2]) });
