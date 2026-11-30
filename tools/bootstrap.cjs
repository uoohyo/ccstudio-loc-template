// Electron treats ASAR as a directory; hash the physical archive through original-fs.
const nativeFs = process.versions.electron ? require('original-fs') : require('node:fs');
const fs = nativeFs.promises;
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createReadStream } = nativeFs;
const { writeJson } = require('./session.cjs');

async function findInstallation(appRoot, executable) {
    for (const seed of [appRoot, executable].filter(Boolean)) {
        let directory = path.resolve(seed);
        for (let depth = 0; depth < 6; depth++, directory = path.dirname(directory)) {
            for (const candidate of [path.join(directory, 'ccstudio.exe'), path.join(directory, 'theia', 'ccstudio.exe')]) {
                try {
                    await fs.access(path.join(path.dirname(candidate), 'resources', 'app.asar'));
                    await fs.access(candidate);
                    return candidate;
                } catch { /* This ancestor is not a CCStudio installation. */ }
            }
        }
    }
    throw new Error('CCStudio installation could not be detected.');
}

async function verifyInstallation(executable, expected) {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(path.join(path.dirname(executable), 'resources', 'app.asar'))) hash.update(chunk);
    if (hash.digest('hex') !== expected) throw new Error('This CCStudio version has not been validated for automatic TI translations.');
}

async function prepare(storage, config) {
    if (!config.configDir || !path.isAbsolute(config.configDir)) throw new Error('The active CCStudio configuration directory is unavailable.');
    await fs.mkdir(storage, { recursive: true });
    await fs.copyFile(path.join(config.extensionRoot, 'tools', 'start.ps1'), path.join(storage, 'start.ps1'));
    await writeJson(path.join(storage, 'bootstrap.json'), config);
}

module.exports = { findInstallation, verifyInstallation, prepare };

if (require.main === module) {
    (async () => {
        const { spawn } = require('node:child_process');
        const config = JSON.parse(await fs.readFile(process.argv[2], 'utf8'));
        const args = [path.join(config.extensionRoot, 'tools', 'launch.mjs'), '--ccs', config.ccs,
            '--workspace', config.workspace, '--profile', config.profile,
            '--cache-root', config.cacheRoot, '--config-dir', config.configDir];
        const waitPid = Number(process.argv[3] || 0);
        if (waitPid > 0) args.push('--wait-pid', String(waitPid));
        await fs.mkdir(config.profile, { recursive: true });
        const log = await fs.open(path.join(config.profile, 'last-run.log'), 'a');
        const env = { ...process.env };
        delete env.THEIA_PARENT_PID;
        delete env.ELECTRON_RUN_AS_NODE;
        const child = spawn(config.node, args, { detached: true, windowsHide: true,
            stdio: ['ignore', log.fd, log.fd], env });
        await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
        child.unref();
        await log.close();
    })().catch(error => { console.error(error); process.exitCode = 1; });
}
