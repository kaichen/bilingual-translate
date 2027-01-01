import { useEffect, useRef, useState } from 'preact/hooks';
import browser from 'webextension-polyfill';
import type {
    BackgroundMessage,
    LocalModelActionResponse,
    LocalModelSettings,
    LocalModelStatus,
    LocalModelStatusResponse,
} from '@/entrypoints/utils/messages';
import { languageName } from './preferences';

function formatBytes(bytes: number): string {
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
    if (bytes >= 1024) return `${Math.round(bytes / 1024)} KiB`;
    return `${bytes} B`;
}

export default function TinyTranslateSettings({
    settings,
    onReadyChange,
}: {
    settings: LocalModelSettings;
    onReadyChange?: (ready: boolean) => void;
}) {
    const [status, setStatus] = useState<LocalModelStatus>();
    const [pollError, setPollError] = useState('');
    const [actionError, setActionError] = useState('');
    const [initializing, setInitializing] = useState(false);
    const [clearing, setClearing] = useState(false);
    const lastAvailability = useRef<string>();
    const mounted = useRef(true);
    const readyRef = useRef(onReadyChange);
    readyRef.current = onReadyChange;
    const settingsKey = JSON.stringify(settings);

    const sourceLabel = settings.sources.map(languageName).join('、') || '自动检测';
    const targetLabel = languageName(settings.to);

    async function refresh(): Promise<LocalModelStatus | undefined> {
        try {
            const response = await browser.runtime.sendMessage({
                type: 'getLocalModelStatus',
                settings,
            } satisfies BackgroundMessage) as LocalModelStatusResponse;
            if (!response || !('availability' in response)) {
                throw new Error(response && 'error' in response ? response.error : '无法读取本地模型状态');
            }
            if (!mounted.current) return undefined;
            setStatus(response);
            readyRef.current?.(response.availability === 'available');
            setPollError('');
            if (lastAvailability.current !== undefined && lastAvailability.current !== response.availability) {
                setActionError('');
            }
            lastAvailability.current = response.availability;
            return response;
        } catch (err) {
            if (mounted.current) {
                readyRef.current?.(false);
                setPollError(err instanceof Error ? err.message : String(err));
            }
            return undefined;
        }
    }

    useEffect(() => {
        mounted.current = true;
        let timer: ReturnType<typeof setTimeout>;
        async function poll() {
            const current = await refresh();
            if (!mounted.current) return;
            const interval = current?.availability === 'downloading' ? 500 : 1500;
            timer = setTimeout(poll, interval);
        }
        void poll();
        return () => {
            mounted.current = false;
            clearTimeout(timer);
        };
    }, [settingsKey]);

    useEffect(() => {
        if (!initializing) return;
        const timer = setInterval(() => {
            void refresh();
        }, 500);
        return () => clearInterval(timer);
    }, [initializing, settingsKey]);

    async function initialize() {
        setActionError('');
        setInitializing(true);
        try {
            const response = await browser.runtime.sendMessage({
                type: 'initializeLocalModel',
                settings,
            } satisfies BackgroundMessage) as LocalModelActionResponse;
            if (!response?.success) {
                throw new Error(response?.error || '本地模型下载失败');
            }
        } catch (err) {
            if (mounted.current) {
                setActionError(err instanceof Error ? err.message : String(err));
            }
        } finally {
            if (mounted.current) {
                setInitializing(false);
                void refresh();
            }
        }
    }

    async function clearCache() {
        if (!window.confirm('确认清除本地模型缓存？清除后下次使用需要重新下载。')) return;
        setActionError('');
        setClearing(true);
        try {
            const response = await browser.runtime.sendMessage({
                type: 'clearLocalModelCache',
            } satisfies BackgroundMessage) as LocalModelActionResponse;
            if (!response?.success) {
                throw new Error(response?.error || '清除本地模型缓存失败');
            }
            lastAvailability.current = undefined;
            readyRef.current?.(false);
        } catch (err) {
            if (mounted.current) {
                setActionError(err instanceof Error ? err.message : String(err));
            }
        } finally {
            if (mounted.current) {
                setClearing(false);
                void refresh();
            }
        }
    }

    const isDownloading = initializing || status?.availability === 'downloading';
    const progress = status?.progress !== undefined
        ? Math.max(0, Math.min(100, Math.round(status.progress)))
        : undefined;
    const cachedBytes = status?.cachedBytes ?? 0;
    const cachedLanguages = status?.cachedLanguages ?? [];
    const hasCache = cachedBytes > 0 || cachedLanguages.length > 0 || status?.availability === 'available';

    const cacheParts: string[] = [];
    if (status?.cachedBytes !== undefined) cacheParts.push(formatBytes(status.cachedBytes));
    if (cachedLanguages.length > 0) cacheParts.push(cachedLanguages.map(languageName).join('、'));

    return <div className="bt-native-ai">
        <div className="row">
            <div>
                <h3>{sourceLabel} → {targetLabel}</h3>
                {!settings.sources.length && (
                    <p>自动检测时先准备英语模型；其他语言请先在网页翻译中勾选，再下载对应模型。</p>
                )}
            </div>
            <a href="#reading">调整语言</a>
        </div>
        <div className="bt-native-ai-status" role="status" aria-live="polite">
            <div>{actionError || pollError || status?.message || '正在检查本地模型…'}</div>
            {isDownloading && progress !== undefined && (
                <div>
                    <progress max={100} value={progress} aria-label="模型下载进度" />
                    <span>{progress}%</span>
                </div>
            )}
            {status?.detail && <div>{status.detail}</div>}
            {cacheParts.length > 0 && <div>已缓存：{cacheParts.join(' · ')}</div>}
        </div>
        {isDownloading && (
            <button className="bt-button bt-full-width" type="button" disabled>正在下载模型…</button>
        )}
        {!isDownloading && status?.availability === 'downloadable' && <>
            <button className="bt-button bt-full-width" type="button" disabled={clearing} onClick={initialize}>下载模型</button>
            <p className="bt-native-ai-note">首次使用需下载基础模型与对应语言包，下载后可离线翻译。</p>
        </>}
        {hasCache && !isDownloading && (
            <button className="bt-full-width" type="button" disabled={clearing} onClick={clearCache}>
                {clearing ? '正在清除缓存…' : '清除本地模型缓存'}
            </button>
        )}
    </div>;
}
