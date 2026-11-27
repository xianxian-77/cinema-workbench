import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react(), {
    name: 'studio-development-csp',
    transformIndexHtml: {order: 'pre', handler: (html, context) => context.server ? html.replace("script-src 'self'", "script-src 'self' 'nonce-studio-local-dev'") : html}
  }], base: './',
  html: {cspNonce: 'studio-local-dev'},
  build: {outDir: 'dist/renderer', emptyOutDir: true},
  server: {host: '127.0.0.1', port: 5178, strictPort: true}
});
