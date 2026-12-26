/**
 * The bytes of a request, counted as they arrive: Content-Length can lie.
 * "broken" when the sender hangs up. After "too_large" the answer needs
 * `Connection: close`: what was left unread is in the way of the next request
 * on that connection, which would get no answer.
 */
export async function bytesOf(
  req: Request,
  most: number,
): Promise<Buffer | "broken" | "too_large"> {
  const reader = req.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (reader) {
    const read = await reader.read().catch(() => null);
    if (!read) return "broken";
    if (read.done) break;
    size += read.value.byteLength;
    if (size > most) {
      // Not waited for: the answer does not depend on it.
      reader.cancel().catch(() => {});
      return "too_large";
    }
    chunks.push(read.value);
  }
  return Buffer.concat(chunks);
}
