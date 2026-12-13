import { defineConfig, minimal2023Preset } from '@vite-pwa/assets-generator/config'

export default defineConfig({
  preset: {
    ...minimal2023Preset,
    transparent: { ...minimal2023Preset.transparent, sizes: [64, 192, 512], padding: 0 },
    maskable: { sizes: [512], padding: 0.3, resizeOptions: { background: '#2D2322', fit: 'contain' } },
    apple: { sizes: [180], padding: 0 },
  },
  images: ['public/enve-library.svg'],
})
