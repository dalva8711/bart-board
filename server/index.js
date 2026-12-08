import { createApp } from './app.js';

const port = Number(process.env.PORT) || 8080;
const host = process.env.HOST || '127.0.0.1';
const mock = process.argv.includes('--mock');

createApp({ mock }).listen(port, host, () => {
  console.log(`BART board listening on http://${host}:${port}${mock ? ' (mock data)' : ''}`);
});
