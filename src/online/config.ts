/** Where the online backend lives. Override at build time with VITE_API_BASE (used for local testing). */
export const API_BASE: string = (import.meta.env.VITE_API_BASE as string | undefined) ?? 'https://vivek-telestrations.vivek-telestrations.workers.dev';
export const WS_BASE: string = API_BASE.replace(/^http/, 'ws');
