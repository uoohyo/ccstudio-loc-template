const test = require('node:test');
const { EventEmitter } = require('node:events');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const session = require('../tools/session.cjs');

test('restart ownership waits for process exit after the inspection pipe closes', async () => {
    const child = Object.assign(new EventEmitter(), { pid: 123, exitCode: null, signalCode: null });
    let released = false;
    const pending = session.waitForExit(child).then(() => { released = true; });
    child.emit('disconnect');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(released, false, 'A disconnected inspection transport is not a process exit');
    child.exitCode = 0;
    child.emit('exit', 0);
    await pending;
    assert.equal(released, true);
});

test('exit waiting handles an already exited or failed-to-spawn CCS', async () => {
    await session.waitForExit({ pid: 123, exitCode: 0, signalCode: null });
    await session.waitForExit({ pid: 123, exitCode: null, signalCode: 'SIGTERM' });
    await session.waitForExit({ exitCode: null, signalCode: null });
    await session.waitForExit(undefined);
});

async function temporary(t) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ccs-loc-session-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    return root;
}

test('directory creation preserves Unicode paths and rejects an existing file', async t => {
    const root = await temporary(t);
    const directory = path.join(root, '한글 경로', '설정', 'plugins');
    await session.ensureDirectory(directory);
    await session.ensureDirectory(directory);
    assert.equal((await fs.stat(directory)).isDirectory(), true);
    const file = path.join(root, 'file');
    await fs.writeFile(file, 'preserved');
    await assert.rejects(session.ensureDirectory(file));
    await assert.rejects(session.ensureDirectory(path.join(file, 'child')));
    assert.equal(await fs.readFile(file, 'utf8'), 'preserved');
});

test('extension identities and profile paths are isolated', async t => {
    const base = await temporary(t);
    const first = { publisher: 'Same-Publisher', name: 'first-pack' };
    const samePublisher = { publisher: 'Same-Publisher', name: 'second-pack' };
    const sameName = { publisher: 'Other-Publisher', name: 'first-pack' };
    assert.equal(session.identity(first), 'same-publisher.first-pack');
    assert.notEqual(session.identity(first), session.identity(samePublisher));
    assert.notEqual(session.identity(first), session.identity(sameName));
    assert.throws(() => session.identity({ publisher: 'example', name: '../escape' }), /Invalid extension identity/);

    const configA = path.join(base, 'profile-a', 'config');
    const configB = path.join(base, 'profile-b', 'config');
    const cacheA = path.join(base, 'profile-a', 'cache');
    const cacheB = path.join(base, 'profile-b', 'cache');
    const firstPaths = session.locations(base, first, configA, cacheA);
    assert.notEqual(firstPaths.storage, session.locations(base, samePublisher, configA, cacheA).storage);
    assert.notEqual(firstPaths.storage, session.locations(base, sameName, configA, cacheA).storage);
    const otherProfile = session.locations(base, first, configB, cacheA);
    const otherCache = session.locations(base, first, configA, cacheB);
    assert.notEqual(firstPaths.storage, otherProfile.storage);
    assert.equal(firstPaths.storage, otherCache.storage);
    assert.notEqual(firstPaths.guard, otherProfile.guard);
    assert.equal(firstPaths.guard, otherCache.guard);
    assert.equal(firstPaths.cacheGuard, otherProfile.cacheGuard);
    assert.notEqual(firstPaths.cacheGuard, otherCache.cacheGuard);
    assert.equal(path.relative(base, firstPaths.storage).startsWith('..'), false);
    assert.equal(firstPaths.storage.includes('profile-a'), false);
});

test('ownership bootstraps once and then requires the backend lease to match', async t => {
    const root = await temporary(t);
    const guard = path.join(root, 'sessions', 'profile.json');
    const owner = 'example.pack';
    const value = { owner, token: 'session-token', launcherPid: process.pid, ccsPid: 900 };
    const env = { CCSTUDIO_LOC_OWNER: owner, CCSTUDIO_LOC_SESSION: 'session-token', THEIA_PARENT_PID: '42' };
    assert.equal(session.owns(value, owner, env), true);
    await session.writeJson(guard, { ...value, backendPid: 42 });
    const leased = await session.readJson(guard);
    assert.equal(session.owns(leased, owner, env), true);
    assert.equal(session.owns({ ...leased, owner: 'other.pack' }, owner, env), false);
    assert.equal(session.owns(leased, owner, { ...env, CCSTUDIO_LOC_SESSION: 'foreign-token' }), false);
    assert.equal(session.owns(leased, owner, { ...env, THEIA_PARENT_PID: '43' }), false);
});

test('session requests require the current token, CCS process, and a fresh timestamp', () => {
    const current = { token: 'session-token', ccsPid: 900 };
    const request = { token: current.token, ccsPid: current.ccsPid, requestedAt: 1000 };
    assert.equal(session.validRequest(request, current, 10000, 5000), true);
    assert.equal(session.validRequest({ ...request, token: 'foreign' }, current, 10000, 5000), false);
    assert.equal(session.validRequest({ ...request, ccsPid: 901 }, current, 10000, 5000), false);
    assert.equal(session.validRequest({ ...request, requestedAt: -6000 }, current, 10000, 5000), false);
    assert.equal(session.validRequest({ ...request, requestedAt: 6000 }, current, 10000, 5000), false);
});

