import { defineConfig } from 'vite';
import { resolve } from 'node:path';

const page = name => resolve(import.meta.dirname, name + '.html');

export default defineConfig({
  server: {
    host: '0.0.0.0',
    allowedHosts: ['terminal.local'],
    proxy: { '/api': `http://localhost:${process.env.API_PORT ?? 8787}` },
  },
  build: {
    rollupOptions: {
      input: { index: page('index'), login: page('login'), signup: page('signup'), invite: page('invite'), app: page('app') },
    },
  },
});
