export function registerCollector(manifest, framework, { unix, linux = unix, macos = unix, windows }) {
  for (const [platform, path] of Object.entries({ linux, macos, windows })) {
    const index = manifest.installers.findIndex(item => item?.variant === 'standard' && item.platform === platform &&
      Array.isArray(item.frameworks) && item.frameworks.length === 1 && item.frameworks[0] === framework);
    if (!path) {
      if (index >= 0) manifest.installers.splice(index, 1);
      continue;
    }
    const entry = { variant: 'standard', platform, frameworks: [framework], path };
    if (index < 0) manifest.installers.push(entry);
    else manifest.installers[index] = entry;
  }
}
