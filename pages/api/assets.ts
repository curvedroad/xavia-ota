import mime from 'mime';
import { NextApiRequest, NextApiResponse } from 'next';
import nullthrows from 'nullthrows';

import { BundlePatchHelper } from '../../apiUtils/helpers/BundlePatchHelper';
import { UpdateHelper } from '../../apiUtils/helpers/UpdateHelper';
import { ZipHelper } from '../../apiUtils/helpers/ZipHelper';
import { getClientUpdateChannel } from '../../apiUtils/security/channel';
import { isSafeArchivePath, isValidRuntimeVersion } from '../../apiUtils/security/input';

export default async function assetsEndpoint(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    res.status(405).json({ error: 'Expected GET.' });
    return;
  }

  const { asset: assetPath, runtimeVersion, platform } = req.query;
  const channel = getClientUpdateChannel(req.query.channel);

  if (!channel) {
    res.status(400).json({ error: 'Unsupported channel. Expected either production or qa.' });
    return;
  }

  if (!isSafeArchivePath(assetPath)) {
    res.statusCode = 400;
    res.json({ error: 'Invalid asset path.' });
    return;
  }

  if (platform !== 'ios' && platform !== 'android') {
    res.statusCode = 400;
    res.json({ error: 'No platform provided. Expected "ios" or "android".' });
    return;
  }

  if (!isValidRuntimeVersion(runtimeVersion)) {
    res.statusCode = 400;
    res.json({ error: 'Invalid runtimeVersion.' });
    return;
  }

  try {
    const updateBundlePath = await UpdateHelper.getLatestUpdateBundlePathForRuntimeVersionAsync(
      runtimeVersion,
      channel
    );
    const zip = await ZipHelper.getZipFromStorage(updateBundlePath);

    const { metadataJson } = await UpdateHelper.getMetadataAsync({
      updateBundlePath,
      runtimeVersion,
    });

    const platformMetadata = metadataJson?.fileMetadata?.[platform];
    if (!platformMetadata || !Array.isArray(platformMetadata.assets)) {
      throw new Error('Release metadata is invalid');
    }
    const assetMetadata = platformMetadata.assets.find((asset: any) => asset.path === assetPath);
    const isLaunchAsset = platformMetadata.bundle === assetPath;
    if (!assetMetadata && !isLaunchAsset) {
      res.status(404).json({ error: 'Asset not found.' });
      return;
    }

    if (isLaunchAsset) {
      res.setHeader('vary', 'A-IM, Expo-Current-Update-ID, Expo-Requested-Update-ID');
      const baseUpdateId = getHeader(req, 'expo-current-update-id');
      const targetUpdateId = getHeader(req, 'expo-requested-update-id');
      if (getHeader(req, 'a-im') === 'bsdiff' && baseUpdateId && targetUpdateId) {
        const patch = await BundlePatchHelper.getPatch({
          channel,
          runtimeVersion,
          platform,
          baseUpdateId,
          targetUpdateId,
        });
        if (patch) {
          res.statusCode = 226;
          res.setHeader('im', 'bsdiff');
          res.setHeader('expo-base-update-id', baseUpdateId);
          res.setHeader('cache-control', 'private, no-store');
          res.setHeader('content-type', 'application/octet-stream');
          res.end(patch);
          return;
        }
      }
    }

    const asset = await ZipHelper.getCachedFileFromZip(updateBundlePath, zip, assetPath);

    res.statusCode = 200;
    res.setHeader('cache-control', 'private, max-age=0');
    res.setHeader(
      'content-type',
      isLaunchAsset ? 'application/javascript' : nullthrows(mime.getType(assetMetadata.ext))
    );
    res.end(asset);
  } catch (error) {
    console.error(error);
    res.statusCode = 500;
    res.json({ error: 'Failed to load asset.' });
  }
}

function getHeader(req: NextApiRequest, name: string): string | undefined {
  const value = req.headers[name];
  return (Array.isArray(value) ? value[0] : value)?.toLowerCase();
}
