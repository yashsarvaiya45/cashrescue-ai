import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// Test React through its normal JSX runtime; Node remains the default test
// environment. Only explicitly annotated browser tests use jsdom.
export default defineConfig({ plugins: [react()] });
