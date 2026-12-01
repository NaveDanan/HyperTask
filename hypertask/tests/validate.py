#!/usr/bin/env python3
"""Lint/render deployment profiles and check wiring. Requires Helm and PyYAML."""
import argparse
import json
from pathlib import Path
import subprocess
import tempfile
import yaml

ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--helm', default='helm')
    parser.add_argument('--kubeconform', help='Optional kubeconform executable for Kubernetes API schema checks')
    args = parser.parse_args()
    base = [args.helm, 'template', 'hypertask', str(ROOT / 'chart'), '-n', 'hypertask', '-f', str(ROOT / 'tests/values.render-test.yaml')]
    subprocess.run([args.helm, 'lint', str(ROOT / 'chart'), '--strict'], check=True, capture_output=True)
    subprocess.run([args.helm, 'lint', str(ROOT / 'chart'), '--strict', '-f', str(ROOT / 'prod-values.yaml')],
                   check=True, capture_output=True)
    print('PASS chart and production defaults')
    profiles = {
        'nginx-tls': ['-f', str(ROOT / 'values.tls.example.yaml')],
        'traefik-tls': ['-f', str(ROOT / 'values.traefik.example.yaml')],
        'controller-default-tls': ['-f', str(ROOT / 'values.controller-default-tls.example.yaml')],
        'keycloak': ['-f', str(ROOT / 'values.keycloak.example.yaml')],
        'keycloak-context-path': ['-f', str(ROOT / 'values.keycloak.example.yaml'), '--set', 'keycloak.issuerUrl=https://sso.company.internal/auth/realms/company'],
        'smtp': ['--set', 'smtp.enabled=true,smtp.host=smtp.company.internal,smtp.tlsKind=required'],
        'private-ca-no-admin': ['-f', str(ROOT / 'values.keycloak.example.yaml'), '--set', 'global.trustedCa.existingConfigMap=company-ca,admin.enabled=false'],
        'keycloak-ca-sources-pgadmin': ['-f', str(ROOT / 'values.keycloak.example.yaml'), '--set',
                                        'global.trustedCa.sources[0].configMap=keycloak-ca,global.trustedCa.sources[0].key=ca.crt,'
                                        'global.trustedCa.sources[1].secret=rf-ca-cert,global.trustedCa.sources[1].key=rf-ca.crt,'
                                        'pgadmin.enabled=true,pgadmin.allowedClaims.email[0]=dba@company.internal'],
        'web': ['--set', 'web.enabled=true'],
        'no-hypercloud': ['--set', 'hypercloud.enabled=false'],
        'existing-claims': ['--set', 'postgres.existingClaim=pg-data,redis.existingClaim=redis-data,storage.existingClaim=file-data'],
        'internal-only': ['--set', 'ingress.enabled=false,networkPolicy.enabled=false'],
    }
    for name, extra in profiles.items():
        lint = [args.helm, 'lint', str(ROOT / 'chart'), '--strict', '-f', str(ROOT / 'tests/values.render-test.yaml'), *extra]
        subprocess.run(lint, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        result = subprocess.run(base + extra, check=True, capture_output=True, text=True)
        objects = list(yaml.safe_load_all(result.stdout))
        objects = [obj for obj in objects if obj]
        index = {(obj['kind'], obj['metadata']['name']): obj for obj in objects}
        assert len(index) == len(objects), 'Duplicate resource names'
        assert not any(obj['kind'] == 'Secret' for obj in objects), 'Secrets must remain external'
        for obj in objects:
            assert obj['metadata']['namespace'] == 'hypertask'
            if obj['kind'] not in ('StatefulSet', 'Deployment'):
                continue
            pod = obj['spec']['template']['spec']
            assert pod['imagePullSecrets'] == [{'name': 'nave-pull-secret'}]
            assert pod['automountServiceAccountToken'] is False
            labels = obj['spec']['template']['metadata']['labels']
            assert all(labels[k] == v for k, v in obj['spec']['selector']['matchLabels'].items())
            volumes = {volume['name'] for volume in pod.get('volumes', [])}
            for container in pod['containers'] + pod.get('initContainers', []):
                assert container['image'].startswith('artifactory.rafael.co.il/mems-docker-local-ww/')
                assert all(mount['name'] in volumes for mount in container.get('volumeMounts', []))
                for env in container.get('env', []):
                    if 'value' in env:
                        assert isinstance(env['value'], str), 'Environment values must be strings'
            if obj['kind'] == 'StatefulSet':
                assert ('Service', obj['spec']['serviceName']) in index
        for obj in objects:
            if obj['kind'] == 'Service':
                matches = [item for item in objects if item['kind'] in ('Deployment', 'StatefulSet') and all(
                    item['spec']['template']['metadata']['labels'].get(k) == v for k, v in obj['spec']['selector'].items())]
                assert len(matches) == 1, 'Service must select one workload'
                exposed = {p['containerPort'] for p in matches[0]['spec']['template']['spec']['containers'][0]['ports']}
                assert all(p['targetPort'] in exposed for p in obj['spec']['ports'])
        gotrue = index[('Deployment', 'hypertask-auth')]['spec']['template']['spec']['containers'][0]
        gotrue_env = {e['name']: e for e in gotrue['env']}
        cloud = index[('Deployment', 'hypertask-sync')]['spec']['template']['spec']['containers'][0]
        assert any(e['name'] == 'APPFLOWY_DATABASE_URL' for e in cloud['env'])
        gateway_pod = index[('Deployment', 'hypertask-gateway')]['spec']['template']['spec']
        gateway = gateway_pod['containers'][0]
        gateway_env = {item['name']: item['value'] for item in gateway['env']}
        assert gateway_env['HYPERCLOUD_AUTH_ADDRESS'] == 'hypertask-gotrue:9999'
        assert gateway_env['HYPERCLOUD_SYNC_ADDRESS'] == 'hypertask-cloud:8000'
        assert gateway_env['HYPERCLOUD_STORAGE_ADDRESS'] == 'hypertask-storage:9000'
        assert ('HYPERCLOUD_ADMIN_ADDRESS' in gateway_env) == (name != 'private-ca-no-admin')
        assert ('HYPERCLOUD_WEB_ADDRESS' in gateway_env) == (name == 'web')
        assert any('emptyDir' in volume for volume in gateway_pod['volumes'])
        assert {index[('Service', 'hypertask-' + service)]['spec']['selector']['app.kubernetes.io/component']
                for service in ('gotrue', 'cloud', 'proxy')} == {'auth', 'sync', 'gateway'}
        custom_ca = ('private-ca-no-admin', 'keycloak-ca-sources-pgadmin')
        for role in ('auth', 'sync', 'server', 'admin'):
            if ('Deployment', 'hypertask-' + role) not in index:
                continue
            pod = index[('Deployment', 'hypertask-' + role)]['spec']['template']['spec']
            inits = [init['name'] for init in pod.get('initContainers', [])]
            env = {item['name'] for item in pod['containers'][0]['env']}
            assert ('trusted-ca' in inits) == (name in custom_ca) == ('SSL_CERT_FILE' in env)
        assert 'initContainers' not in gateway_pod and 'SSL_CERT_FILE' not in gateway_env
        assert (('Deployment', 'hypertask-pgadmin') in index) == (name == 'keycloak-ca-sources-pgadmin')
        if name == 'keycloak-ca-sources-pgadmin':
            pod = index[('Deployment', 'hypertask-auth')]['spec']['template']['spec']
            sources = {volume['name']: volume for volume in pod['volumes']}
            assert sources['trusted-ca-0']['configMap'] == {'name': 'keycloak-ca', 'items': [{'key': 'ca.crt', 'path': 'ca.crt'}]}
            assert sources['trusted-ca-1']['secret'] == {'secretName': 'rf-ca-cert', 'items': [{'key': 'rf-ca.crt', 'path': 'ca.crt'}]}
            pg = index[('Deployment', 'hypertask-pgadmin')]['spec']['template']['spec']
            container = pg['containers'][0]
            pg_env = {item['name']: item for item in container['env']}
            assert pg['securityContext']['runAsNonRoot'] is True and container['securityContext']['capabilities'] == {'drop': ['ALL']}
            assert container['securityContext']['allowPrivilegeEscalation'] is False
            assert pg_env['SCRIPT_NAME']['value'] == '/pgadmin' and pg_env['PGADMIN_LISTEN_PORT']['value'] == '8080'
            assert pg_env['REQUESTS_CA_BUNDLE']['value'] == '/etc/hyper-ca/ca-bundle.crt'
            assert [init['name'] for init in pg['initContainers']] == ['trusted-ca']
            for key in ('PGADMIN_PASSWORD', 'KEYCLOAK_CLIENT_SECRET'):
                assert any(item.get('valueFrom', {}).get('secretKeyRef', {}).get('key') == key for item in container['env'])
            config = index[('ConfigMap', 'hypertask-pgadmin')]['data']
            assert 'AUTHENTICATION_SOURCES = ["oauth2"]' in config['config_local.py']
            assert "'OAUTH2_ADDITIONAL_CLAIMS': {\"email\":[\"dba@company.internal\"]}" in config['config_local.py']
            assert json.loads(config['servers.json'])['Servers']['1']['Host'] == 'hypertask-postgres'
            paths = index[('Ingress', 'hypertask')]['spec']['rules'][0]['http']['paths']
            assert [(p['path'], p['backend']['service']['name']) for p in paths] == [('/pgadmin', 'hypertask-pgadmin'), ('/', 'hypertask-proxy')]
            policy = index[('NetworkPolicy', 'hypertask-pgadmin')]['spec']
            assert policy['ingress'][0]['ports'] == [{'protocol': 'TCP', 'port': 8080}]
        expected_roles = {'auth', 'sync', 'gateway'}
        if name != 'private-ca-no-admin':
            expected_roles.add('admin')
        if name != 'no-hypercloud':
            expected_roles.add('server')
        for role in expected_roles:
            pod = index[('Deployment', 'hypertask-' + role)]['spec']['template']['spec']
            container = pod['containers'][0]
            assert container['args'] == [role]
            assert container['image'] == gateway['image']
            assert container['securityContext']['readOnlyRootFilesystem'] is True
            assert container['securityContext']['runAsNonRoot'] is True
            assert all(init['image'] == gateway['image'] for init in pod.get('initContainers', []))
        if name == 'no-hypercloud':
            assert ('Deployment', 'hypertask-server') not in index
            assert not any(resource_name == 'hypertask-hypercloud' for _, resource_name in index)
            assert gateway_env['HYPERCLOUD_SERVER_ADDRESS'] == ''
        else:
            assert ('Service', 'hypertask-hypercloud') in index
            server = index[('Deployment', 'hypertask-server')]['spec']['template']['spec']['containers'][0]
            assert server['securityContext']['readOnlyRootFilesystem'] is True
            assert server['securityContext']['runAsNonRoot'] is True
            assert server['livenessProbe']['httpGet']['path'] == '/hypercloud/health'
            assert server['readinessProbe']['httpGet']['path'] == '/hypercloud/ready'
            env = {item['name']: item for item in server['env']}
            for key in ('POSTGRES_PASSWORD', 'JWT_SECRET'):
                assert env[key]['valueFrom']['secretKeyRef'] == {'name': 'hypertask-secrets', 'key': key}
            assert env['HYPERCLOUD_MAINTENANCE_MS']['value'] == '1000'
            assert env['HYPERCLOUD_CLOUD_URL']['value'] == 'http://hypertask-cloud:8000'
            assert ('SSL_CERT_FILE' in env) == (name in custom_ca)
            assert ('NODE_EXTRA_CA_CERTS' in env) == (name in custom_ca)
            assert gateway_env['HYPERCLOUD_SERVER_ADDRESS'] == 'hypertask-hypercloud:8081'
            if name != 'internal-only':
                policy = index[('NetworkPolicy', 'hypertask-hypercloud')]['spec']
                assert policy['ingress'][0]['from'][0]['podSelector']['matchLabels']['app.kubernetes.io/component'] == 'gateway'
                assert {rule['ports'][0]['port'] for rule in policy['egress']} == {53, 5432, 8000}
        if 'keycloak' in name or name == 'private-ca-no-admin':
            assert gotrue_env['GOTRUE_EXTERNAL_EMAIL_ENABLED']['value'] == 'false'
            assert gotrue_env['GOTRUE_EXTERNAL_KEYCLOAK_ENABLED']['value'] == 'true'
            assert gotrue_env['GOTRUE_EXTERNAL_KEYCLOAK_REDIRECT_URI']['value'].endswith('/gotrue/callback')
            assert gotrue_env['GOTRUE_EXTERNAL_KEYCLOAK_SECRET']['valueFrom']['secretKeyRef']['key'] == 'KEYCLOAK_CLIENT_SECRET'
        if name == 'existing-claims':
            assert not any(obj['kind'] == 'PersistentVolumeClaim' for obj in objects)
        if args.kubeconform:
            subprocess.run([args.kubeconform, '-strict', '-summary', '-kubernetes-version', '1.31.0'], input=result.stdout, text=True, check=True)
        print('PASS profile:', name)
    failures = {
        'placeholder images': base + ['--set', 'images.hypercloud.tag=REPLACE_WITH_SERVER_TAG'],
        'latest tag': base + ['--set', 'images.hypercloud.tag=latest'],
        'external image': base + ['--set', 'images.hypercloud.repository=docker.io/example/cloud'],
        'missing TLS': base + ['--set', 'ingress.tls.secretName='],
        'conflicting TLS': base + ['--set', 'ingress.tls.useControllerDefaultCertificate=true'],
        'invalid Keycloak issuer': base + ['--set', 'keycloak.enabled=true,keycloak.issuerUrl=http://example.internal/realm'],
        'missing SMTP host': base + ['--set', 'smtp.enabled=true'],
        'unsafe database identifier': base + ['--set-string', 'postgres.username=bad;name'],
        'pgadmin without allowed users': base + ['-f', str(ROOT / 'values.keycloak.example.yaml'), '--set', 'pgadmin.enabled=true'],
        'pgadmin path on a gateway route': base + ['--set', 'pgadmin.enabled=true,pgadmin.path=/api'],
        'CA source without kind': base + ['--set', 'global.trustedCa.sources[0].key=ca.crt'],
    }
    for name, command in failures.items():
        assert subprocess.run(command, capture_output=True).returncode != 0, 'Expected rejection: ' + name
        print('PASS rejected:', name)
    with tempfile.TemporaryDirectory(prefix='hyper-secret-check-') as directory:
        output = Path(directory) / 'secret.json'
        command = ['python3', str(ROOT / 'scripts/generate-secrets.py'), '--output', str(output)]
        subprocess.run(command, check=True, stdout=subprocess.PIPE)
        original = output.read_bytes()
        secret = json.loads(original)['stringData']
        creds = json.loads(secret['S3_CONFIG_JSON'])['identities'][0]['credentials'][0]
        assert creds['accessKey'] == secret['S3_ACCESS_KEY'] and creds['secretKey'] == secret['S3_SECRET_KEY']
        assert len(secret['JWT_SECRET']) >= 64 and len(secret['POSTGRES_PASSWORD']) >= 32
        assert subprocess.run(command, capture_output=True).returncode != 0
        assert output.read_bytes() == original
        print('PASS secret consistency and overwrite protection')
    print('All checks passed. This does not install resources or prove target-cluster readiness.')


if __name__ == '__main__':
    main()
