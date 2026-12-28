import { describe, expect, it } from 'vitest';
import { sanitizeTranslatedHtml } from '../entrypoints/main/sanitize';

describe('sanitizeTranslatedHtml — 单语模式译文净化', () => {
    it('保留正常文本和安全的内联标签及链接', () => {
        const input = '阅读 <a href="https://example.com" class="lnk"><strong>示例</strong></a> 文档';
        expect(sanitizeTranslatedHtml(input)).toBe(input);
    });

    it('移除危险标签、事件处理器、危险协议和危险样式', () => {
        const dirty = '安全<script>alert(1)</script><img src="x" onerror="alert(2)"><a href="javascript:alert(3)">点我</a><iframe srcdoc="<p>x</p>"></iframe><span style="width:expression(alert(4))">字</span>';
        const clean = sanitizeTranslatedHtml(dirty);
        expect(clean).not.toMatch(/<script|<iframe|onerror|javascript:|srcdoc|expression\(/i);
        expect(clean).toContain('安全');
        expect(clean).toContain('点我');
        expect(clean).toContain('字');
    });

    it('无 HTML 标签的纯文本原样返回', () => {
        expect(sanitizeTranslatedHtml('Hello world')).toBe('Hello world');
    });
});
