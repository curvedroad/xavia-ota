import { execFileSync } from 'child_process';
import { randomBytes } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import yazl from 'yazl';

import { DatabaseFactory } from '../apiUtils/database/DatabaseFactory';
import { BundlePatch } from '../apiUtils/database/DatabaseInterface';
import { BundlePatchHelper } from '../apiUtils/helpers/BundlePatchHelper';
import { StorageFactory } from '../apiUtils/storage/StorageFactory';

jest.mock('../apiUtils/database/DatabaseFactory');
jest.mock('../apiUtils/storage/StorageFactory');

const BASE_ID = '01234567-0123-0123-0123-0123456789ab';
const TARGET_ID = '89abcdef-0123-0123-0123-0123456789ab';

function createZip(bundles: Record<string, Buffer>): Promise<Buffer> {
  const zip = new yazl.ZipFile();
  const fileMetadata = Object.fromEntries(
    Object.keys(bundles).map((platform) => [platform, { bundle: `${platform}.hbc`, assets: [] }])
  );
  zip.addBuffer(Buffer.from(JSON.stringify({ fileMetadata })), 'metadata.json');
  for (const [platform, bundle] of Object.entries(bundles)) {
    zip.addBuffer(bundle, `${platform}.hbc`);
  }
  zip.end();
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    zip.outputStream.on('data', (chunk: Buffer) => chunks.push(chunk));
    zip.outputStream.on('end', () => resolve(Buffer.concat(chunks)));
    zip.outputStream.on('error', reject);
  });
}

