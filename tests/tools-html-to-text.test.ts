import { htmlToText } from '@/mastra/tools';
import { describe, expect, it, vi } from 'vitest';

// go-api 会连锁加载 @/config（读站点 env），单测里用不到，mock 掉避免 import 期就炸
vi.mock('@/lib/integrations/go-api', () => ({ goFetch: vi.fn() }));

// web_fetch 从「调 python 子进程」改成纯 TS 之后，去标签这一步是自己写的，
// 用单测钉住几个真实网页里最容易出错的地方。
describe('htmlToText', () => {
  it('整块丢掉 script / style / head', () => {
    const html = `
      <html><head><title>标题</title><style>.a{color:red}</style></head>
      <body><script>var a = 1 < 2;</script><p>正文</p></body></html>`;
    const text = htmlToText(html);
    expect(text).toBe('正文');
    expect(text).not.toContain('var a');
    expect(text).not.toContain('color:red');
    expect(text).not.toContain('标题');
  });

  it('块级标签换行，不会把两段粘成一行', () => {
    const html = '<p>第一段</p><div>第二段</div><li>条目</li>';
    expect(htmlToText(html)).toBe('第一段\n第二段\n条目');
  });

  it('br 换行，行内标签只留文字', () => {
    const html = 'A<br/>B<span>C</span>D';
    expect(htmlToText(html)).toBe('A\nBCD');
  });

  it('解码命名实体与数字实体', () => {
    const html = '&lt;div&gt; a&nbsp;&amp;&nbsp;b &#39;q&#39; &#x4e2d;';
    expect(htmlToText(html)).toBe("<div> a & b 'q' 中");
  });

  it('压缩缩进与连续空行', () => {
    const html = '<p>   hello    world   </p>\n\n\n<p>   </p><p>tail</p>';
    expect(htmlToText(html)).toBe('hello world\ntail');
  });

  it('空内容不报错', () => {
    expect(htmlToText('')).toBe('');
  });
});
