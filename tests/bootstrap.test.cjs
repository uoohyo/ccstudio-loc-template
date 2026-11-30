const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { findInstallation, verifyInstallation, prepare } = require('../tools/bootstrap.cjs');

test('bootstrap loads from a Unicode extension directory', async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ccs-loc-bootstrap-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const directory = path.join(root, '한글 확장');
    await fs.mkdir(directory);
    for (const file of ['bootstrap.cjs', 'session.cjs']) {
        await fs.copyFile(path.join(__dirname, '../tools', file), path.join(directory, file));
    }
    const result = spawnSync(process.execPath, ['-e',
        `require(${JSON.stringify(path.join(directory, 'bootstrap.cjs'))}); console.log('loaded')`
    ], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), 'loaded');
});

test('detects the installation and rejects a changed application archive', async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ccs-loc-bootstrap-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const exe = path.join(root, 'theia', 'ccstudio.exe');
    const archive = path.join(root, 'theia', 'resources', 'app.asar');
    await fs.mkdir(path.dirname(archive), { recursive: true });
    await fs.writeFile(exe, 'test executable');
    await fs.writeFile(archive, 'known archive');
    assert.equal(await findInstallation(archive), exe);
    await verifyInstallation(exe, createHash('sha256').update('known archive').digest('hex'));
    await assert.rejects(verifyInstallation(exe, 'wrong hash'), /not been validated/);
});

test('bootstrap data preserves paths as data and requires an explicit profile', async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ccs-loc-bootstrap-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const storage = path.join(root, 'state');
    const config = { configDir: path.join(root, 'original config'), extensionRoot: path.resolve(__dirname, '..'),
        workspace: 'a path with spaces and $special characters', enabled: true };
    await prepare(storage, config);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(storage, 'bootstrap.json'), 'utf8')), config);
    await assert.rejects(prepare(storage, { ...config, configDir: undefined }), /unavailable/);
});
