/// <reference types="vite/client" />

// Assets imported for their side effects resolve through Vite, not TypeScript.
declare module '*.css';

// Full 40-character git commit sha injected by vite.config.ts.
declare const __BUILD_SHA__: string;
