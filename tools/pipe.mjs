import { StringDecoder } from 'node:string_decoder';

export class CdpPipe {
    constructor(input, output) {
        this.output = output;
        this.next = 0;
        this.pending = new Map();
        this.buffer = '';
        this.onEvent = () => {};
        const decoder = new StringDecoder('utf8');
        input.on('data', chunk => {
            this.buffer += decoder.write(chunk);
            let end;
            while ((end = this.buffer.indexOf('\0')) >= 0) {
                const raw = this.buffer.slice(0, end);
                this.buffer = this.buffer.slice(end + 1);
                try {
                    const message = JSON.parse(raw);
                    if (!Object.hasOwn(message, 'id')) { this.onEvent(message); continue; }
                    const request = this.pending.get(message.id);
                    if (!request) continue;
                    this.pending.delete(message.id);
                    clearTimeout(request.timer);
                    message.error ? request.reject(new Error(message.error.message)) : request.resolve(message.result);
                } catch (error) { this.close(error); }
            }
        });
        input.on('end', () => this.close(new Error('CCStudio closed the inspection pipe')));
        input.on('error', error => this.close(error));
        output.on('error', error => this.close(error));
    }

    call(method, params = {}, sessionId) {
        if (this.closed) return Promise.reject(this.closed);
        return new Promise((resolve, reject) => {
            const id = ++this.next;
            const timer = setTimeout(() => {
                this.pending.delete(id);
                reject(new Error(`CCStudio request timed out: ${method}`));
            }, 15000);
            this.pending.set(id, { resolve, reject, timer });
            this.output.write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + '\0');
        });
    }

    close(error = new Error('Inspection pipe closed')) {
        this.closed = error;
        for (const request of this.pending.values()) {
            clearTimeout(request.timer);
            request.reject(error);
        }
        this.pending.clear();
    }
}
