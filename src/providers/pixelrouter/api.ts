import { setTimeout as wait } from 'node:timers/promises'
import { z } from 'zod'
import { ERROR_CODE, MediagenError } from '../../core/errors.js'
import type { ProbeOptions } from '../../types/provider.js'

export const ORIGIN = 'https://pixelrouter.ai'

export function sandbox(key: string): boolean {
  if (/^pr_test_[0-9a-f]{48}$/.test(key)) return true
  if (/^pr_live_[0-9a-f]{64}$/.test(key)) return false
  throw new MediagenError(ERROR_CODE.CONFIG_ERROR, 'Invalid Pixel Router key format.', {
    hint: 'Use a pr_test_ or pr_live_ key from the Pixel Router dashboard.',
  })
}

export function timeout(signal?: AbortSignal): AbortSignal {
  const limit = AbortSignal.timeout(60_000)
  return signal ? AbortSignal.any([signal, limit]) : limit
}

// Never echo upstream messages, request bodies or signed download URLs.
function failure(status: number, code: unknown) {
  if (code === 'content_policy') {
    return new MediagenError(
      ERROR_CODE.CONTENT_BLOCKED,
      'Pixel Router declined the request under its content policy.',
      { hint: 'Review the prompt and any reference image.' },
    )
  }
  if (status === 401 || status === 403) {
    return new MediagenError(ERROR_CODE.CONFIG_ERROR, 'Pixel Router refused access.', {
      hint: 'Check PIXEL_ROUTER_API_KEY and the account mode.',
    })
  }
  if (code === 'max_cost_exceeded') {
    return new MediagenError(
      ERROR_CODE.VALIDATION_ERROR,
      'No matching model within PIXEL_ROUTER_MAX_COST.',
      { hint: 'Try a different size, duration or model.' },
    )
  }
  if (status === 400 || status === 422) {
    return new MediagenError(
      ERROR_CODE.VALIDATION_ERROR,
      'Pixel Router declined the requested settings.',
      { hint: 'Check the model and input options at https://pixelrouter.ai/models.' },
    )
  }
  return new MediagenError(
    ERROR_CODE.API_ERROR,
    'Pixel Router request failed (HTTP ' + status + ').',
    {
      hint:
        status === 402
          ? 'Check your balance and key limit.'
          : 'Check the dashboard before starting a new generation.',
    },
  )
}

export async function api<T>(
  options: ProbeOptions,
  path: string,
  schema: z.ZodType<T>,
  input?: object,
  token?: string,
): Promise<T> {
  const test = sandbox(options.apiKey)
  const request: RequestInit = {
    method: input ? 'POST' : 'GET',
    redirect: 'error',
    headers: {
      Authorization: 'Bearer ' + options.apiKey,
      ...(input && { 'Content-Type': 'application/json' }),
      ...(token && { 'Idempotency-Key': token }),
    },
    ...(input && { body: JSON.stringify(input) }),
  }
  // One bounded retry, including an ambiguous submit. Keep the exact body
  // and token and never restart the quote/balance sequence on a retry.
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(ORIGIN + '/v1/' + path, {
      ...request,
      signal: timeout(options.signal),
    }).catch(() => undefined)
    const data: unknown = await response?.json().catch(() => undefined)
    if (options.signal?.aborted) throw new MediagenError(ERROR_CODE.API_ERROR, 'Cancelled.')
    const status = response?.status ?? 0
    if (attempt === 0 && (!response || status === 429 || status >= 500 || (response.ok && !data))) {
      const seconds = Number(response?.headers.get('Retry-After') ?? 1)
      if (seconds >= 0 && seconds <= 30) {
        await wait(Math.max(seconds, 1) * 1000, undefined, { signal: options.signal })
        continue
      }
    }
    if (!response)
      throw new MediagenError(ERROR_CODE.NETWORK_ERROR, 'Pixel Router could not be reached.', {
        hint: 'Check the dashboard before starting a new generation.',
      })
    if (!response.ok)
      throw failure(status, z.object({ code: z.string() }).safeParse(data).data?.code)
    const result = schema.safeParse(data)
    if (!result.success || !z.object({ sandbox: z.literal(test) }).safeParse(data).success) {
      throw new MediagenError(
        ERROR_CODE.API_ERROR,
        'Unexpected Pixel Router response or account mode.',
      )
    }
    return result.data
  }
}
