// Test-only transport: observe the companion's private pipe without exposing a TCP port.
const cp = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const spawn = cp.spawn;
cp.spawn = function (exe, args, options) {
    if (!/ccstudio\.exe$/i.test(exe) || !args?.includes('--remote-debugging-pipe')) return spawn.apply(this, arguments);
    const env = { ...options.env };
    delete env.NODE_OPTIONS;
    const child = spawn.call(this, exe, args, { ...options, env });
    const profile = process.env.CCSTUDIO_LOC_TEST_PROFILE;
    if (!profile) return child;
    import(pathToFileURL(path.join(__dirname, '../tools/pipe.mjs')).href).then(({ CdpPipe }) => {
        const pipe = new CdpPipe(child.stdio[4], child.stdio[3]);
        pipe.next = 1000000000;
        let last, busy = false, attachedTarget, sessionId;
        const timer = setInterval(async () => {
            if (busy) return;
            busy = true;
            try {
                const request = JSON.parse(await fs.readFile(path.join(profile, 'inspect-request.json'), 'utf8'));
                if (request.id === last || request.pid !== child.pid) return;
                last = request.id;
                if (!['Runtime.evaluate', 'Page.captureScreenshot', 'Page.bringToFront', 'Input.dispatchKeyEvent', 'Input.dispatchMouseEvent', 'Input.insertText'].includes(request.method)) throw new Error('Unsupported inspection method');
                const target = (await pipe.call('Target.getTargets')).targetInfos.find(t => t.type === 'page' && t.url.includes('/app.asar/lib/frontend/index.html'));
                if (!target) throw new Error('No CCS renderer');
                if (attachedTarget !== target.targetId) {
                    if (sessionId) await pipe.call('Target.detachFromTarget', { sessionId }).catch(() => {});
                    ({ sessionId } = await pipe.call('Target.attachToTarget', { targetId: target.targetId, flatten: true }));
                    attachedTarget = target.targetId;
                }
                const result = await pipe.call(request.method, request.params, sessionId);
                await fs.writeFile(path.join(profile, 'inspect-response.json'), JSON.stringify({ id: last, result }));
            } catch (error) {
                if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) await fs.writeFile(path.join(profile, 'inspect-response.json'), JSON.stringify({ id: last, error: error.message })).catch(() => {});
            } finally { busy = false; }
        }, 100);
        child.once('exit', () => { clearInterval(timer); pipe.close(); });
    });
    return child;
};
require('node:module').syncBuiltinESMExports();
