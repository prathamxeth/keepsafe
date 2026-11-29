// Minimal offline declarations for the optional Cloudflare build dependency. When Cloudflare tooling
// is installed, its own declarations provide the same runtime APIs and this file remains compatible.
declare module '@opennextjs/cloudflare' {
  export interface CloudflareContext<E = CloudflareEnv> {
    env: E;
    cf?: Record<string, unknown>;
    ctx: ExecutionContext;
  }
  export function getCloudflareContext(options?: { async?: false }): CloudflareContext;
  export function getCloudflareContext(options: { async: true }): Promise<CloudflareContext>;
  export function defineConfig(config?: Record<string, unknown>): Record<string, unknown>;
  export function defineCloudflareConfig(config?: Record<string, unknown>): Record<string, unknown>;
  export function initOpenNextCloudflareForDev(): void;
}

declare interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(column?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[]; success: boolean; meta?: Record<string, unknown> }>;
  run(): Promise<{ success: boolean; meta?: { last_row_id?: number; changes?: number } }>;
}

declare interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<Array<{ results?: T[]; success: boolean; meta?: Record<string, unknown> }>>;
  exec(query: string): Promise<{ count: number; duration: number }>;
}

declare interface R2ObjectBody {
  body: ReadableStream<Uint8Array>;
  httpEtag: string;
  writeHttpMetadata(headers: Headers): void;
}

declare interface R2Bucket {
  head(key: string): Promise<{ key: string; size: number; httpEtag: string } | null>;
  get(key: string): Promise<R2ObjectBody | null>;
  put(key: string, value: ArrayBuffer | ArrayBufferView | ReadableStream | string, options?: { httpMetadata?: Record<string, string> }): Promise<unknown>;
  delete(key: string | string[]): Promise<void>;
}

declare interface CloudflareEnv {
  DB: D1Database;
  /** Optional. When present, R2 is used for document storage; without it, BLOBs go to vault_blobs in D1. */
  VAULT_BUCKET?: R2Bucket;
  ASSETS?: { fetch(request: Request): Promise<Response> };
  PAPERTRAIL_RUNTIME?: string;
  PAPERTRAIL_DEMO_MODE?: string;
  PAPERTRAIL_SHARE_TOKEN?: string;
  /** Optional secret (`wrangler secret put GEMINI_API_KEY`). Read only by POST /api/chat, on the server. */
  GEMINI_API_KEY?: string;
}
