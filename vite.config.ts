import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig } from 'vite';

/**
 * Runs the server along with the page, in development too. Its debugger is off, because it needs a port
 * of its own, and Vite would not start if that was taken.
 */
export default defineConfig({ plugins: [cloudflare({ inspectorPort: false })] });
