import { ERROR_CODE, MediagenError } from '../../core/errors.js'
import { sniffMediaType } from '../../core/mediaType.js'
import type { MediaKind } from '../../types/media.js'
import { ORIGIN, timeout } from './api.js'

// Download outside the authenticated transport. Sandbox samples are relative
// paths, and live results can be signed URLs on a supplier's CDN.
export async function download(path: string, kind: MediaKind, test: boolean, signal?: AbortSignal) {
  const url = URL.canParse(path, ORIGIN) ? new URL(path, ORIGIN) : undefined
  if (
    url?.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    (test && url.origin !== ORIGIN)
  ) {
    throw new MediagenError(ERROR_CODE.API_ERROR, 'Unexpected Pixel Router output URL.')
  }

  const response = await fetch(url.href, { redirect: 'error', signal: timeout(signal) }).catch(
    () => undefined,
  )
  if (!response?.ok || !response.body) {
    throw new MediagenError(
      ERROR_CODE.NETWORK_ERROR,
      'Could not download the Pixel Router result.',
      {
        hint: 'Check the job in your dashboard. Output links expire.',
      },
    )
  }
  const limit = (kind === 'video' ? 256 : 32) * 1024 * 1024
  const chunks: Uint8Array[] = []
  let total = 0
  for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
    total += chunk.byteLength
    if (total > limit) {
      throw new MediagenError(
        ERROR_CODE.API_ERROR,
        'Pixel Router output exceeded the download limit.',
      )
    }
    chunks.push(chunk)
  }
  const data = Buffer.concat(chunks)
  const mimeType = sniffMediaType(data)?.mimeType
  if (!mimeType?.startsWith(kind + '/'))
    throw new MediagenError(ERROR_CODE.API_ERROR, 'Unexpected Pixel Router output format.')
  return { data, mimeType }
}
