// Consult the native editor's own embedding policy. A native window always
// remains available; never strip headers or proxy third-party editor code.
export async function embeddingPolicy(url, parentOrigin) {
  let address = new URL(url);
  const origin = address.origin;
  for (let i = 0; i < 4; i++) {
    if (
      address.origin !== origin ||
      address.protocol !== 'http:' ||
      !['localhost', '127.0.0.1'].includes(address.hostname)
    )
      return { embedAllowed: false, embedReason: '编辑器重定向到其他来源。' };
    let response;
    try {
      response = await fetch(address, { redirect: 'manual', signal: AbortSignal.timeout(3000) });
    } catch {
      return { embedAllowed: false, embedReason: '暂时无法验证编辑器的内嵌策略。' };
    }
    await response.body?.cancel();
    if (response.status >= 300 && response.status < 400 && response.headers.has('location')) {
      address = new URL(response.headers.get('location'), address);
      continue;
    }
    if (!response.ok) return { embedAllowed: false, embedReason: '原生编辑器尚未就绪。' };
    const xfo = response.headers.get('x-frame-options');
    if (xfo) return { embedAllowed: false, embedReason: '上游设置了 X-Frame-Options，请在独立窗口使用。' };
    const csp = response.headers.get('content-security-policy') || '';
    const ancestors = csp.match(/(?:^|;)\s*frame-ancestors\s+([^;]+)/i);
    if (
      ancestors &&
      !ancestors[1]
        .trim()
        .split(/\s+/)
        .some((token) => token === '*' || token === parentOrigin)
    )
      return { embedAllowed: false, embedReason: '原生编辑器的 frame-ancestors 策略限制了内嵌。' };
    return { embedAllowed: true };
  }
  return { embedAllowed: false, embedReason: '编辑器重定向次数过多。' };
}
