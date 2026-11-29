// A fetch the browser code can use in tests. It routes every request to the real route handlers over an injected store,
// so a test exercises the same bytes the browser and the server would exchange, with no network. It records each request,
// so a test can prove that the Vault Password never leaves the browser.
import { handleCreateEncryptedDocument, handleEncryptedDocumentFile, handleListDocuments } from '@/lib/api/documents';
import { handleExportVaultBackup, handleImportVaultBackup } from '@/lib/api/vaultBackup';
import { handleGetVaultEnvelope, handlePostVaultEnvelope } from '@/lib/api/vaultEnvelope';
import type { SqlStore } from '@/lib/documents/store';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface RecordedRequest {
  input: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}

export interface BrowserServer {
  fetcher: FetchLike;
  requests: RecordedRequest[];
}

export function browserServer(store: SqlStore): BrowserServer {
  const requests: RecordedRequest[] = [];
  const deps = { store };
  const fetcher: FetchLike = async (input, init) => {
    const method = init?.method ?? 'GET';
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const body = typeof init?.body === 'string' ? init.body : '';
    requests.push({ input, method, headers, body });
    const request = new Request(new URL(input, 'http://localhost'), { method, headers, body: method === 'GET' ? undefined : body });
    const path = new URL(request.url).pathname;
    if (path === '/api/vault/envelope') return method === 'GET' ? handleGetVaultEnvelope(request, deps) : handlePostVaultEnvelope(request, deps);
    if (path === '/api/vault/backup') return method === 'GET' ? handleExportVaultBackup(request, deps) : handleImportVaultBackup(request, deps);
    if (path === '/api/documents') return method === 'GET' ? handleListDocuments(request, deps) : handleCreateEncryptedDocument(request, deps);
    const file = /^\/api\/documents\/(\d+)\/file$/.exec(path);
    if (file !== null && method === 'GET') return handleEncryptedDocumentFile(request, file[1], deps);
    return Response.json({ error: 'not_found' }, { status: 404 });
  };
  return { fetcher, requests };
}
