// Reads the text of an uploaded personal document so the extractor has something to work on. The
// text is used in memory and never stored: it contains the full ID number.
//   local:      PDF text layer (pdfjs), then OCR (tesseract) for scans and photos
//   cloudflare: PDF text layer only. A Worker cannot run OCR, so an image yields null and the
//               document is saved flagged for review, to be completed by the person who uploaded it.
import { isCloudflareRuntime } from '@/lib/db/driver';
import { detectType } from '@/lib/extraction/detectType';

export async function readDocumentText(bytes: Uint8Array): Promise<string | null> {
  const type = detectType(bytes);
  if (type !== 'pdf' && type !== 'png' && type !== 'jpeg') return null;
  try {
    if (isCloudflareRuntime()) {
      if (type !== 'pdf') return null;
      const { extractPdfTextPure } = await import('@/lib/cloud/extract');
      return await extractPdfTextPure(bytes);
    }
    const { normalizeText } = await import('@/lib/extraction/normalizeText');
    const text = await normalizeText(bytes, type);
    if (text !== null && text.trim() !== '') return text;
    const { getDefaultOcrEngine } = await import('@/lib/extraction/ocr');
    return await getDefaultOcrEngine().recognize({ bytes, type });
  } catch {
    // An unreadable file is saved for review, not turned into an error that loses the upload.
    return null;
  }
}
