// Propose newer releases for review; publication does not establish network compatibility.
import { setTimeout } from 'node:timers/promises';

const targets = [
  { repo: 'celestia-app', key: 'app' },
  { repo: 'celestia-node', key: 'node' },
];

function parseTag(tag, network) {
  if (!['mainnet', 'mocha'].includes(network)) throw new Error(`Unknown network: ${network}`);
  const suffix = network === 'mocha' ? '-mocha' : '';
  const match = typeof tag === 'string' && tag.match(new RegExp(`^v(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)${suffix}$`));
  if (!match) throw new Error(`Unrecognised ${network} release tag: ${tag}`);
  return { major: BigInt(match[1]), minor: BigInt(match[2]), patch: BigInt(match[3]) };
}

function compareVersions(left, right) {
  for (const part of ['major', 'minor', 'patch']) {
    if (left[part] !== right[part]) return left[part] > right[part] ? 1 : -1;
  }
  return 0;
}

function validateSha(sha, tag) {
  if (typeof sha !== 'string' || !/^[a-f0-9]{40}$/.test(sha)) {
    throw new Error(`Invalid commit SHA for ${tag}`);
  }
}

export function selectRelease({ releases, currentTag, network }) {
  const current = parseTag(currentTag, network);
  let selected = currentTag;
  let selectedVersion = current;
  let currentFound = false;
  const skipped = [];
  for (const release of releases) {
    const tag = release.tag_name;
    if (release.draft || (network === 'mainnet' && release.prerelease)) continue;
    // Namespaced releases belong to separate packages in the upstream repository.
    if (tag?.includes('/')) continue;
    // Other channels and release candidates are not eligible for this network.
    if (network === 'mocha' ? !tag?.endsWith('-mocha') : tag?.includes('-')) continue;
    if (network === 'mocha' && tag.slice(0, -'-mocha'.length).includes('-')) continue;
    const version = parseTag(tag, network);
    if (tag === currentTag) currentFound = true;
    if (compareVersions(version, current) < 0) {
      skipped.push(`${tag}: older than ${currentTag}`);
    } else if (compareVersions(version, selectedVersion) > 0) {
      selected = tag;
      selectedVersion = version;
    }
  }
  if (!currentFound) throw new Error(`Current release ${currentTag} is missing or ineligible`);
  return { tag: selected, skipped };
}

export async function planUpdates({ github, owner, network, current }) {
  const next = { ...current };
  const summary = [];
  let risk = 'medium';
  for (const { repo, key } of targets) {
    const tagKey = `${key}-latest-tag`;
    const shaKey = `${key}-latest-sha`;
    const currentTag = current?.[tagKey];
    validateSha(current?.[shaKey], currentTag);
    let releases;
    for (let attempt = 1; attempt <= 3; attempt++) {
      releases = await github.paginate(github.rest.repos.listReleases, { owner, repo, per_page: 100 });
      if (releases.some(release => release.tag_name === currentTag)) break;
      // GitHub can return HTTP 200 with an empty or incomplete release listing.
      if (attempt === 3) {
        throw new Error(`${repo}: current release ${currentTag} missing from GitHub release listings after 3 attempts; verify the release and retry`);
      }
      await setTimeout(1000);
    }
    const { tag, skipped } = selectRelease({ releases, currentTag, network });
    // Check the existing tag too, even when a newer release is available.
    const { data: existing } = await github.rest.repos.getCommit({ owner, repo, ref: currentTag });
    validateSha(existing.sha, currentTag);
    if (existing.sha !== current[shaKey]) throw new Error(`Commit SHA changed for ${repo}@${currentTag}; manual investigation required`);
    const { data: selected } = tag === currentTag
      ? { data: existing }
      : await github.rest.repos.getCommit({ owner, repo, ref: tag });
    validateSha(selected.sha, tag);
    next[tagKey] = tag;
    next[shaKey] = selected.sha;
    const previousVersion = parseTag(currentTag, network);
    const nextVersion = parseTag(tag, network);
    const seriesChanged = previousVersion.major !== nextVersion.major || previousVersion.minor !== nextVersion.minor;
    if (seriesChanged) risk = 'high';
    summary.push(`${repo}: ${currentTag} -> ${tag}${seriesChanged ? ' (major/minor upgrade: review release notes and network compatibility)' : ''}`, ...skipped.map(reason => `${repo}: skipped ${reason}`));
  }
  return { next, summary, risk, changed: targets.some(({ key }) => current[`${key}-latest-tag`] !== next[`${key}-latest-tag`]) };
}
