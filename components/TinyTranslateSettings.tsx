import { useEffect, useRef, useState } from 'preact/hooks';
import browser from 'webextension-polyfill';
import type {
    BackgroundMessage,
    LocalModelActionResponse,
    LocalModelSettings,
    LocalModelStatus,
    LocalModelStatusResponse,
} from '@/entrypoints/utils/messages';
import { paceEndpoint } from '@/entrypoints/config/loopback';
import { Switch } from './Controls';
import { languageName, type Preferences } from './preferences';

function formatBytes(bytes: number): string {
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
    if (bytes >= 1024) return `${Math.round(bytes / 1024)} KiB`;
    return `${bytes} B`;
}

export default function TinyTranslateSettings({
    settings, config, save,
    onReadyChange,
}: Preferences & {
    settings: LocalModelSettings;
    onReadyChange?: (ready: boolean) => void;
}) {
    const api = config.tinyTranslatePaceApi;
    const [draft, setDraft] = useState(api);
    const [permissionError, setPermissionError] = useState('');
    const [saving, setSaving] = useState(false);
    useEffect(() => setDraft(api), [api.url, api.apiKey, api.enabled]);

    async function connect(enabled: boolean) {
        setPermissionError('');
        setSaving(true);
        try {
            if (enabled) {
                const endpoint = paceEndpoint(draft.url);
                if (!endpoint || new URL(endpoint.origin).hostname === '[::1]') {
                    setPermissionError('请使用 http://127.0.0.1 或 http://localhost，可指定端口。');
                    return;
                }
                if (!draft.apiKey) {
                    setPermissionError('请先填写本机 PaceAPI 的 API Key。');
                    return;
                }
                if (!await chrome.permissions.request({ origins: [endpoint.permission] })) {
                    setPermissionError('未获得本机访问权限，连接设置未更改。');
                    return;
                }
            }
            const connection = enabled ? draft : api;
            await save({ tinyTranslatePaceApi: { ...connection, enabled } }, config.routeId);
        } catch {
            setPermissionError('无法申请本机访问权限，请检查浏览器设置。');
        } finally {
            setSaving(false);
        }
    }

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
    const hasCache = cachedBytes > 0 || cachedLanguages.length > 0;

    const cacheParts: string[] = [];
    if (status?.cachedBytes !== undefined) cacheParts.push(formatBytes(status.cachedBytes));
    if (cachedLanguages.length > 0) cacheParts.push(cachedLanguages.map(languageName).join('、'));

    return <>
        <div className="bt-native-ai">
            <div className="row">
                <div>
                    <h3>{sourceLabel} → {targetLabel}
                        {status?.backendLabel && <span className="backend" title="最近一次成功推理">{status.backendLabel}</span>}
                    </h3>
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
            {!isDownloading && (status?.availability === 'downloadable' || status?.browserNeedsDownload) && <>
                <button className="bt-button bt-full-width" type="button" disabled={clearing} onClick={initialize}>下载模型</button>
                <p className="bt-native-ai-note">下载基础模型与语言包后，浏览器可离线翻译，并在本机服务不可用时接手。</p>
            </>}
            {hasCache && !isDownloading && (
                <button className="bt-full-width" type="button" disabled={clearing} onClick={clearCache}>
                    {clearing ? '正在清除缓存…' : '清除本地模型缓存'}
                </button>
            )}
        </div>
        <div className="row acceleration">
            <div>
                <h3>本机 SiliconPace 加速</h3>
                <p role="status">{permissionError || (!api.enabled ? '填写连接信息后开启，仅申请所选回环主机的访问权限。'
                    : status?.paceReady === undefined ? '正在检查连接…'
                    : status.paceReady ? '已连接，语言包就绪。' : '连接或语言包不可用，将尝试浏览器本地翻译。')}</p>
            </div>
            <Switch label="本机 SiliconPace 加速" checked={api.enabled} disabled={saving} onChange={connect} />
        </div>
        <div className="columns">
            <label className="field">回环地址
                <input type="url" spellcheck={false} value={draft.url} disabled={saving}
                    onInput={e => setDraft({ ...draft, url: e.currentTarget.value.trim() })} />
            </label>
            <label className="field">API Key
                <input type="password" autoComplete="off" value={draft.apiKey} disabled={saving}
                    onInput={e => setDraft({ ...draft, apiKey: e.currentTarget.value.trim() })} />
            </label>
        </div>
        {api.enabled && <button type="button" className="button" disabled={saving} onClick={() => connect(true)}>授权并保存连接</button>}
        {!api.enabled && api.apiKey && <button type="button" className="button" disabled={saving}
            onClick={() => save({ tinyTranslatePaceApi: { ...api, apiKey: '' } }, config.routeId)}>清除本机密钥</button>}
        <div className="row acceleration">
            <div><h3>实验性 WebGPU 加速</h3><p>短句仍推荐默认 WASM。设备或文本不支持时自动回退。</p></div>
            <Switch label="实验性 WebGPU 加速" checked={config.tinyTranslateWebGpu}
                onChange={tinyTranslateWebGpu => save({ tinyTranslateWebGpu })} />
        </div>
    </>;
}
