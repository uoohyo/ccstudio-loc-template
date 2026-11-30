const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const net = require('node:net');

function identity(pkg) {
    const id = `${pkg.publisher}.${pkg.name}`.toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error('Invalid extension identity.');
    return id;
}
function key(directory) {
    const normalized = path.resolve(directory);
    return createHash('sha256').update(process.platform === 'win32' ? normalized.toLowerCase() : normalized).digest('hex').slice(0, 20);
}
function locations(base, pkg, configDir, cacheRoot) {
    const root = path.join(base, 'CCStudioLanguagePack');
    return { root, storage: path.join(root, 'profiles', key(configDir), identity(pkg)),
        guard: path.join(root, 'sessions', `config-${key(configDir)}.json`),
        cacheGuard: path.join(root, 'sessions', `cache-${key(cacheRoot)}.json`) };
}
async function readJson(filename) {
    try { return JSON.parse(await fs.readFile(filename, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
}
async function ensureDirectory(directory) {
    // CCS Node 22.7 can terminate during recursive mkdir with non-ASCII ancestors.
    try { await fs.mkdir(directory); }
    catch (error) {
        if (error.code === 'EEXIST' && (await fs.stat(directory)).isDirectory()) return;
        const parent = path.dirname(directory);
        if (error.code !== 'ENOENT' || parent === directory) throw error;
        await ensureDirectory(parent);
        await ensureDirectory(directory);
    }
}
async function writeJson(filename, value) {
    await ensureDirectory(path.dirname(filename));
    const temporary = `${filename}.${randomUUID()}.tmp`;
    try {
        await fs.writeFile(temporary, JSON.stringify(value, null, 2) + '\n');
        await fs.rename(temporary, filename);
    } finally { await fs.rm(temporary, { force: true }); }
}
function alive(pid) {
    if (!Number.isInteger(pid) || pid < 1) return false;
    try { process.kill(pid, 0); return true; }
    catch (error) { if (error.code === 'ESRCH') return false; throw error; }
}
async function liveSession(guard) {
    const session = await readJson(guard);
    if (!session) return;
    if (alive(session.launcherPid)) return session;
    if (alive(session.ccsPid) || alive(session.backendPid)) return { ...session, orphaned: true };
}
function owns(session, owner, env) {
    return !!session && !session.orphaned && session.owner === owner && env.CCSTUDIO_LOC_OWNER === owner &&
        session.token === env.CCSTUDIO_LOC_SESSION && (!session.backendPid || session.backendPid === Number(env.THEIA_PARENT_PID));
}
function validRequest(request, session, lifetime, now = Date.now()) {
    const age = now - request?.requestedAt;
    return request?.token === session.token && request.ccsPid === session.ccsPid &&
        Number.isFinite(age) && age >= 0 && age < lifetime;
}
async function acquire(guard, value) {
    await ensureDirectory(path.dirname(guard));
    // Kernel ownership disappears on process exit, including termination during recovery.
    const address = (process.platform === 'win32' ? '\\\\.\\pipe\\' : '\0') + `ccstudio-loc-${key(guard)}`;
    const server = net.createServer(socket => socket.destroy());
    try {
        await new Promise((resolve, reject) => {
            server.once('error', reject);
            server.listen(address, resolve);
        });
    } catch (error) {
        if (error.code === 'EADDRINUSE') throw new Error('Another companion is starting.');
        throw error;
    }
    // Retain the file guard so older launchers also refuse a concurrent acquisition.
    const recovery = `${guard}.acquire`;
    const temporary = `${recovery}.${randomUUID()}.tmp`;
    let linked = false;
    try {
        let previousAcquisition;
        try { previousAcquisition = await readJson(recovery); }
        catch (error) {
            if (error instanceof SyntaxError) throw new Error(`An older or incomplete acquisition guard exists. Close related CCS sessions before removing ${recovery}.`);
            throw error;
        }
        if (previousAcquisition) {
            if (!Number.isInteger(previousAcquisition.pid) || previousAcquisition.pid < 1 || alive(previousAcquisition.pid)) {
                throw new Error('Another companion is starting.');
            }
            await fs.unlink(recovery);
        }
        await fs.writeFile(temporary, JSON.stringify({ pid: process.pid }), { flag: 'wx' });
        await fs.link(temporary, recovery);
        linked = true;
        const previous = await liveSession(guard);
        if (previous) throw new Error(`CCStudio profile is already controlled by ${previous.owner}. Close that session first.`);
        await writeJson(guard, value);
    } finally {
        try {
            if (linked) await fs.unlink(recovery);
            await fs.rm(temporary, { force: true });
        } finally { await new Promise(resolve => server.close(resolve)); }
    }
}
async function release(guard, token) {
    if ((await readJson(guard))?.token === token) await fs.unlink(guard);
}
function conflicts(extensions, owner, localization) {
    const ids = new Set(localization.translations.map(t => t.id));
    return extensions.filter(extension => extension.id.toLowerCase() !== owner &&
        extension.packageJSON?.contributes?.localizations?.some(other =>
            other.languageId.toLowerCase() === localization.languageId.toLowerCase() &&
            other.translations.some(t => ids.has(t.id)))).map(extension => extension.id);
}
async function legacySession(root, configDir) {
    let entries;
    try { entries = await fs.readdir(root, { withFileTypes: true }); }
    catch (error) { if (error.code === 'ENOENT') return; throw error; }
    for (const entry of entries.filter(e => e.isDirectory() && !['profiles', 'sessions'].includes(e.name))) {
        const directory = path.join(root, entry.name);
        const config = await readJson(path.join(directory, 'bootstrap.json'));
        if (!config?.configDir || key(config.configDir) !== key(configDir)) continue;
        try {
            if (alive(Number(await fs.readFile(path.join(directory, '.launcher.lock'), 'utf8')))) return directory;
        } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
}
async function waitForExit(child) {
    if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
    await new Promise(resolve => child.once('exit', resolve));
}
module.exports = { identity, key, locations, readJson, writeJson, ensureDirectory, alive, liveSession, owns, validRequest, acquire, release, conflicts, legacySession, waitForExit };
