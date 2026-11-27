import { describe, expect, it } from 'vitest';
import { detectType } from '@/lib/extraction/detectType';

const bytes = (s: string) => new TextEncoder().encode(s);

describe('detectType', () => {
  it('detects PDF, PNG and JPEG by magic bytes', () => {
    expect(detectType(bytes('%PDF-1.7\n'))).toBe('pdf');
    expect(detectType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]))).toBe('png');
    expect(detectType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('jpeg');
  });

  it('classifies HTML only when <html or <body is in the first 2 KB', () => {
    expect(detectType(bytes('<HTML><p>x</p></HTML>'))).toBe('html');
    expect(detectType(bytes('<body>x</body>'))).toBe('html');
    expect(detectType(bytes('a'.repeat(2048) + '<html>'))).toBe('text');
  });

  it('classifies other valid UTF-8 without NUL as text', () => {
    expect(detectType(bytes('Café 日本 total €5,00'))).toBe('text');
  });

  it('rejects NUL bytes, invalid UTF-8 and truncated magic bytes', () => {
    expect(detectType(new Uint8Array([0x61, 0x00, 0x62]))).toBe('unsupported_type');
    expect(detectType(new Uint8Array([0xc3, 0x28]))).toBe('unsupported_type');
    expect(detectType(new Uint8Array([0xff, 0xd8]))).toBe('unsupported_type');
  });

  it('prefers magic bytes over text content', () => {
    expect(detectType(bytes('%PDF-<html>'))).toBe('pdf');
  });
});
