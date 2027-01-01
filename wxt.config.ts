import {defineConfig} from 'wxt';
import preact from '@preact/preset-vite';
import {resolve} from 'path';
import fs from 'fs';


const packageJson = JSON.parse(fs.readFileSync(resolve(__dirname, 'package.json'), 'utf-8'));

function releaseVersion(tag: string) {
    const match = /^([1-9]\d{3})\.(\d{2})(\d{2})\.([1-9]\d{0,4})$/.exec(tag);
    if (!match || Number(match[4]) > 65535) throw new Error(`无效的发布版本号：${tag}`);
    const [, year, month, day, count] = match;
    const date = `${year}-${month}-${day}`;
    if (new Date(date).toJSON()?.slice(0, 10) !== date) throw new Error(`无效的发布日期：${tag}`);
    // Chrome 的 version 不允许前导零，version_name 保留完整 tag。
    return {version: `${year}.${Number(month + day)}.${count}`, version_name: tag};
}

const release = process.env.RELEASE_TAG ? releaseVersion(process.env.RELEASE_TAG) : undefined;

// See https://wxt.dev/api/config.html
export default defineConfig({
    modules: ['@wxt-dev/webextension-polyfill'],
    vite: () => ({
        plugins: [preact()],
        define: {
            'process.env.APP_VERSION': JSON.stringify(release?.version_name ?? packageJson.version),
        }
    }),
    manifest: {
        ...release,
        ...(process.env.VITE_TINYTRANSLATE_BACKEND === 'mt' && {
            cross_origin_opener_policy: { value: 'same-origin' as const },
            cross_origin_embedder_policy: { value: 'require-corp' as const },
        }),
        name: 'bilingual translate',
        short_name: 'bilingual translate',
        action: {
            default_icon: {
                16: 'icon/16.png',
                24: 'icon/24.png',
                32: 'icon/32.png',
                48: 'icon/48.png',
            },
        },
        permissions: ['storage', 'contextMenus', 'offscreen'],
        optional_host_permissions: ['http://127.0.0.1/*', 'http://localhost/*'],
        host_permissions: ['https://dkaraush.github.io/tinytranslate/models/*'],
        content_security_policy: {
            extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
        },
    },

});
