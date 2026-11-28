import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

import { HeaderStatusControls } from '@/components/HeaderStatusControls';
import { SiteHeader } from '@/components/SiteHeader';

describe('HeaderStatusControls', () => {
  it('places a compact Devices & sync disclosure beside the Live status badge', () => {
    const html = renderToString(createElement(HeaderStatusControls, { initialVersion: 'version-1', shareTokenStatus: 'enabled' }));
    expect(html).toContain('Live');
    expect(html).toContain('aria-label="Devices &amp; sync"');
    expect(html).toContain('title="Devices &amp; sync"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-controls="devices-panel"');
    // The pairing instructions are mounted only after the disclosure is opened in the browser.
    expect(html).not.toContain('Connect devices &amp; OS');
  });

  it('uses the KeepSafe product name in the main header', () => {
    const html = renderToString(createElement(SiteHeader, { brandHeading: true }));
    expect(html).toContain('KeepSafe');
    expect(html).not.toContain('PaperTrail');
  });

  it('opens the pairing instructions as a foreground pane modal with backdrop and Escape cleanup', () => {
    const source = fs.readFileSync(path.join(process.cwd(), 'components', 'HeaderStatusControls.tsx'), 'utf8');
    expect(source).toContain('fixed inset-0 z-50');
    expect(source).toContain('bg-[#0F1E33]/45 backdrop-blur-sm');
    expect(source).toContain('aria-modal="true"');
    expect(source).toContain("event.key === 'Escape'");
    expect(source).toContain('Close devices overlay');
  });
});
