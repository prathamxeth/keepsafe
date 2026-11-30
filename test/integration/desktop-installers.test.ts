// The macOS and Linux installers, run for real against a temporary HOME with PAPERTRAIL_NO_LOAD=1,
// which writes every file but starts nothing (no launchctl, no systemctl). The Windows installer
// needs PowerShell and Windows, so it is not run here.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const ROOT = path.resolve('.');
let home: string;

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), 'pt-install-'));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

function install(script: string, env: Record<string, string> = {}) {
  return spawnSync('sh', [path.join(ROOT, 'scripts/desktop', script)], {
    encoding: 'utf8',
    env: { ...process.env, HOME: home, PAPERTRAIL_NO_LOAD: '1', XDG_CONFIG_HOME: '', XDG_DATA_HOME: '', ...env },
  });
}

const isMac = process.platform === 'darwin';

describe('install-macos.sh', () => {
  const agent = () => path.join(home, 'Library/LaunchAgents/com.papertrail.agent.plist');
  const workflow = () => path.join(home, 'Library/Services/Send to PaperTrail.workflow/Contents');

  it('links the Desktop inbox to inbox-drop and writes the LaunchAgent and Quick Action', () => {
    const r = install('install-macos.sh');
    expect(r.status, r.stderr).toBe(0);
    expect(readlinkSync(path.join(home, 'Desktop/PaperTrail Inbox'))).toBe(path.join(ROOT, 'inbox-drop'));
    for (const f of [agent(), path.join(workflow(), 'Info.plist'), path.join(workflow(), 'document.wflow')]) {
      expect(existsSync(f), f).toBe(true);
    }
    const plist = readFileSync(agent(), 'utf8');
    expect(plist).toContain('<string>com.papertrail.agent</string>');
    expect(plist).toContain(`<string>${ROOT}</string>`);
    // launchd has a minimal PATH, so npm is absolute and node's folder is on the agent's PATH.
    expect(plist).toMatch(/<string>\/[^<]*npm<\/string>\s*<string>run<\/string>\s*<string>start<\/string>/);
    expect(plist).toMatch(/<key>PATH<\/key><string>\/[^<]+:\/usr\/bin:/);
    const wflow = readFileSync(path.join(workflow(), 'document.wflow'), 'utf8');
    expect(wflow).toContain('com.apple.Automator.servicesMenu');
    expect(wflow).toContain('com.apple.RunShellScript');
    expect(wflow).toContain(`${ROOT}/bin/papertrail-cli.mjs`);
    const info = readFileSync(path.join(workflow(), 'Info.plist'), 'utf8');
    expect(info).toContain('<string>Send to PaperTrail</string>');
    expect(info).toContain('<string>com.adobe.pdf</string>');
  });

  it.skipIf(!isMac)('writes property lists that plutil accepts', () => {
    expect(install('install-macos.sh').status).toBe(0);
    for (const f of [agent(), path.join(workflow(), 'Info.plist'), path.join(workflow(), 'document.wflow')]) {
      expect(() => execFileSync('plutil', ['-lint', f], { encoding: 'utf8' }), f).not.toThrow();
    }
  });

  it('is safe to run again, and never replaces a real Desktop folder', () => {
    expect(install('install-macos.sh').status).toBe(0);
    expect(install('install-macos.sh').status).toBe(0);
    rmSync(path.join(home, 'Desktop/PaperTrail Inbox'));
    mkdirSync(path.join(home, 'Desktop/PaperTrail Inbox'));
    writeFileSync(path.join(home, 'Desktop/PaperTrail Inbox/keep.txt'), 'mine');
    const r = install('install-macos.sh');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('is not a symlink');
    expect(readFileSync(path.join(home, 'Desktop/PaperTrail Inbox/keep.txt'), 'utf8')).toBe('mine');
  });

  it('refuses to start the agent without a production build', () => {
    if (existsSync(path.join(ROOT, '.next/BUILD_ID'))) return; // a build is present in this checkout
    const r = install('install-macos.sh', { PAPERTRAIL_NO_LOAD: '0' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("Run 'npm run build'");
  });

  // The installer reads <root>/.env.local, so these run a copy of it in a temporary root. That keeps
  // them independent of whatever token the developer has in the real checkout's .env.local.
  describe('loopback bind and access-token handling', () => {
    let fakeRoot: string;
    const installIn = (envFile: string | null) => {
      mkdirSync(path.join(fakeRoot, 'scripts/desktop'), { recursive: true });
      writeFileSync(path.join(fakeRoot, 'scripts/desktop/install-macos.sh'), readFileSync(path.join(ROOT, 'scripts/desktop/install-macos.sh')));
      if (envFile !== null) writeFileSync(path.join(fakeRoot, '.env.local'), envFile);
      return spawnSync('sh', [path.join(fakeRoot, 'scripts/desktop/install-macos.sh')], {
        encoding: 'utf8',
        env: { ...process.env, HOME: home, PAPERTRAIL_NO_LOAD: '1' },
      });
    };
    const plistText = () => readFileSync(agent(), 'utf8');

    beforeEach(() => {
      fakeRoot = mkdtempSync(path.join(tmpdir(), 'pt-root-'));
    });
    afterEach(() => {
      rmSync(fakeRoot, { recursive: true, force: true });
    });

    it('starts the server on 127.0.0.1:3000 only, never on every interface', () => {
      expect(installIn(null).status).toBe(0);
      const plist = plistText();
      expect(plist).toMatch(
        /<string>\/[^<]*npm<\/string>\s*<string>run<\/string>\s*<string>start<\/string>\s*<string>--<\/string>\s*<string>-H<\/string>\s*<string>127\.0\.0\.1<\/string>\s*<string>-p<\/string>\s*<string>3000<\/string>\s*<\/array>/,
      );
      expect(plist).not.toContain('0.0.0.0');
      // HOSTNAME=127.0.0.1 ensures Next.js binds to loopback only, not 0.0.0.0.
      expect(plist).toMatch(/<key>HOSTNAME<\/key><string>127\.0\.0\.1<\/string>/);
    });

    it('opts out of the production fail-closed rule only when no access token is configured', () => {
      expect(installIn(null).status).toBe(0);
      expect(plistText()).toContain('<key>PAPERTRAIL_ALLOW_UNAUTHENTICATED</key><string>true</string>');
      expect(plistText()).not.toContain('PAPERTRAIL_SHARE_TOKEN');
    });

    it('passes a configured access token through and does not opt out', () => {
      expect(installIn('PAPERTRAIL_SHARE_TOKEN="a-long-random-secret-1234"\n').status).toBe(0);
      const plist = plistText();
      expect(plist).toContain('<key>PAPERTRAIL_SHARE_TOKEN</key><string>a-long-random-secret-1234</string>');
      expect(plist).not.toContain('PAPERTRAIL_ALLOW_UNAUTHENTICATED');
    });
  });
});

describe('install-linux.sh', () => {
  const unit = () => path.join(home, '.config/systemd/user/papertrail.service');
  const desktop = () => path.join(home, '.local/share/applications/papertrail-ingest.desktop');

  it('writes the systemd user unit and the Open With desktop entry', () => {
    const r = install('install-linux.sh');
    expect(r.status, r.stderr).toBe(0);
    const service = readFileSync(unit(), 'utf8');
    expect(service).toContain(`WorkingDirectory=${ROOT}`);
    expect(service).toMatch(/^ExecStart="\/[^"]*npm" run start$/m);
    expect(service).toMatch(/^Environment="PATH=\/[^"]+:\/usr\/local\/bin:/m);
    expect(service).toContain('WantedBy=default.target');
    const entry = readFileSync(desktop(), 'utf8');
    expect(entry).toContain('MimeType=application/pdf;image/png;image/jpeg;');
    expect(entry).toContain('Name=PaperTrail Vault');
    expect(entry).toMatch(new RegExp(`^Exec="/[^"]*node" "${ROOT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/bin/papertrail-cli.mjs" ingest --pause-on-error %F$`, 'm'));
  });

  it('honours XDG_CONFIG_HOME and XDG_DATA_HOME', () => {
    const r = install('install-linux.sh', { XDG_CONFIG_HOME: path.join(home, 'cfg'), XDG_DATA_HOME: path.join(home, 'data') });
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(path.join(home, 'cfg/systemd/user/papertrail.service'))).toBe(true);
    expect(existsSync(path.join(home, 'data/applications/papertrail-ingest.desktop'))).toBe(true);
  });
});
