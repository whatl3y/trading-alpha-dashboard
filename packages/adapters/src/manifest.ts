export const sourceManifest = {
  version: 1,
  reviewedOn: '2026-12-07',
  deployments: [
    {
      id: 'hyperliquid:core',
      venue: 'hyperliquid',
      liveState: 'alchemy-registry-verified-stream-and-marks-unqualified',
      launchMetrics: ['positions', 'realized-pnl'],
    },
    {
      id: 'hyperliquid:hip3:*',
      venue: 'hyperliquid',
      discoverBy: 'perpDexs',
      liveState: 'alchemy-registry-verified-stream-and-marks-unqualified',
      launchMetrics: ['positions', 'realized-pnl'],
    },
    ...['core', 'robinhood'].map((network) => ({
      id: 'lighter:' + network,
      venue: 'lighter',
      liveState: 'unqualified',
      archive: 's3://aws-public-blockchain/v1.1/lighter/' + network + '/mainnet/',
      launchMetrics: ['positions', 'realized-pnl'],
    })),
    ...['arbitrum', 'avalanche', 'megaeth'].map((network) => ({
      id: 'gmx:v2:' + network,
      venue: 'gmx',
      liveState: 'finalized-position-reader-verified',
      launchMetrics: ['positions', 'realized-pnl'],
    })),
    { id: 'gmx:solana', venue: 'gmx', liveState: 'finalized-position-scan-verified', launchMetrics: ['positions'] },
  ],
  historicalExclusions: ['gmx:v1:arbitrum', 'gmx:v1:avalanche', 'gmx:v2:botanix'],
  sources: {
    publicArchive: {
      registry: 'https://registry.opendata.aws/aws-public-blockchain/',
      qualification: 'Anonymous object and metadata reads for internal source validation.',
      rightsForPublicDisplay: 'unconfirmed',
    },
    hyperliquid: {
      interfaceTerms: 'https://app.hyperliquid.xyz/terms',
      termsLastUpdated: '2026-06-15',
      checkedTermsAsset: 'https://app.hyperliquid.xyz/assets/TermsOfUse-pppxRNqN.js',
      termsAssetSha256: '2544486db65ec56f075c491771b708b3cd8b1fe9471c06983fd3b56aca978a13',
      summary:
        'The interface terms address unreasonable automated use in section 3.1.8. The provider and venue data rights for capture, retention, public display, and commercial use still need an owner decision.',
      liveCaptureApproval: 'pending',
    },
    lighter: { terms: 'https://lighter.xyz/terms', liveCaptureApproval: 'pending' },
    gmx: { docs: 'https://docs.gmx.io/docs/api/overview/', liveCaptureApproval: 'pending' },
  },
} as const
