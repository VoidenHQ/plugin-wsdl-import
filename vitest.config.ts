import { defineConfig } from 'vitest/config'

// The importer uses DOMParser, so tests need a DOM.
export default defineConfig({ test: { globals: true, environment: 'jsdom' } })
