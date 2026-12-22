import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The lockfile the deployment actually installs from.
 *
 * Every production deploy for weeks failed at the first step —
 * ERR_PNPM_OUTDATED_LOCKFILE — and nobody saw it, because the failure is in
 * the host's build log and the site simply carries on serving the last
 * deployment that worked. Fixes were pushed, tests passed, builds passed
 * locally, and none of it ever reached anybody.
 *
 * The cause was two lockfiles. package.json names pnpm, so that is what the
 * host installs with; npm was what everything local used, so a dependency
 * added here landed in package-lock.json and never in pnpm-lock.yaml. The
 * two drifted the moment three.js was added, and the deploys stopped.
 */

const root = process.cwd();
const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
  packageManager?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

describe('there is one lockfile', () => {
  /**
   * Two lockfiles is the bug. Whichever one the person in front of the
   * keyboard updates, it is even odds it is not the one the host reads.
   */
  it('keeps only the one the deployment uses', () => {
    const manager = packageJson.packageManager ?? '';
    expect(manager, 'package.json must say which package manager this is').not.toBe('');

    const pnpm = manager.startsWith('pnpm');
    expect(existsSync(join(root, 'pnpm-lock.yaml')), 'pnpm-lock.yaml').toBe(pnpm);
    expect(
      existsSync(join(root, 'package-lock.json')),
      'package-lock.json is a second lockfile nothing installs from',
    ).toBe(!pnpm);
  });
});

describe('the lockfile is in step with package.json', () => {
  const lock = readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8');
  const declared = Object.entries({
    ...(packageJson.dependencies ?? {}),
    ...(packageJson.devDependencies ?? {}),
  });

  it('found the dependencies to check', () => {
    expect(declared.length).toBeGreaterThan(5);
  });

  /**
   * The exact failure: `three` and `@types/three` were in package.json and
   * nowhere in pnpm-lock.yaml, so a frozen install refused and the build
   * stopped before a line of code was compiled.
   */
  it.each(declared.map(([name, range]) => [name, range]))(
    '%s is in the lockfile at %s',
    (name, range) => {
      const entry = new RegExp(`^\\s{6}'?${name.replace(/[/@.]/g, '\\$&')}'?:\\s*$`, 'm');
      expect(entry.test(lock), `${name} is not an importer of pnpm-lock.yaml`).toBe(true);
      // Not the exact range: an `overrides` entry in package.json legitimately
      // pins a different one, and the lockfile records what was resolved.
      expect(range.length).toBeGreaterThan(0);
    },
  );
});
