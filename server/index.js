import { createApp } from './app.js';

const port = Number(process.env.PORT) || 8080;
const host = process.env.HOST || '127.0.0.1';
const mock = process.argv.includes('--mock');
const apiKey = process.env.BART_API_KEY;

if (!mock && !apiKey) {
  console.warn('BART_API_KEY is not set: live BART requests will fail. Set it in .env or use --mock.');
}

createApp({ mock, apiKey }).listen(port, host, () => {
  console.log(`BART board listening on http://${host}:${port}${mock ? ' (mock data)' : ''}`);
});
