import { describe, expect, it } from 'vitest';
import { buildPdf } from '../../helpers/pdf';
import { htmlToText, normalizeText, normalizeWhitespace } from '@/lib/extraction/normalizeText';

const bytes = (s: string) => new TextEncoder().encode(s);

describe('normalizeWhitespace', () => {
  it('normalizes line endings, collapses spaces and blank lines, and trims', () => {
    expect(normalizeWhitespace('\uFEFF  a \t b \r\n\r\n\r\n\r\n c\u00A0d  \r')).toBe('a b\n\nc d');
  });
});

describe('htmlToText', () => {
  it('keeps line breaks for br, tr, p and li and drops other tags', () => {
    const html =
      '<html><head><title>x</title><style>p{}</style></head><body>' +
      '<p>Acme <b>Store</b></p><table><tr><td>Total</td><td>&euro;5,00</td></tr></table>' +
      '<ul><li>One<br>Two</li><li>Three</li></ul><script>var a="<p>"</script><!-- c --></body></html>';
    expect(htmlToText(html)).toBe('Acme Store\nTotal €5,00\nOne\nTwo\nThree');
  });

  it('decodes numeric entities and does not double-decode', () => {
    expect(htmlToText('&#8377;10 &amp;lt; &#x24;1 &#xD800; &unknown;')).toBe('₹10 &lt; $1 \uFFFD &unknown;');
  });
});

describe('normalizeText', () => {
  it('decodes and normalizes text documents', async () => {
    expect(await normalizeText(bytes('Shop\r\nTotal   $5\r\n'), 'text')).toBe('Shop\nTotal $5');
  });

  it('strips HTML documents', async () => {
    expect(await normalizeText(bytes('<body><p>A</p><p>B</p></body>'), 'html')).toBe('A\nB');
  });

  it('returns null for images and unsupported types', async () => {
    expect(await normalizeText(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), 'png')).toBeNull();
    expect(await normalizeText(new Uint8Array([0xff, 0xd8, 0xff]), 'jpeg')).toBeNull();
    expect(await normalizeText(new Uint8Array([0]), 'unsupported_type')).toBeNull();
  });

  it('extracts the text layer of a PDF, one line per baseline, deterministically', async () => {
    const pdf = buildPdf(['Hello Store', 'Total $5.00']);
    const first = await normalizeText(pdf, 'pdf');
    expect(first).toBe('Hello Store\nTotal $5.00');
    expect(await normalizeText(pdf, 'pdf')).toBe(first);
  });

  it('returns null for a PDF with no text layer or corrupt content', async () => {
    expect(await normalizeText(buildPdf([]), 'pdf')).toBeNull();
    expect(await normalizeText(bytes('%PDF-1.4 garbage'), 'pdf')).toBeNull();
  });
});