test('acquire rejects live locks, replaces stale locks, and release checks the token', async t => {
    const root = await temporary(t);
    const guard = path.join(root, 'sessions', 'profile.json');
    const live = { owner: 'other.pack', token: 'live-token', launcherPid: process.pid, ccsPid: 11 };
    await session.writeJson(guard, live);
    await assert.rejects(session.acquire(guard, { ...live, owner: 'example.pack' }), /already controlled by other\.pack/);
    assert.deepEqual(await session.readJson(guard), live);

    await session.writeJson(guard, { owner: 'stale.pack', token: 'stale-token', launcherPid: 2147483647, ccsPid: 2147483647 });
    const replacement = { owner: 'example.pack', token: 'new-token', launcherPid: process.pid, ccsPid: 13 };
    await session.acquire(guard, replacement);
    assert.deepEqual(await session.liveSession(guard), replacement);
    await session.release(guard, 'foreign-token');
    assert.deepEqual(await session.readJson(guard), replacement);
    await session.release(guard, replacement.token);
    assert.equal(await session.readJson(guard), undefined);
});

test('a surviving CCS or backend retains ownership after its launcher exits', async t => {
    const root = await temporary(t);
    const guard = path.join(root, 'profile.json');
    for (const field of ['ccsPid', 'backendPid']) {
        const previous = { owner: 'example.previous', token: 'previous', launcherPid: 2147483647, [field]: process.pid };
        await session.writeJson(guard, previous);
        const active = await session.liveSession(guard);
        assert.equal(active?.orphaned, true);
        assert.equal(session.owns(active, previous.owner, { CCSTUDIO_LOC_OWNER: previous.owner, CCSTUDIO_LOC_SESSION: previous.token }), false);
        await assert.rejects(session.acquire(guard, { owner: 'example.next', launcherPid: process.pid }), /already controlled/);
        assert.deepEqual(await session.readJson(guard), previous);
    }
});

test('simultaneous starters cannot both acquire one profile', async t => {
    const root = await temporary(t);
    const guard = path.join(root, 'sessions', 'profile.json');
    const values = [
        { owner: 'example.first', token: 'first-token', launcherPid: process.pid, ccsPid: 21 },
        { owner: 'example.second', token: 'second-token', launcherPid: process.pid, ccsPid: 22 },
    ];
    const results = await Promise.allSettled(values.map(value => session.acquire(guard, value)));
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(results.filter(result => result.status === 'rejected').length, 1);
    const winner = await session.readJson(guard);
    assert(values.some(value => value.token === winner.token));
    await session.release(guard, winner.token);
});

test('a process killed during acquisition does not block the next starter', async t => {
    const root = await temporary(t);
    const guard = path.join(root, 'profile.json');
    const child = spawn(process.execPath, ['-e', `
        const fs = require('node:fs/promises');
        fs.rename = async () => { process.send('acquiring'); await new Promise(() => {}); };
        require(${JSON.stringify(require.resolve('../tools/session.cjs'))}).acquire(
            ${JSON.stringify(guard)}, { owner: 'example.crashed', token: 'crashed', launcherPid: process.pid }
        ).catch(error => { console.error(error); process.exit(1); });
    `], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    t.after(() => { if (child.exitCode === null) child.kill(); });
    const message = once(child, 'message');
    const earlyExit = once(child, 'exit').then(() => { throw new Error('Child exited before acquisition'); });
    await Promise.race([message, earlyExit]);
    const exited = once(child, 'exit');
    child.kill('SIGKILL');
    await exited;
    const next = { owner: 'example.next', token: 'next', launcherPid: process.pid };
    await session.acquire(guard, next);
    assert.deepEqual(await session.readJson(guard), next);
    await session.release(guard, next.token);
});

test('conflicts include overlapping duplicate locales but not foreign locales', () => {
    const owner = 'example.current';
    const localization = { languageId: 'ko', translations: [{ id: 'vscode' }, { id: 'theia' }] };
    const extension = (id, languageId, ids) => ({ id, packageJSON: { contributes: { localizations: [
        { languageId, translations: ids.map(value => ({ id: value })) }
    ] } } });
    const extensions = [
        extension('EXAMPLE.CURRENT', 'ko', ['vscode']),
        extension('example.other-name', 'KO', ['theia']),
        extension('other-publisher.current', 'ko', ['vscode']),
        extension('example.unrelated', 'ko', ['other.extension']),
        extension('example.japanese', 'ja', ['vscode', 'theia']),
        { id: 'example.empty', packageJSON: {} },
    ];
    assert.deepEqual(session.conflicts(extensions, owner, localization),
        ['example.other-name', 'other-publisher.current']);
});

test('legacy detection returns only a live matching profile', async t => {
    const root = await temporary(t);
    const configDir = path.join(root, 'target-config');
    async function legacy(name, configured, pid) {
        const directory = path.join(root, name);
        await session.writeJson(path.join(directory, 'bootstrap.json'), { configDir: configured });
        await fs.writeFile(path.join(directory, '.launcher.lock'), String(pid));
        return directory;
    }
    await fs.mkdir(path.join(root, 'profiles'));
    await fs.mkdir(path.join(root, 'sessions'));
    await legacy('stale', configDir, 2147483647);
    await legacy('foreign-profile', path.join(root, 'other-config'), process.pid);
    const active = await legacy('active', configDir, process.pid);
    assert.equal(await session.legacySession(root, configDir), active);
    await fs.unlink(path.join(active, '.launcher.lock'));
    assert.equal(await session.legacySession(root, configDir), undefined);
});
