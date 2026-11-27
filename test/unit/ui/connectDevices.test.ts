import { existsSync } from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import manifest from '@/app/manifest';
import { ConnectDevicesPanel, DEVICE_GUIDES } from '@/components/DrawerPanel';

describe('Web App Manifest', () => {
  const m = manifest();

  it('registers a multipart POST share target for files and text', () => {
    expect(m.share_target).toEqual({
      action: '/api/ingest/share-target',
      method: 'POST',
      enctype: 'multipart/form-data',
      params: {
        title: 'title',
        text: 'text',
        url: 'url',
        files: [{ name: 'files', accept: ['application/pdf', 'image/png', 'image/jpeg', '.pdf', '.png', '.jpg', '.jpeg'] }],
      },
    });
    expect(m.display).toBe('standalone');
    expect(m.start_url).toBe('/');
    expect(m.name).toBe('KeepSafe Vault');
    expect(m.short_name).toBe('KeepSafe');
  });

  it('lists the 192px and 512px icons Chromium needs to install, and every icon file exists', () => {
    const sizes = (m.icons ?? []).map((i) => i.sizes);
    expect(sizes).toContain('192x192');
    expect(sizes).toContain('512x512');
    expect((m.icons ?? []).some((i) => i.purpose === 'maskable')).toBe(true);
    for (const icon of m.icons ?? []) expect(existsSync(path.join('public', icon.src)), icon.src).toBe(true);
  });
});

describe('ConnectDevicesPanel', () => {
  it('has a guide for each platform with a copyable command', () => {
    expect(DEVICE_GUIDES.map((g) => g.id)).toEqual(['ios', 'android', 'macos', 'linux', 'windows']);
    const byId = Object.fromEntries(DEVICE_GUIDES.map((g) => [g.id, g.command]));
    expect(byId.ios).toContain('/api/ingest/share-target');
    expect(byId.ios).toContain('-F response=json');
    expect(byId.ios).toContain('X-PaperTrail-Token');
    expect(DEVICE_GUIDES.find((guide) => guide.id === 'android')?.detail).toContain('/?token=');
    expect(byId.macos).toContain('scripts/desktop/install-macos.sh');
    expect(byId.linux).toContain('scripts/desktop/install-linux.sh');
    expect(byId.windows).toContain('scripts\\desktop\\install-windows.ps1');
    // Every script a guide names exists.
    for (const script of ['install-macos.sh', 'install-linux.sh', 'install-windows.ps1']) {
      expect(existsSync(path.join('scripts/desktop', script)), script).toBe(true);
    }
  });

  it('renders each guide as a glass card with its command and a copy button', () => {
    const html = renderToString(createElement(ConnectDevicesPanel));
    expect(html.match(/ogui-glass/g)?.length).toBe(DEVICE_GUIDES.length);
    expect(html.match(/>Copy</g)?.length).toBe(DEVICE_GUIDES.length);
    expect(html).toContain('Connect devices &amp; OS');
    expect(html).toContain('chrome://flags/#unsafely-treat-insecure-origin-as-secure');
  });
});
