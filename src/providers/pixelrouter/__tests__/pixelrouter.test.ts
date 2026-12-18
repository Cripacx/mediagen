import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { loadGenerationClient, loadProbe, requireProvider } from '../../registry.js'
import type { GenerationRequest } from '../../../types/media.js'

const provider = requireProvider('pixelrouter')
const http = vi.fn<typeof fetch>()
const live = 'pr_live_' + 'a'.repeat(64)
const testKey = 'pr_test_' + 'a'.repeat(48)
const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), progress: vi.fn() }
const funds = { sandbox: false, available_usd: 1, key_remaining_usd: null, frozen: false }
const quote = { sandbox: false, type: 'image', model: 'publisher/new', cost_usd: 0.04 }
const image = { kind: 'image', prompt: 'Quiet lake' } as const
const inputMedia = 'https://example.org/lake.jpg'

async function generate(request: GenerationRequest, apiKey = live) {
  const model = request.model ?? provider.defaultModel(request.kind, 'balanced')
  provider.validate(request, model)
  const client = await loadGenerationClient(provider, request.kind)
  return client.generate(request, { apiKey, model, log })
}

function body(index: number): unknown {
  return JSON.parse(http.mock.calls[index]?.[1]?.body as string) as unknown
}

beforeEach(() => {
  vi.stubGlobal('fetch', http.mockReset())
  vi.stubEnv('PIXEL_ROUTER_MAX_COST', '0.75')
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('verifies keys with a balance check only', async () => {
  http.mockResolvedValueOnce(Response.json(funds))
  const probe = await loadProbe(provider)
  await probe!({ apiKey: live })
  expect(http).toHaveBeenCalledExactlyOnceWith(
    'https://pixelrouter.ai/v1/balance',
    expect.objectContaining({
      method: 'GET',
      redirect: 'error',
      headers: { Authorization: 'Bearer ' + live },
    }),
  )
})

it('pins Auto, requotes, and fetches a relative sandbox sample without credentials', async () => {
  const sandboxQuote = { ...quote, sandbox: true }
  http
    .mockResolvedValueOnce(Response.json(sandboxQuote))
    .mockResolvedValueOnce(Response.json(sandboxQuote))
    .mockResolvedValueOnce(Response.json({ ...funds, sandbox: true }))
    .mockResolvedValueOnce(
      Response.json({
        ...sandboxQuote,
        id: 'gen_123',
        status: 'completed',
        output: '/media/sample.webp',
      }),
    )
    .mockResolvedValueOnce(new Response('RIFF0000WEBP'))
  const result = await generate({ ...image, aspectRatio: '1:1' }, testKey)
  expect(result).toMatchObject({ mimeType: 'image/webp', requestId: 'gen_123' })
  expect(body(0)).toEqual({
    model: 'auto',
    type: 'image',
    prompt: image.prompt,
    aspect_ratio: '1:1',
    max_cost: 0.75,
  })
  expect(body(1)).toMatchObject({ model: quote.model, max_cost: 0.75 })
  expect(body(3)).toMatchObject({ model: quote.model, max_cost: 0.04 })
  expect(http.mock.calls[4]?.[0]).toBe('https://pixelrouter.ai/media/sample.webp')
  expect(http.mock.calls[4]?.[1]?.headers).toBeUndefined()
})

it('replays a lost submit once with the same key and polls the same video until complete', async () => {
  const model = 'alibaba/wan-3-0-video'
  const video = { ...quote, type: 'video', model, cost_usd: 0.32 }
  const pending = { ...video, id: 'live_123', status: 'pending', retry_after_seconds: 0.001 }
  http
    .mockResolvedValueOnce(Response.json(video))
    .mockResolvedValueOnce(Response.json(funds))
    .mockRejectedValueOnce(new Error('lost'))
    .mockResolvedValueOnce(Response.json(pending, { status: 202 }))
    .mockResolvedValueOnce(Response.json({ ...pending, status: 'unknown' }))
    .mockResolvedValueOnce(
      Response.json({
        ...pending,
        status: 'completed',
        output: 'https://cdn.example.org/lake.mp4',
      }),
    )
    .mockResolvedValueOnce(new Response('0000ftyp'))
  const result = await generate({
    kind: 'video',
    prompt: image.prompt,
    model,
    duration: 5,
    size: '720P',
    inputMedia,
  })
  expect(result.mimeType).toBe('video/mp4')
  expect(body(2)).toMatchObject({
    duration: 5,
    resolution: '720p',
    first_frame: inputMedia,
    max_cost: 0.32,
  })
  expect(body(2)).toEqual(body(3))
  const headers = http.mock.calls[2]?.[1]?.headers
  expect(new Headers(headers).get('Idempotency-Key')).toMatch(/^[a-f0-9-]{36}$/)
  expect(headers).toEqual(http.mock.calls[3]?.[1]?.headers)
  for (const index of [4, 5])
    expect(http.mock.calls[index]?.[0]).toBe('https://pixelrouter.ai/v1/generations/live_123')
  expect(http.mock.calls[6]?.[1]?.headers).toBeUndefined()
})

it('forwards image references and stops immediately on terminal failure', async () => {
  http
    .mockResolvedValueOnce(Response.json(quote))
    .mockResolvedValueOnce(Response.json(funds))
    .mockResolvedValueOnce(Response.json({ ...quote, id: 'live_123', status: 'failed' }))
  await expect(generate({ ...image, model: quote.model, inputMedia, size: '2K' })).rejects.toThrow(
    /failed/,
  )
  expect(body(2)).toMatchObject({ reference_images: [inputMedia], resolution: '2k' })
  expect(http).toHaveBeenCalledTimes(3)
})

it.each([
  { ...quote, cost_usd: 1 },
  { ...quote, sandbox: true },
  { ...quote, model: 'other/model' },
])('rejects unsafe quotes before spending', async (response) => {
  http.mockResolvedValueOnce(Response.json(response))
  await expect(generate({ ...image, model: quote.model })).rejects.toThrow()
  expect(http).toHaveBeenCalledTimes(1)
})

it('respects the key limit independently of the wallet', async () => {
  http
    .mockResolvedValueOnce(Response.json(quote))
    .mockResolvedValueOnce(Response.json({ ...funds, key_remaining_usd: 0.02 }))
  await expect(generate({ ...image, model: quote.model })).rejects.toThrow(/funds/)
  expect(http).toHaveBeenCalledTimes(2)
})

it('rejects local inputs, live-only sandbox options and missing caps before network access', async () => {
  await expect(generate({ ...image, inputMedia: 'file.png' })).rejects.toThrow(/HTTPS/)
  await expect(generate({ ...image, size: '1K' }, testKey)).rejects.toThrow(/Sandbox/)
  vi.stubEnv('PIXEL_ROUTER_MAX_COST', undefined)
  await expect(generate(image)).rejects.toThrow(/limit/)
  expect(http).not.toHaveBeenCalled()
})

it('distinguishes blocked content from bad credentials without echoing upstream details', async () => {
  http.mockResolvedValueOnce(
    Response.json({ code: 'content_policy', error: live }, { status: 403 }),
  )
  await expect(generate(image)).rejects.toMatchObject({
    code: 'CONTENT_BLOCKED',
    message: expect.not.stringContaining(live) as string,
  })
  expect(http).toHaveBeenCalledTimes(1)
})

it('rejects a sandbox result outside the API origin before fetching it', async () => {
  const sample = { ...quote, sandbox: true }
  http
    .mockResolvedValueOnce(Response.json(sample))
    .mockResolvedValueOnce(Response.json({ ...funds, sandbox: true }))
    .mockResolvedValueOnce(
      Response.json({
        ...sample,
        id: 'gen_123',
        status: 'completed',
        output: 'https://other.example.org/asset.png',
      }),
    )
  await expect(generate({ ...image, model: quote.model }, testKey)).rejects.toThrow(/output URL/)
  expect(http).toHaveBeenCalledTimes(3)
})
