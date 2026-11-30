import net from 'node:net';

export async function isolatedMcpSettings() {
    const servers = [];
    try {
        for (let i = 0; i < 2; i++) {
            const server = net.createServer();
            servers.push(server);
            await new Promise((resolve, reject) => {
                server.once('error', reject);
                server.listen(0, 'localhost', resolve);
            });
        }
        return {
            'c2000-idea.mcp.port': servers[0].address().port,
            'c2000-idea.ideaMcp.port': servers[1].address().port
        };
    } finally {
        for (const server of servers) if (server.listening) {
            await new Promise(resolve => server.close(resolve));
        }
    }
}
