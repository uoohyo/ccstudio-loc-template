import assert from 'node:assert/strict';
import net from 'node:net';
import { test } from 'node:test';
import { isolatedMcpSettings } from './profile-settings.mjs';

test('MCP test profiles receive distinct ports released for CCS to bind', async () => {
    const settings = await isolatedMcpSettings();
    assert.deepEqual(Object.keys(settings), ['c2000-idea.mcp.port', 'c2000-idea.ideaMcp.port']);
    const ports = Object.values(settings);
    assert.equal(new Set(ports).size, 2);
    for (const port of ports) {
        assert(Number.isInteger(port) && port > 0 && port <= 65535);
        const server = net.createServer();
        try {
            await new Promise((resolve, reject) => {
                server.once('error', reject);
                server.listen(port, 'localhost', resolve);
            });
        } finally {
            if (server.listening) await new Promise(resolve => server.close(resolve));
        }
    }
});
