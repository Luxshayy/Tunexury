import { defineConfig } from 'vite';

export default defineConfig({
  // Relative asset URLs, so the build works at a domain root or in a sub-folder
  // such as GitHub Pages (https://<user>.github.io/Tunexury/).
  base: './',
  server: { port: 5173, host: true },
  build: {
    target: 'es2020',
    sourcemap: true,
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        // Split heavy vendors so app code changes don't bust their cache.
        manualChunks(id) {
          if (id.includes('node_modules/three')) return 'three';
          if (id.includes('node_modules/gsap')) return 'gsap';
          return undefined;
        },
      },
    },
  },
});
