export function s3Configuration(env: NodeJS.ProcessEnv) {
  function required(name: string) {
    const value = env[name]?.trim();
    if (!value) throw new Error(`${name} is required`);
    return value;
  }

  const endpoint = required('OBS_URL');
  const bucket = required('OBS_BUCKET');
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket) || bucket.includes('..') ||
      /\d+\.\d+\.\d+\.\d+/.test(bucket)) throw new Error('Invalid OBS_BUCKET');
  const scheme = ['true', '1', 'yes'].includes(env.OBS_SECURE?.trim().toLowerCase() ?? '') ? 'https' : 'http';
  const origin = endpoint.includes('://') ? endpoint : `${scheme}://${endpoint}`;
  const url = URL.canParse(origin) ? new URL(origin) : undefined;
  if (!url || !/^https?:\/\/[^/?#@\\\s]+\/?$/i.test(origin) || url.port === '0') {
    throw new Error('Invalid OBS_URL');
  }
  const region = env.OBS_REGION?.trim() || 'default';
  if (!/^[a-zA-Z0-9._-]+$/.test(region)) throw new Error('Invalid OBS_REGION');

  // Sign with the regional host so a bucket-qualified OBS address adds the bucket exactly once.
  const host = url.hostname.replace(/\.$/, '');
  if (!/^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/.test(host) || host.includes('..')) throw new Error('Invalid OBS_URL');
  const obs = /^(?:(.+)\.)?(obs\..+\.myhuaweicloud\..+)$/.exec(host);
  if (obs?.[1] && obs[1] !== bucket) throw new Error('OBS_URL bucket must match OBS_BUCKET');
  return {
    bucket, region, endPoint: obs?.[2] ?? host, pathStyle: !obs,
    port: url.port ? Number(url.port) : undefined, useSSL: url.protocol === 'https:',
    verify: !['false', '0', 'no', 'off'].includes(env.OBS_TLS_VERIFY?.trim().toLowerCase() ?? ''),
    accessKey: required('OBS_ACCESS_KEY'), secretKey: required('OBS_SECRET_KEY'),
  };
}

export type S3Configuration = ReturnType<typeof s3Configuration>;
