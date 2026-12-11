import { createMocks } from 'node-mocks-http';

import { BundlePatchHelper } from '../apiUtils/helpers/BundlePatchHelper';
import { UpdateHelper } from '../apiUtils/helpers/UpdateHelper';
import { ZipHelper } from '../apiUtils/helpers/ZipHelper';
import assetsEndpoint from '../pages/api/assets';

jest.mock('../apiUtils/helpers/BundlePatchHelper');

const BASE_ID = '01234567-0123-0123-0123-0123456789ab';
const TARGET_ID = '89abcdef-0123-0123-0123-0123456789ab';
const PATCH_HEADERS = {
  'a-im': 'bsdiff',
  'expo-current-update-id': BASE_ID.toUpperCase(),
  'expo-requested-update-id': TARGET_ID.toUpperCase(),
};

describe('Assets API bundle patches', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    jest
      .spyOn(UpdateHelper, 'getLatestUpdateBundlePathForRuntimeVersionAsync')
      .mockResolvedValue('latest');
    jest.spyOn(UpdateHelper, 'getMetadataAsync').mockResolvedValue({
      metadataJson: {
        fileMetadata: { ios: { bundle: 'ios.hbc', assets: [{ path: 'icon', ext: 'png' }] } },
      },
      createdAt: '',
      id: '',
    });
    jest.spyOn(ZipHelper, 'getZipFromStorage').mockResolvedValue(Buffer.from('zip'));
    jest.spyOn(ZipHelper, 'getCachedFileFromZip').mockResolvedValue(Buffer.from('full bundle'));
    (BundlePatchHelper.getPatch as jest.Mock).mockReset().mockResolvedValue(Buffer.from('patch'));
  });

  async function request(headers: Record<string, string>, query: Record<string, string> = {}) {
    const { req, res } = createMocks({
      method: 'GET',
      headers,
      query: {
        asset: 'ios.hbc',
        platform: 'ios',
        runtimeVersion: '1.0.0',
        channel: 'qa',
        ...query,
      },
    });
    await assetsEndpoint(req, res);
    return res;
  }

  it('returns 226 with the headers the app validates', async () => {
    const res = await request(PATCH_HEADERS);
    expect(res._getStatusCode()).toBe(226);
    expect(res.getHeader('im')).toBe('bsdiff');
    expect(res.getHeader('expo-base-update-id')).toBe(BASE_ID);
    expect(res.getHeader('cache-control')).toBe('private, no-store');
    expect(res._getBuffer().toString()).toBe('patch');
    expect(BundlePatchHelper.getPatch).toHaveBeenCalledWith({
      channel: 'qa',
      runtimeVersion: '1.0.0',
      platform: 'ios',
      baseUpdateId: BASE_ID,
      targetUpdateId: TARGET_ID,
    });
  });

  it('returns the full bundle when there is no patch', async () => {
    (BundlePatchHelper.getPatch as jest.Mock).mockResolvedValue(null);
    const res = await request(PATCH_HEADERS);
    expect(res._getStatusCode()).toBe(200);
    expect(res.getHeader('im')).toBeUndefined();
    expect(res._getBuffer().toString()).toBe('full bundle');
  });

  it.each([
    ['a retry without A-IM', { 'expo-current-update-id': BASE_ID }, {}],
    ['an unknown current update', { 'a-im': 'bsdiff' }, {}],
    ['an unknown requested update', { 'a-im': 'bsdiff', 'expo-current-update-id': BASE_ID }, {}],
    ['an image', PATCH_HEADERS, { asset: 'icon' }],
  ])('never patches %s', async (_name, headers, query) => {
    const res = await request(headers as Record<string, string>, query as Record<string, string>);
    expect(res._getStatusCode()).toBe(200);
    expect(BundlePatchHelper.getPatch).not.toHaveBeenCalled();
  });
});
