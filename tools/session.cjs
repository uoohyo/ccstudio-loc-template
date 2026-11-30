const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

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
async function writeJson(filename, value) {
    await fs.mkdir(path.dirname(filename), { recursive: true });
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
    return session && alive(session.launcherPid) ? session : undefined;
}
function owns(session, owner, env) {
    return !!session && session.owner === owner && env.CCSTUDIO_LOC_OWNER === owner &&
        session.token === env.CCSTUDIO_LOC_SESSION && (!session.backendPid || session.backendPid === Number(env.THEIA_PARENT_PID));
}
function validRequest(request, session, lifetime, now = Date.now()) {
    const age = now - request?.requestedAt;
    return request?.token === session.token && request.ccsPid === session.ccsPid &&
        Number.isFinite(age) && age >= 0 && age < lifetime;
}
async function acquire(guard, value) {
    await fs.mkdir(path.dirname(guard), { recursive: true });
    // Serialize stale-lock recovery too: two starters must not remove each other's new lock.
    const recovery = `${guard}.acquire`;
    let handle;
    try { handle = await fs.open(recovery, 'wx'); }
    catch (error) {
        if (error.code === 'EEXIST') throw new Error(`Another companion is starting. If no CCS is running, remove ${recovery}.`);
        throw error;
    }
    try {
        const previous = await liveSession(guard);
        if (previous) throw new Error(`CCStudio profile is already controlled by ${previous.owner}. Close that session first.`);
        await writeJson(guard, value);
    } finally { await handle.close(); await fs.unlink(recovery); }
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
module.exports = { identity, key, locations, readJson, writeJson, alive, liveSession, owns, validRequest, acquire, release, conflicts, legacySession, waitForExit };
