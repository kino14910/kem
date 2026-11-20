import { randomUUID } from 'node:crypto';
import type { Protocol, WebContents } from 'electron';

export const marketWindowScheme = 'kem-window';
const prefix = `${marketWindowScheme}://document/`;
const policy = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data: blob:',
  'media-src data: blob:',
  "base-uri 'none'",
  "form-action 'none'",
  'sandbox allow-scripts',
].join('; ');

export function createMarketDocuments() {
  const documents = new Map<
    string,
    { owner: WebContents; html: string; expiry: NodeJS.Timeout }
  >();
  function remove(url: string) {
    const document = documents.get(url);
    if (document) clearTimeout(document.expiry);
    documents.delete(url);
    return document;
  }
  return {
    register(protocol: Protocol) {
      protocol.handle(marketWindowScheme, (request) => {
        const document =
          request.method === 'GET' ? remove(request.url) : undefined;
        if (!document) return new Response(null, { status: 404 });
        return new Response(document.html, {
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy': policy,
            'Connection-Allowlist': '();webrtc=block',
            'X-DNS-Prefetch-Control': 'off',
            'Cache-Control': 'no-store',
            'Referrer-Policy': 'no-referrer',
          },
        });
      });
    },
    add(owner: WebContents, html: string) {
      const url = prefix + randomUUID();
      // Connection Allowlist and native filtering backstop the CSP. Disable
      // the legacy peer connection API before any package script can run.
      const guardedHtml = `<!doctype html><script>
for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection']) {
  Object.defineProperty(window, name, { value: undefined, configurable: false, writable: false });
}
</script>${html}`;
      documents.set(url, {
        owner,
        html: guardedHtml,
        expiry: setTimeout(() => remove(url), 15_000),
      });
      return url;
    },
    owns(owner: WebContents, url: string) {
      return documents.get(url)?.owner === owner;
    },
    close(owner: WebContents, url: string) {
      if (documents.get(url)?.owner === owner) remove(url);
    },
    release(owner: WebContents) {
      for (const [url, document] of documents)
        if (document.owner === owner) remove(url);
    },
  };
}
