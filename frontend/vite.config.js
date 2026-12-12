import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import vercel from './vercel.json';

export default defineConfig(({ mode }) => {
  const { API_ORIGIN } = loadEnv(mode, process.cwd(), 'API_');
  // Fall back to the same upstream as Vercel on a fresh checkout.
  const target = new URL(API_ORIGIN || vercel.rewrites[0].destination).origin;
  const proxy = { '^/api(?:/|$)': { target, changeOrigin: true } };

  return {
    plugins: [react()],
    server: { port: 5173, strictPort: true, proxy },
    preview: { proxy },
  };
});
