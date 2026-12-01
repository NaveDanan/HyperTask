#!/usr/bin/env python3
"""Check mirror overwrite/registry-error handling without contacting any registry."""
import contextlib
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]


def main():
    spec = importlib.util.spec_from_file_location('hyper_mirror', ROOT / 'scripts/mirror-images.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    # OCI index and single-platform IDs differ in Docker 29 while content matches.
    runtime = {'Architecture': 'amd64', 'Os': 'linux', 'RootFS': {'Layers': ['sha256:layer']}, 'Config': {'Cmd': ['backend']}}
    def inspect(command, capture=False, check=True):
        details = dict(runtime, Id=command[-1])
        if command[-1] == 'changed-config':
            details['Config'] = {'Cmd': ['different']}
        if command[-1] == 'changed-layer':
            details['RootFS'] = {'Layers': ['sha256:different']}
        return subprocess.CompletedProcess(command, 0, json.dumps([details]), '')
    with mock.patch.object(module, 'run', side_effect=inspect):
        baseline = module.image_fingerprint('index-id')
        assert baseline == module.image_fingerprint('manifest-id')
        assert baseline != module.image_fingerprint('changed-config')
        assert baseline != module.image_fingerprint('changed-layer')
    print('PASS mirror: OCI ID differences accepted only for identical platform content')
    for ref, expected in {
        'redis:7.4.2-alpine': ('docker.io/library/redis', '7.4.2-alpine'),
        'pgvector/pgvector:0.8.0-pg16': ('docker.io/pgvector/pgvector', '0.8.0-pg16'),
        'appflowyinc/appflowy_cloud:0.9.51': ('docker.io/appflowyinc/appflowy_cloud', '0.9.51'),
        'docker.io/nginx:1.26.3-alpine': ('docker.io/library/nginx', '1.26.3-alpine'),
        'quay.io/prometheus/prometheus:v3.5.0': ('quay.io/prometheus/prometheus', 'v3.5.0'),
    }.items():
        assert module.upstream_target(ref + '@sha256:' + '1' * 64) == expected
    print('PASS mirror: upstream registry, path and version mapping')
    prefix = module.DEFAULT_PREFIX
    source = 'example/source:1@sha256:' + '1' * 64
    for scenario in ('new', 'new-modern-docker', 'matching', 'conflicting', 'unauthorized', 'network-failure'):
        calls = []
        def fake_run(command, capture=False, check=True):
            calls.append(command)
            if command[:3] == ['jf', 'docker', 'pull'] and len([c for c in calls if c[:3] == ['jf', 'docker', 'pull']]) == 1:
                if scenario == 'new':
                    return subprocess.CompletedProcess(command, 1, '', 'manifest unknown')
                if scenario == 'new-modern-docker':
                    target = command[3]
                    return subprocess.CompletedProcess(command, 1, '', 'failed to resolve reference "' + target + '": ' + target + ': not found\nexit status 1')
                if scenario in ('unauthorized', 'network-failure'):
                    return subprocess.CompletedProcess(command, 1, '', scenario)
            if command[:3] == ['docker', 'image', 'inspect']:
                return subprocess.CompletedProcess(command, 0, '["' + prefix + 'docker.io/example/source@sha256:' + '2' * 64 + '"]', '')
            return subprocess.CompletedProcess(command, 0, '', '')
        def fake_id(reference):
            return 'different' if scenario == 'conflicting' and reference != source else 'same-id'
        rejected = False
        with mock.patch.object(module, 'run', side_effect=fake_run), mock.patch.object(module, 'image_fingerprint', side_effect=fake_id), contextlib.redirect_stdout(io.StringIO()):
            try:
                result = module.mirror('cloud', source, prefix + 'docker.io/example/source', '1', 'linux/amd64')
                assert result['digest'] == 'sha256:' + '2' * 64
            except (ValueError, RuntimeError):
                rejected = True
        pushes = [call for call in calls if call[:3] == ['jf', 'docker', 'push']]
        if scenario in ('new', 'new-modern-docker'):
            assert not rejected and len(pushes) == 1
        elif scenario == 'matching':
            assert not rejected and not pushes
        else:
            assert rejected and not pushes
        print('PASS mirror:', scenario)

    lock = json.loads((ROOT / 'images.lock.json').read_text())
    labels = {'io.hypercloud.bundled.' + role: source for role, source in lock['bundled'].items()}
    with tempfile.TemporaryDirectory() as folder:
        output = Path(folder) / 'values.json'
        argv = ['mirror-images.py', '--hypercloud-tag', '1.0.0-20261201.1', '--output', str(output)]
        def mirror(component, source, repository, tag, platform, *, local=False):
            return {'repository': repository, 'tag': tag, 'digest': 'sha256:' + 'f' * 64}
        with mock.patch.object(sys, 'argv', argv), \
                mock.patch.object(module, 'image_fingerprint'), \
                mock.patch.object(module, 'run', return_value=subprocess.CompletedProcess([], 0, json.dumps(labels), '')), \
                mock.patch.object(module, 'mirror', side_effect=mirror) as called, \
                contextlib.redirect_stdout(io.StringIO()):
            module.main()
        assert {call.args[0] for call in called.call_args_list} == {'postgres', 'redis', 'storage', 'pgadmin', 'hypercloud'}
        assert called.call_args.args[1] == 'hypercloud:1.0.0-20261201.1'
        assert called.call_args.kwargs == {'local': True}
        assert json.loads(output.read_text())['images']['hypercloud']['repository'] == prefix + 'danan/hypercloud'
    print('PASS mirror: one platform image and four infrastructure images')


if __name__ == '__main__':
    main()
