const versionPattern =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-([0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*))?$/;

export function releaseVersionError(version) {
  const match =
    typeof version === 'string' &&
    version.trim() === version &&
    versionPattern.exec(version);
  if (!match)
    return 'VERSION must be a release version such as 0.1.0 or 0.1.0-rc.1.';
  if (match[1]?.split('.').some((part) => /^0\d+$/.test(part)))
    return 'Numeric prerelease identifiers must not have leading zeroes.';
  return null;
}
