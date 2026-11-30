import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { CdpPipe } from '../tools/pipe.mjs';

test('handles split UTF-8 replies and forwards CDP events', async () => {
    const input = new PassThrough(), output = new PassThrough();
    const pipe = new CdpPipe(input, output);
    const events = [];
    pipe.onEvent = message => events.push(message);
    const pending = pipe.call('Runtime.evaluate', { expression: '1' }, 'renderer');
    const sent = JSON.parse(output.read().toString().slice(0, -1));
    assert.equal(sent.sessionId, 'renderer');
    const data = Buffer.from(JSON.stringify({ id: sent.id, result: { text: '한국어' } }) + '\0');
    input.write('{"method":"Target.created"}\0');
    for (const byte of data) input.write(Buffer.from([byte]));
    assert.deepEqual(await pending, { text: '한국어' });
    assert.deepEqual(events, [{ method: 'Target.created' }]);
    pipe.close();
});

test('rejects protocol errors and pending calls when the pipe closes', async () => {
    const input = new PassThrough(), output = new PassThrough();
    const pipe = new CdpPipe(input, output);
    const first = pipe.call('badMethod');
    input.write('{"id":1,"error":{"message":"Unknown method"}}\0');
    await assert.rejects(first, /Unknown method/);
    const second = pipe.call('waiting');
    pipe.close();
    await assert.rejects(second, /closed/);
    await assert.rejects(pipe.call('afterClose'), /closed/);
});
