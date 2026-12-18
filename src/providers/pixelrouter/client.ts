import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { ERROR_CODE, MediagenError } from '../../core/errors.js'
import type { GenerationClientFactory } from '../../types/provider.js'
import { pollUntilDone } from '../shared/polling.js'
import { api, sandbox } from './api.js'
import { download } from './download.js'
import { balance } from './probe.js'

const receipt = z.object({
  id: z.string().regex(/^(live|gen)_[a-zA-Z0-9-]+$/),
  type: z.enum(['image', 'video']),
  model: z.string(),
  status: z.enum(['pending', 'unknown', 'completed', 'failed']),
  output: z.string().nullish(),
  retry_after_seconds: z.number().positive().optional(),
})

export const createClient: GenerationClientFactory = () => ({
  async generate({ kind, prompt, aspectRatio, duration, size, inputMedia }, options) {
    const test = sandbox(options.apiKey)
    if (test && (duration !== undefined || size !== undefined || inputMedia !== undefined)) {
      throw new MediagenError(ERROR_CODE.VALIDATION_ERROR, 'Sandbox returns saved samples.', {
        hint: 'Omit --duration, --size and --input to use the sandbox.',
      })
    }
    // Only the host can set the per-generation cap, never the prompt or MCP input.
    const limit = Number(process.env['PIXEL_ROUTER_MAX_COST'])
    if (!Number.isFinite(limit) || limit <= 0) {
      throw new MediagenError(ERROR_CODE.CONFIG_ERROR, 'Pixel Router requires a spending limit.', {
        hint: 'Export PIXEL_ROUTER_MAX_COST as a positive USD amount per result.',
      })
    }
    const input = {
      type: kind,
      model: options.model,
      prompt,
      max_cost: limit,
      aspect_ratio: aspectRatio,
      duration,
      resolution: size?.toLowerCase(),
      ...(inputMedia &&
        (kind === 'video' ? { first_frame: inputMedia } : { reference_images: [inputMedia] })),
    }
    const quote = () =>
      api(
        options,
        'quotes',
        z.object({
          type: z.literal(kind),
          model: z
            .string()
            .min(1)
            .refine((id) => id !== 'auto' && (input.model === 'auto' || input.model === id)),
          cost_usd: z.number().nonnegative().max(input.max_cost),
        }),
        input,
      )

    if (input.model === 'auto') {
      input.model = (await quote()).model
    }
    const price = (await quote()).cost_usd
    const funds = await balance(options)
    if (
      funds.frozen ||
      price > Math.min(funds.available_usd, funds.key_remaining_usd ?? Infinity)
    ) {
      throw new MediagenError(ERROR_CODE.CONFIG_ERROR, 'Pixel Router funds unavailable.', {
        hint:
          'Check your balance and key limit in the ' + (test ? 'sandbox' : 'live') + ' dashboard.',
      })
    }
    options.log.info(
      (test ? 'Sandbox sample' : 'Live generation') + ' with ' + input.model + ' at $' + price,
    )
    // Even a zero-cost quote requires a positive max_cost.
    input.max_cost = price || Math.min(limit, 0.000001)
    const job = await api(options, 'generations', receipt, input, randomUUID())
    const { id } = job
    options.log.debug('Pixel Router job ' + id)

    function output(current: z.infer<typeof receipt>) {
      if (current.id !== id || current.type !== kind || current.model !== input.model) {
        throw new MediagenError(ERROR_CODE.API_ERROR, 'Unexpected Pixel Router receipt.')
      }
      if (current.status === 'pending' || current.status === 'unknown') return undefined
      if (current.status === 'failed' || !current.output) {
        throw new MediagenError(
          ERROR_CODE.API_ERROR,
          current.status === 'failed'
            ? `Pixel Router job ${id} failed.`
            : `Pixel Router job ${id} has no available output.`,
          { hint: 'Check the job in your dashboard before generating again.' },
        )
      }
      return current.output
    }

    const url =
      output(job) ??
      (await pollUntilDone(
        async () => {
          const current = await api(options, 'generations/' + encodeURIComponent(id), receipt)
          const value = output(current)
          return value ? { status: 'done', value } : { status: 'pending' }
        },
        {
          initialDelayMs: (job.retry_after_seconds ?? 5) * 1000,
          log: options.log,
          label: 'Waiting for ' + id,
          timeoutMs: 90 * 60_000,
          ...(options.signal && { signal: options.signal }),
        },
      ))
    return { ...(await download(url, kind, test, options.signal)), requestId: id }
  },
})
