export function encodeGatewayBody(body?: object) {
  if (body === undefined) return {};
  if (body instanceof Blob) {
    return { headers: { 'Content-Type': 'application/octet-stream' }, body };
  }
  return {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}
