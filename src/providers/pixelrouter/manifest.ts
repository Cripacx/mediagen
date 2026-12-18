import { ERROR_CODE, MediagenError } from '../../core/errors.js'
import type { ProviderManifest } from '../../types/provider.js'
import { models } from './models.js'

export const pixelRouterManifest = {
  id: 'pixelrouter',
  label: 'Pixel Router',
  credential: {
    envVar: 'PIXEL_ROUTER_API_KEY',
    description: 'your Pixel Router sandbox or live API key',
    signupUrl: 'https://pixelrouter.ai/dashboard?tab=keys',
  },
  kinds: ['image', 'video'],
  defaultModel: () => 'auto',
  listModels: models,
  validate({ kind, duration, inputMedia }) {
    if (
      duration !== undefined &&
      (kind !== 'video' || !Number.isInteger(duration) || duration <= 0)
    ) {
      throw new MediagenError(
        ERROR_CODE.VALIDATION_ERROR,
        'Pixel Router accepts a positive whole number of seconds for video only.',
      )
    }
    if (inputMedia !== undefined) {
      const url = URL.canParse(inputMedia) ? new URL(inputMedia) : undefined
      if (url?.protocol !== 'https:' || url.username || url.password || url.port) {
        throw new MediagenError(
          ERROR_CODE.VALIDATION_ERROR,
          'Pixel Router needs a public HTTPS image URL.',
          {
            hint: 'Pass a JPG, PNG or WebP URL without embedded credentials or redirects to --input. Local files are never uploaded.',
          },
        )
      }
    }
  },
  // Both media types share the same quote and generation endpoints.
  clients: {
    image: async () => (await import('./client.js')).createClient,
    video: async () => (await import('./client.js')).createClient,
  },
  probe: async () => (await import('./probe.js')).probe,
} as const satisfies ProviderManifest
