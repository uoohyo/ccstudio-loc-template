const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { findInstallation, verifyInstallation, prepare } = require('../tools/bootstrap.cjs');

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
