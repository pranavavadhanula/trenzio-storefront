import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { trevoriApiPlugin } from './server/vitePluginApi';

const SERVER_ENV_KEYS = [
  'SHOPIFY_STORE_DOMAIN',
  'SHOPIFY_STOREFRONT_TOKEN',
  'SHOPIFY_ADMIN_TOKEN',
  'SHOPIFY_WEBHOOK_SECRET',
  'SHOPIFY_API_VERSION',
  'OPENAI_API_KEY',
  'DATABASE_URL',
  'POSTGRES_URL',
  'POSTGRES_PRISMA_URL',
  'PG_POOL_MAX',
  'ADMIN_EMAIL',
  'ADMIN_PASSWORD',
  'CRON_SECRET',
  'ALLOW_INSECURE_COOKIES',
  'PRINTROVE_API_TOKEN',
  'PRINTROVE_REFRESH_TOKEN',
  'PRINTROVE_MERCHANT_ID',
  'PRINTROVE_WEBHOOK_SECRET',
  'PRINTROVE_EMAIL',
  'PRINTROVE_PASSWORD',
  'PRINTROVE_API_URL',
  'RAZORPAY_KEY_ID',
  'RAZORPAY_KEY_SECRET',
  'RAZORPAY_WEBHOOK_SECRET',
  'RESEND_API_KEY',
  'EMAIL_FROM',
  'GMAIL_USER',
  'GMAIL_APP_PASSWORD',
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_SECURE',
  'SMTP_USER',
  'SMTP_PASS',
];

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  for (const key of SERVER_ENV_KEYS) {
    if (env[key] && !process.env[key]) {
      process.env[key] = env[key];
    }
  }
  const apiKey = env.OPENAI_API_KEY || process.env.OPENAI_API_KEY || '';

  return {
    plugins: [
      react(),
      trevoriApiPlugin(apiKey),
    ],
  };
});
