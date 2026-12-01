#!/usr/bin/env python3
"""Mirror pinned upstream images into Artifactory without overwriting published tags."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_PREFIX = 'artifactory.rafael.co.il/mems-docker-local-ww/'


def run(command, capture=False, check=True):
    return subprocess.run(command, check=check, text=True,
                          stdout=subprocess.PIPE if capture else None,
                          stderr=subprocess.PIPE if capture else None)


def image_fingerprint(reference):
    # Docker 29 reports an OCI index/manifest as .Id; older engines report a config
    # digest. Compare the selected platform's actual runtime config and layer IDs.
    details = json.loads(run(['docker', 'image', 'inspect', reference], True).stdout)[0]
    content = {key: details.get(key) for key in ('Architecture', 'Os', 'Variant', 'RootFS', 'Config')}
    if content['Architecture'] != 'amd64' or content['Os'] != 'linux' or not content['RootFS']:
        raise ValueError('Expected a complete linux/amd64 image: ' + reference)
    return hashlib.sha256(json.dumps(content, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def upstream_target(source):
    locator, separator, digest = source.partition('@')
    if not separator or not re.fullmatch(r'sha256:[a-f0-9]{64}', digest):
        raise ValueError('Every upstream image must have a pinned SHA-256 digest')
    path, separator, tag = locator.rpartition(':')
    if not separator or not re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}', tag) or tag.lower() == 'latest':
        raise ValueError('Every upstream image must have an explicit version tag')
    first, slash, remaining = path.partition('/')
    explicit = slash and ('.' in first or ':' in first or first == 'localhost')
    registry, repository = (first, remaining) if explicit else ('docker.io', path)
    if registry in ('index.docker.io', 'registry-1.docker.io'):
        registry = 'docker.io'
    if registry == 'docker.io' and '/' not in repository:
        repository = 'library/' + repository
    if not re.fullmatch(r'[a-z0-9.-]+', registry) or not re.fullmatch(r'[a-z0-9][a-z0-9._/-]*', repository):
        raise ValueError('Unsupported upstream registry or image repository')
    return registry + '/' + repository, tag


def mirror(component, source, repository, tag, platform, *, local=False):
    target = repository + ':' + tag
    print('Mirroring', component, 'to', target, flush=True)
    if not local:
        run(['docker', 'pull', '--platform', platform, source])
    expected = image_fingerprint(source)
    # jf authenticates Docker with the configured JFrog token. Check target first.
    previous = run(['jf', 'docker', 'pull', target, '--platform', platform], True, False)
    if previous.returncode == 0:
        if image_fingerprint(target) != expected:
            raise ValueError('Published tag differs; choose a NEW unique tag: ' + target)
        print('Existing tag has the same image; leaving it unchanged.', flush=True)
    else:
        error = previous.stdout + previous.stderr
        # Authentication, DNS, and connectivity failures are NOT evidence of absence.
        legacy_missing = any(marker in error.lower() for marker in ('manifest unknown', 'no such manifest', 'manifest not found'))
        # Docker 29's containerd image store reports an explicit reference-specific 404.
        modern_missing = bool(re.search(r'failed to resolve reference "' + re.escape(target) + r'": ' + re.escape(target) + r': not found(?:\n|$)', error))
        if not (legacy_missing or modern_missing):
            raise RuntimeError('Cannot establish whether target exists; check jf/Docker registry login and network. No push attempted.')
        run(['docker', 'tag', source, target])
        run(['jf', 'docker', 'push', target])
        run(['jf', 'docker', 'pull', target, '--platform', platform])
        if image_fingerprint(target) != expected:
            raise ValueError('Pushed image verification failed: ' + target)
    digests = json.loads(run(['docker', 'image', 'inspect', '--format', '{{json .RepoDigests}}', target], True).stdout)
    digest = next((item.split('@', 1)[1] for item in (digests or []) if item.startswith(repository + '@')), None)
    if not digest or not re.fullmatch(r'sha256:[a-f0-9]{64}', digest):
        raise ValueError('Cannot verify registry digest for ' + target)
    return {'repository': repository, 'tag': tag, 'digest': digest}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--hypercloud-tag', help='Also mirror a local hypercloud image with this immutable tag')
    parser.add_argument('--prefix', default=DEFAULT_PREFIX)
    parser.add_argument('--output', type=Path, default=ROOT / '.private/values.images.json')
    args = parser.parse_args()
    if args.hypercloud_tag and not re.fullmatch(r'\d+\.\d+\.\d+-\d{8}\.\d+', args.hypercloud_tag):
        parser.error('--hypercloud-tag must look like 1.0.0-20261201.1')
    if not args.prefix.endswith('/') or '://' in args.prefix:
        parser.error('--prefix must be a registry/repository prefix ending in /')
    lock = json.loads((ROOT / 'images.lock.json').read_text())
    targets = {key: upstream_target(source) for key, source in lock['infra'].items()}
    hypercloud = 'hypercloud:' + args.hypercloud_tag if args.hypercloud_tag else None
    if hypercloud:
        image_fingerprint(hypercloud)
        labels = json.loads(run(['docker', 'image', 'inspect', '--format', '{{json .Config.Labels}}', hypercloud], True).stdout)
        if any((labels or {}).get('io.hypercloud.bundled.' + role) != source for role, source in lock['bundled'].items()):
            raise ValueError('The local HyperCloud image does not match the bundled source pins')
    images = {}
    for component, source in lock['infra'].items():
        repository, tag = targets[component]
        images[component] = mirror(component, source, args.prefix + repository, tag, lock['platform'])
    if hypercloud:
        images['hypercloud'] = mirror('hypercloud', hypercloud, args.prefix + 'danan/hypercloud',
                                     args.hypercloud_tag, lock['platform'], local=True)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps({'global': {'imageRegistryPrefix': args.prefix}, 'images': images}, indent=2) + '\n')
    print('Verified image overrides written to', args.output)
    print('Copy this JSON with the bundle to the offline environment. No node image import is needed.')


if __name__ == '__main__':
    try:
        main()
    except (ValueError, RuntimeError, subprocess.CalledProcessError) as error:
        sys.exit(str(error))
