import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

// Mock fetch and window before importing apiFetch
const mockFetch = vi.fn();
const mockDispatchEvent = vi.fn();

beforeEach(() => {
  vi.stubGlobal('fetch', mockFetch);
  vi.stubGlobal('dispatchEvent', mockDispatchEvent);
  // Mock window.location.origin for isApiRequest
  vi.stubGlobal('window', {
    location: { origin: 'http://localhost:3000' },
    dispatchEvent: mockDispatchEvent,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  mockFetch.mockReset();
  mockDispatchEvent.mockClear();
});

describe('apiFetch error handling', () => {
  it('dispatches session-expired event on 401 for API requests', async () => {
    const { apiFetch, SESSION_EXPIRED_EVENT } = await import('@/lib/client/apiFetch');
    mockFetch.mockResolvedValue(new Response(null, { status: 401 }));
    
    await apiFetch('/api/chat', { method: 'POST' });
    
    expect(mockDispatchEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: SESSION_EXPIRED_EVENT,
      })
    );
  });

  it('does not dispatch event for non-API 401 responses', async () => {
    const { apiFetch, SESSION_EXPIRED_EVENT } = await import('@/lib/client/apiFetch');
    mockFetch.mockResolvedValue(new Response(null, { status: 401 }));
    
    await apiFetch('https://external.example.com/api');
    
    expect(mockDispatchEvent).not.toHaveBeenCalled();
  });

  it('throws structured error with user-friendly message for 413', async () => {
    const { apiFetch } = await import('@/lib/client/apiFetch');
    mockFetch.mockResolvedValue(new Response(null, { status: 413 }));
    
    await expect(apiFetch('/api/ingest/upload', { method: 'POST' })).rejects.toThrow('The file is too large');
  });

  it('throws structured error with user-friendly message for 429', async () => {
    const { apiFetch } = await import('@/lib/client/apiFetch');
    mockFetch.mockResolvedValue(new Response(null, { status: 429 }));
    
    const error = await apiFetch('/api/chat', { method: 'POST' }).catch(e => e);
    expect(error.retryable).toBe(true);
    expect(error.message).toContain('Too many requests');
  });

  it('throws structured error with user-friendly message for network failures', async () => {
    const { apiFetch } = await import('@/lib/client/apiFetch');
    mockFetch.mockRejectedValue(new TypeError('Failed to fetch'));
    
    await expect(apiFetch('/api/chat', { method: 'POST' })).rejects.toThrow('Could not reach the server');
  });

  it('throws retryable error for 500/502/503', async () => {
    const { apiFetch } = await import('@/lib/client/apiFetch');
    
    for (const status of [500, 502, 503]) {
      mockFetch.mockResolvedValue(new Response(null, { status }));
      
      const error = await apiFetch('/api/chat', { method: 'POST' }).catch(e => e);
      expect(error.retryable).toBe(true);
      expect(error.message).toContain('temporarily unavailable');
    }
  });
});