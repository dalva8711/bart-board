// Vercel entry (zero-config Express): default-exports the app and never listens.
// Local runs (npm run dev/mock/start) use server/index.js instead.
// Vercel detects an Express entrypoint by a root file that imports `express`, hence the bare import.
import 'express';
import { createApp } from './server/app.js';

const apiKey = process.env.BART_API_KEY;
if (!apiKey) console.warn('BART_API_KEY is not set: live BART requests will fail. Set it in the Vercel project environment variables.');

export default createApp({ apiKey });
