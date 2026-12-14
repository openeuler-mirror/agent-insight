import { useEffect, useState } from 'react';
import { apiFetch } from './api';

type DashboardRead<T> = {
    url: string | null;
    data: T | null;
    error: string | null;
    preparing: boolean;
    updated: number | null;
};

function initial<T>(url: string | null): DashboardRead<T> {
    return { url, data: null, error: null, preparing: false, updated: null };
}

export function pollDashboard<T>(url: string, publish: (value: DashboardRead<T>) => void, fetcher = apiFetch) {
    const controller = new AbortController();
    let state = initial<T>(url);
    let timer: ReturnType<typeof setTimeout>;
    let failures = 0;

    async function refresh() {
        let delay = 30_000;
        let transient = true;
        try {
            if (document.visibilityState === 'hidden') return;
            const response = await fetcher(url, { signal: controller.signal });
            if (controller.signal.aborted) return;
            if (response.status === 202) {
                state = { ...state, preparing: true, error: null };
                delay = Math.max(1, Math.min(30, Number(response.headers.get('retry-after')) || 5)) * 1000;
            } else if (response.ok) {
                const data = await response.json() as T;
                state = { url, data, updated: Date.now(), preparing: false, error: null };
            } else {
                transient = [429, 502, 503, 504].includes(response.status);
                if ([401, 403].includes(response.status)) state = initial<T>(url);
                const body = await response.json().catch(() => null);
                if (body?.code === 'ANALYTICS_SOURCE_UNAVAILABLE') transient = false;
                throw new Error(body?.code === 'ANALYTICS_SOURCE_UNAVAILABLE' ? '执行摘要暂不可用' : `HTTP ${response.status}`);
            }
            failures = 0;
        } catch (error) {
            const firstRetry = transient && failures === 0 && state.data === null;
            const message = error instanceof Error ? error.message : '取数失败';
            state = { ...state, preparing: false, error: firstRetry ? null : message };
            delay = firstRetry ? 1000 : Math.min(30_000, 5000 * 2 ** Math.min(failures, 3));
            failures++;
        } finally {
            if (!controller.signal.aborted) {
                publish(state);
                timer = setTimeout(refresh, delay);
            }
        }
    }
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
}

export function useDashboardRead<T>(url: string | null): DashboardRead<T> {
    const [state, setState] = useState(() => initial<T>(url));
    useEffect(() => {
        if (url) return pollDashboard<T>(url, setState);
    }, [url]);
    return state.url === url ? state : initial<T>(url);
}
