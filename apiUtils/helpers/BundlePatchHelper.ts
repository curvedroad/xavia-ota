import { execFile } from 'child_process';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import zlib from 'zlib';

import { HashHelper } from './HashHelper';
import { LruByteCache, ZipArchive, ZipHelper } from './ZipHelper';
import { DatabaseFactory } from '../database/DatabaseFactory';
import { BundlePatchKey } from '../database/DatabaseInterface';
import { getLogger } from '../logger';
import { UpdateChannel } from '../security/channel';
import { StorageFactory } from '../storage/StorageFactory';

const run = promisify(execFile);
const gzip = promisify(zlib.gzip);
const logger = getLogger('BundlePatchHelper');

const PLATFORMS = ['ios', 'android'] as const;
const UPDATE_ID_PATTERN = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
// -1은 같은 런타임·채널의 모든 이전 릴리스를 대상으로 한다.
const MAX_BASES = -1;
// bsdiff는 번들 크기의 약 18배 메모리를 쓴다.
const MAX_BUNDLE_BYTES = 32 * 1024 * 1024;
const TOOL_TIMEOUT_MS = 3 * 60 * 1000;
// gzip 전체 번들보다 10% 이상 작을 때만 쓴다.
const MAX_SIZE_RATIO = 0.9;
const PATCH_CACHE_MAX_BYTES = 32 * 1024 * 1024;

export interface PatchTarget {
  channel: UpdateChannel;
  runtimeVersion: string;
  updateId: string;
  zip: ZipArchive;
}

/**
 * 업로드 뒤에 patch를 미리 만들어 두고, 앱이 요청하면 저장된 것만 내려준다.
 * 실패 시 patch가 없는 것으로 처리하며, 그때 앱은 전체 번들을 받는다.
 */
export class BundlePatchHelper {
  private static queue: Promise<void> = Promise.resolve();
  private static patchCache = new LruByteCache();

  static isEnabled(): boolean {
    return process.env.BUNDLE_DIFFING_ENABLED !== '0';
  }

  static enqueue(target: PatchTarget): Promise<void> {
    if (!this.isEnabled()) return Promise.resolve();
    this.queue = this.queue
      .then(() => this.createPatches(target))
      .catch((error) => {
        logger.warn('Bundle patches skipped', { updateId: target.updateId, error: String(error) });
      });
    return this.queue;
  }

  static async getPatch(key: BundlePatchKey): Promise<Buffer | null> {
    if (!this.isEnabled() || !UPDATE_ID_PATTERN.test(key.baseUpdateId)) return null;

    try {
      const record = await DatabaseFactory.getDatabase().getBundlePatch(key);
      if (!record) return null;

      const cached = this.patchCache.get(record.patchHash);
      if (cached) return cached;

      const patch = await StorageFactory.getStorage().downloadFile(record.storagePath);
      if (HashHelper.createHash(patch, 'sha256', 'hex') !== record.patchHash) {
        throw new Error('Stored patch hash mismatch');
      }
      this.patchCache.set(record.patchHash, patch, PATCH_CACHE_MAX_BYTES);
      return patch;
    } catch (error) {
      logger.warn('Bundle patch unavailable; serving full bundle', { error: String(error) });
      return null;
    }
  }

  static clearCache(): void {
    this.patchCache.clear();
  }

  private static async createPatches(target: PatchTarget): Promise<void> {
    const { channel, runtimeVersion, updateId } = target;
    const bases = await DatabaseFactory.getDatabase().getRecentPatchBases(
      runtimeVersion,
      channel,
      updateId,
      MAX_BASES
    );

    for (const base of bases) {
      try {
        const baseZip = await StorageFactory.getStorage().downloadFile(base.path);
        await ZipHelper.validate(baseZip);
        for (const platform of PLATFORMS) {
          await this.createPatch(baseZip, target.zip, {
            channel,
            runtimeVersion,
            platform,
            baseUpdateId: base.updateId,
            targetUpdateId: updateId,
          }).catch((error) => {
            logger.warn('Bundle patch failed', {
              platform,
              baseUpdateId: base.updateId,
              targetUpdateId: updateId,
              error: String(error),
            });
          });
        }
      } catch (error) {
        logger.warn('Patch base unavailable', {
          baseUpdateId: base.updateId,
          error: String(error),
        });
      }
    }
  }

  private static async createPatch(
    baseZip: ZipArchive,
    targetZip: ZipArchive,
    key: BundlePatchKey
  ): Promise<void> {
    const startedAt = Date.now();
    const [base, target] = await Promise.all([
      readLaunchBundle(baseZip, key.platform),
      readLaunchBundle(targetZip, key.platform),
    ]);
    if (!base || !target || base.equals(target)) return;

    const patch = await diffAndVerify(base, target);
    const fullBytes = (await gzip(target)).length;
    const details = {
      ...key,
      patchBytes: patch.length,
      fullBytes,
      durationMs: Date.now() - startedAt,
    };
    if (patch.length > fullBytes * MAX_SIZE_RATIO) {
      logger.info('Bundle patch is not smaller enough; skipped', details);
      return;
    }

    const patchHash = HashHelper.createHash(patch, 'sha256', 'hex');
    const storagePath = await StorageFactory.getStorage().uploadFile(
      `bundle-patches/${patchHash}.patch`,
      patch
    );
    await DatabaseFactory.getDatabase().saveBundlePatch({
      ...key,
      patchHash,
      storagePath,
      size: patch.length,
      fullSize: fullBytes,
    });
    logger.info('Bundle patch ready', details);
  }
}

async function readLaunchBundle(zip: ZipArchive, platform: string): Promise<Buffer | null> {
  const metadata = JSON.parse((await ZipHelper.getFileFromZip(zip, 'metadata.json')).toString());
  const bundlePath = metadata?.fileMetadata?.[platform]?.bundle;
  return bundlePath ? ZipHelper.getFileFromZip(zip, bundlePath, MAX_BUNDLE_BYTES) : null;
}

async function diffAndVerify(base: Buffer, target: Buffer): Promise<Buffer> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bundle-patch-'));
  const file = (name: string) => path.join(dir, name);
  try {
    await fs.writeFile(file('base'), base);
    await fs.writeFile(file('target'), target);
    await run(
      process.env.BSDIFF_BINARY || 'bsdiff',
      [file('base'), file('target'), file('patch')],
      { timeout: TOOL_TIMEOUT_MS }
    );
    await run(
      process.env.BSPATCH_BINARY || 'bspatch',
      [file('base'), file('rebuilt'), file('patch')],
      { timeout: TOOL_TIMEOUT_MS }
    );
    if (!(await fs.readFile(file('rebuilt'))).equals(target)) {
      throw new Error('Rebuilt bundle does not match the target');
    }
    return await fs.readFile(file('patch'));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
