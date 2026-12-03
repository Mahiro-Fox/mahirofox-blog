import dns from 'node:dns/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isPrivateIpAddress,
  isSafeTarget,
  readCappedText,
  safeFetch,
  UnsafeTargetError,
} from '@/lib/shared/safe-fetch';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('isPrivateIpAddress', () => {
  it('拦截常见 IPv4 内网、回环、元数据与保留地址', () => {
    expect(isPrivateIpAddress('127.0.0.1')).toBe(true);
    expect(isPrivateIpAddress('10.0.0.5')).toBe(true);
    expect(isPrivateIpAddress('172.16.0.1')).toBe(true);
    expect(isPrivateIpAddress('172.31.255.254')).toBe(true);
    expect(isPrivateIpAddress('192.168.1.1')).toBe(true);
    expect(isPrivateIpAddress('169.254.169.254')).toBe(true);
    expect(isPrivateIpAddress('100.64.0.1')).toBe(true);
    expect(isPrivateIpAddress('0.0.0.0')).toBe(true);
    expect(isPrivateIpAddress('224.0.0.1')).toBe(true);
  });

  it('放行公网 IPv4 地址', () => {
    expect(isPrivateIpAddress('8.8.8.8')).toBe(false);
    expect(isPrivateIpAddress('1.1.1.1')).toBe(false);
    expect(isPrivateIpAddress('172.32.0.1')).toBe(false);
  });

  it('拦截 IPv6 回环、ULA、链路本地与 IPv4-mapped 绕过格式', () => {
    expect(isPrivateIpAddress('::1')).toBe(true);
    expect(isPrivateIpAddress('[::1]')).toBe(true);
    expect(isPrivateIpAddress('fe80::1')).toBe(true);
    expect(isPrivateIpAddress('fd00::1')).toBe(true);
    expect(isPrivateIpAddress('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateIpAddress('[::ffff:7f00:1]')).toBe(true);
    expect(isPrivateIpAddress('::ffff:169.254.169.254')).toBe(true);
    expect(isPrivateIpAddress('::ffff:10.0.0.1')).toBe(true);
    expect(isPrivateIpAddress('64:ff9b::127.0.0.1')).toBe(true);
  });

  it('放行公网 IPv6 与公网 IPv4-mapped 地址', () => {
    expect(isPrivateIpAddress('2606:4700:4700::1111')).toBe(false);
    expect(isPrivateIpAddress('::ffff:8.8.8.8')).toBe(false);
  });
});

describe('isSafeTarget', () => {
  it('拦截非 http/https、带凭据及直连内网 IP 的 URL', async () => {
    expect(await isSafeTarget('file:///etc/passwd')).toBe(false);
    expect(await isSafeTarget('https://user:pass@example.com')).toBe(false);
    expect(await isSafeTarget('http://127.0.0.1:8080/api')).toBe(false);
    expect(await isSafeTarget('http://[::ffff:127.0.0.1]/')).toBe(false);
    expect(await isSafeTarget('not-a-url')).toBe(false);
  });

  it('DNS 解析出任一内网 IP 时拦截', async () => {
    vi.spyOn(dns, 'lookup').mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
      { address: '10.0.0.1', family: 4 },
    ] as never);

    expect(await isSafeTarget('https://mixed.example.com')).toBe(false);
  });

  it('DNS 仅解析出公网 IP 时放行', async () => {
    vi.spyOn(dns, 'lookup').mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
    ] as never);

    expect(await isSafeTarget('https://example.com/post')).toBe(true);
  });
});

describe('safeFetch & readCappedText', () => {
  it('拦截首跳内网地址且不发起网络请求', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(safeFetch('http://127.0.0.1:8080/health')).rejects.toThrow(
      UnsafeTargetError
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('拦截重定向跳转到内网地址（防 302 SSRF 绕过）', async () => {
    vi.spyOn(dns, 'lookup').mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
    ] as never);

    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { location: 'http://169.254.169.254/latest/meta-data/' },
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(safeFetch('https://evil.example.com/og')).rejects.toThrow(
      UnsafeTargetError
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('允许安全的公网重定向并返回 finalUrl', async () => {
    vi.spyOn(dns, 'lookup').mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
    ] as never);

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 301,
          headers: { location: 'https://example.com/final' },
        })
      )
      .mockResolvedValueOnce(new Response('hello world', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const { response, finalUrl } = await safeFetch('https://example.com/start');
    expect(finalUrl).toBe('https://example.com/final');
    expect(await readCappedText(response, 5)).toBe('hello');
  });
});
