import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  assertRequiredNodeVersion,
  isRequiredNodeVersion,
  REQUIRED_NODE_VERSION,
} from '@/scripts/verify-node-version.mjs';

describe('Node.js runtime contract', () => {
  it('accepts only the exact required version', () => {
    expect(isRequiredNodeVersion(REQUIRED_NODE_VERSION)).toBe(true);
    expect(isRequiredNodeVersion('v22.23.4')).toBe(false);
    expect(isRequiredNodeVersion('22.23.5')).toBe(false);
    expect(isRequiredNodeVersion('v20.20.2')).toBe(false);
  });

  it('throws a clear error for a different version', () => {
    expect(() => assertRequiredNodeVersion('v20.20.2')).toThrow(
      'Required node --version is v22.23.5; detected "v20.20.2"',
    );
  });

  it('command exits successfully only when node --version is exact', () => {
    const script = path.resolve('scripts/verify-node-version.mjs');
    const actualVersion = execFileSync(process.execPath, ['--version'], { encoding: 'utf8' }).trim();
    const result = spawnSync(process.execPath, [script], { encoding: 'utf8' });

    expect(result.status).toBe(isRequiredNodeVersion(actualVersion) ? 0 : 1);
    if (!isRequiredNodeVersion(actualVersion)) {
      expect(result.stderr).toContain('Required node --version is v22.23.5');
      expect(result.stderr).toContain(actualVersion);
    }
  });
});
