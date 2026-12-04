export function refreshDelay(running: boolean, unchanged: number, failures: number) {
    if (failures) return Math.min(60_000, 5000 * 2 ** Math.min(failures - 1, 4));
    return running ? 5000 : unchanged >= 2 ? 30_000 : 15_000;
}

function wait(ms: number, signal?: AbortSignal | null) {
    signal?.throwIfAborted();
    return new Promise<void>((resolve, reject) => {
        const abort = () => { clearTimeout(timer); reject(signal?.reason); };
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', abort);
            resolve();
        }, ms);
        signal?.addEventListener('abort', abort, { once: true });
    });
}

export async function fetchTracePage(url: string, init: RequestInit, checkIdentity: () => void,
                                     pause = wait): Promise<Response> {
    const deadline = Date.now() + 15_000;
    const delays = [300, 800, 1500];
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    const id = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    for (let attempt = 0; ; attempt++) {
        checkIdentity();
        const headers = new Headers(init.headers);
        headers.set('x-trace-request-id', id);
        headers.set('x-trace-attempt', String(attempt));
        let response: Response | undefined;
        let cause: unknown;
        try {
            const timeout = AbortSignal.timeout(Math.max(1, deadline - Date.now()));
            const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
            response = await fetch(url, {...init, headers, signal});
        } catch (error) {
            cause = error;
        }
        checkIdentity();
        if (response && ![408, 429, 502, 503, 504].includes(response.status)) return response;
        const retry = response?.headers.get('retry-after');
        const minimum = retry ? (/^\d+$/.test(retry) ? Number(retry)*1000 : Date.parse(retry)-Date.now()) : 0;
        const delay = Math.max(minimum || 0, delays[attempt] + Math.floor(Math.random()*150));
        if (attempt >= delays.length || Date.now()+delay >= deadline) {
            if (response) return response;
            throw cause;
        }
        void response?.body?.cancel().catch(() => {});
        await pause(delay, init.signal);
    }
}
