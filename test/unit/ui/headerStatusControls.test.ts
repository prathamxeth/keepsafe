import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

import { HeaderStatusControls } from '@/components/HeaderStatusControls';

describe('HeaderStatusControls', () => {
  it('places a compact Devices disclosure beside the Live status badge', () => {
    const html = renderToString(createElement(HeaderStatusControls, { initialVersion: 'version-1', shareTokenStatus: 'enabled' }));
    expect(html).toContain('Live');
    expect(html).toContain('Devices');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-controls="devices-panel"');
    // The pairing instructions are mounted only after the disclosure is opened in the browser.
    expect(html).not.toContain('Connect devices &amp; OS');
  });
});
