import type { MediaKind } from '../../types/media.js'
import type { ModelDescriptor } from '../../types/provider.js'

// A small starting set from https://pixelrouter.ai/v1/models. The quote
// validates combinations of model, mode, ratio, resolution and duration.
export function models(kind: MediaKind): readonly ModelDescriptor[] {
  const ids =
    kind === 'image'
      ? ['bytedance/seedream-5-5', 'alibaba/qwen-image-2-1']
      : ['alibaba/wan-3-0-video', 'bytedance/seedance-2-6']
  return [
    {
      id: 'auto',
      kind,
      acceptsInputMedia: true,
      note: 'Route by prompt and settings. Export PIXEL_ROUTER_MAX_COST in USD per result. Sandbox returns saved samples.',
    },
    ...ids.map((id) => ({
      id,
      kind,
      acceptsInputMedia: true,
      note: 'Live input requires a public HTTPS image URL.',
    })),
  ]
}
