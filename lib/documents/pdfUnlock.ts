export interface PdfUnlocker { unlock(bytes: Uint8Array, password: string): Promise<Uint8Array> }
/** Browser-only adapter boundary. The default implementation is intentionally absent because PDF
 * password handling must be supplied by a client-side PDF library, never by a server route. */
export function createPdfUnlocker(unlock: PdfUnlocker['unlock']): PdfUnlocker { return { unlock } }
