import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const REQUIRED_NODE_VERSION = 'v22.23.5';

export function isRequiredNodeVersion(version) {
  return version === REQUIRED_NODE_VERSION;
}

export function assertRequiredNodeVersion(
  version = execFileSync(process.execPath, ['--version'], { encoding: 'utf8' }).trim(),
) {
  if (!isRequiredNodeVersion(version)) {
    throw new Error(
      `Required node --version is ${REQUIRED_NODE_VERSION}; detected ${JSON.stringify(version)}. ` +
        'Install or activate Node v22.23.5 before continuing.',
    );
  }
}

const invokedScript = process.argv[1] ? pathToFileURL(process.argv[1]).href : null;
if (invokedScript === import.meta.url) {
  try {
    assertRequiredNodeVersion();
  } catch (error) {
    console.error(`[node-version] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