describe('bundle patches', () => {
  const oldBundle = randomBytes(128 * 1024);
  const newBundle = Buffer.concat([
    oldBundle.subarray(0, 60000),
    Buffer.from('inserted code'),
    oldBundle.subarray(60000),
  ]);
  let tools: string;
  let stored: Map<string, Buffer>;
  let records: BundlePatch[];
  let getRecentPatchBases: jest.Mock;

  const key = (platform: 'ios' | 'android') => ({
    channel: 'qa' as const,
    runtimeVersion: '1.0.0',
    platform,
    baseUpdateId: BASE_ID,
    targetUpdateId: TARGET_ID,
  });
  const enqueue = (zip: Buffer) =>
    BundlePatchHelper.enqueue({
      channel: 'qa',
      runtimeVersion: '1.0.0',
      updateId: TARGET_ID,
      zip,
    });

  beforeAll(() => {
    tools = fs.mkdtempSync(path.join(os.tmpdir(), 'patch-tools-'));
    const compile = (name: string, flags: string[]) =>
      execFileSync('cc', [
        '-O2',
        ...flags,
        `vendor/bsdiff/${name}.c`,
        '-lbz2',
        '-o',
        path.join(tools, name),
      ]);
    compile('bsdiff', []);
    compile('bspatch', ['-Dbspatch_main=main']);
  });

  beforeEach(async () => {
    process.env.BSDIFF_BINARY = path.join(tools, 'bsdiff');
    process.env.BSPATCH_BINARY = path.join(tools, 'bspatch');
    BundlePatchHelper.clearCache();
    records = [];
    stored = new Map([['base.zip', await createZip({ ios: oldBundle, android: oldBundle })]]);
    getRecentPatchBases = jest.fn().mockResolvedValue([{ updateId: BASE_ID, path: 'base.zip' }]);
    (DatabaseFactory.getDatabase as jest.Mock).mockReturnValue({
      getRecentPatchBases,
      saveBundlePatch: jest.fn(async (patch: BundlePatch) => {
        records.push(patch);
      }),
      getBundlePatch: jest.fn(
        async (wanted: BundlePatch) =>
          records.find(
            (record) =>
              record.channel === wanted.channel &&
              record.platform === wanted.platform &&
              record.baseUpdateId === wanted.baseUpdateId &&
              record.targetUpdateId === wanted.targetUpdateId
          ) ?? null
      ),
    });
    (StorageFactory.getStorage as jest.Mock).mockReturnValue({
      uploadFile: jest.fn(async (filePath: string, content: Buffer) => {
        stored.set(filePath, content);
        return filePath;
      }),
      downloadFile: jest.fn(async (filePath: string) => {
        const content = stored.get(filePath);
        if (!content) throw new Error('missing object');
        return content;
      }),
    });
  });

  afterEach(() => {
    delete process.env.BUNDLE_DIFFING_ENABLED;
    delete process.env.BSDIFF_BINARY;
    delete process.env.BSPATCH_BINARY;
  });

  afterAll(() => fs.rmSync(tools, { recursive: true, force: true }));

  it.each(['ios', 'android'] as const)(
    'creates a %s patch that rebuilds the new bundle',
    async (platform) => {
      await enqueue(await createZip({ ios: newBundle, android: newBundle }));

      const patch = await BundlePatchHelper.getPatch(key(platform));
      expect(patch!.subarray(0, 8).toString()).toBe('BSDIFF40');
      expect(patch!.length).toBeLessThan(newBundle.length / 10);
      const record = records.find((saved) => saved.platform === platform)!;
      expect(record.size).toBe(patch!.length);
      expect(record.fullSize).toBeGreaterThan(record.size);

      const file = (name: string) => path.join(tools, name);
      fs.writeFileSync(file('old'), oldBundle);
      fs.writeFileSync(file('patch'), patch!);
      execFileSync(file('bspatch'), [file('old'), file('rebuilt'), file('patch')]);
      expect(fs.readFileSync(file('rebuilt')).equals(newBundle)).toBe(true);
    }
  );

  it('looks for bases only in the uploaded channel and runtime', async () => {
    await enqueue(await createZip({ ios: newBundle }));
    expect(getRecentPatchBases).toHaveBeenCalledWith('1.0.0', 'qa', TARGET_ID, -1);
    expect(records.map((record) => record.platform)).toEqual(['ios']);
    expect(await BundlePatchHelper.getPatch({ ...key('ios'), channel: 'production' })).toBeNull();
  });

  it('skips bundles that did not change', async () => {
    await enqueue(await createZip({ ios: oldBundle, android: newBundle }));
    expect(records.map((record) => record.platform)).toEqual(['android']);
  });

  it('skips a patch that saves too little', async () => {
    await enqueue(await createZip({ ios: randomBytes(64 * 1024) }));
    expect(records).toEqual([]);
  });

  it('does not save anything when a tool is missing, and recovers on the next upload', async () => {
    const zip = await createZip({ ios: newBundle });
    process.env.BSPATCH_BINARY = '/missing/bspatch';
    await enqueue(zip);
    expect(records).toEqual([]);

    process.env.BSPATCH_BINARY = path.join(tools, 'bspatch');
    await enqueue(zip);
    expect(records).toHaveLength(1);
  });

  it('never rejects when the database is unavailable', async () => {
    getRecentPatchBases.mockRejectedValue(new Error('no table'));
    await expect(enqueue(await createZip({ ios: newBundle }))).resolves.toBeUndefined();
  });

  it('returns no patch for corrupted or missing files', async () => {
    await enqueue(await createZip({ ios: newBundle }));
    stored.set(records[0].storagePath, Buffer.from('broken'));
    expect(await BundlePatchHelper.getPatch(key('ios'))).toBeNull();
    stored.delete(records[0].storagePath);
    expect(await BundlePatchHelper.getPatch(key('ios'))).toBeNull();
  });

  it('can be turned off', async () => {
    const zip = await createZip({ ios: newBundle });
    await enqueue(zip);
    process.env.BUNDLE_DIFFING_ENABLED = '0';
    expect(await BundlePatchHelper.getPatch(key('ios'))).toBeNull();
    getRecentPatchBases.mockClear();
    await enqueue(zip);
    expect(getRecentPatchBases).not.toHaveBeenCalled();
  });
});
