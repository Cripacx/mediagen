import { z } from 'zod'
import type { Probe, ProbeOptions } from '../../types/provider.js'
import { api } from './api.js'

export function balance(options: ProbeOptions) {
  return api(
    options,
    'balance',
    z.object({
      available_usd: z.number(),
      key_remaining_usd: z.number().nullish(),
      frozen: z.boolean(),
    }),
  )
}

export const probe: Probe = async (options) => {
  await balance(options)
}
