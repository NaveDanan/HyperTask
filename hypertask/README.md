# HyperTask on Kubernetes / K3s

Use **[prod-values.yaml](prod-values.yaml)** for site and service settings. The new Artifactory layout is pending publication. Mirror the images first and apply the generated image digest overrides with the production values.

Edit the marked cluster-specific settings first: hostname, StorageClass, ingress class/controller namespace, wildcard TLS Secret, and Keycloak realm/client. Examples are not the destination cluster's discovered configuration. Application credentials remain in Kubernetes Secrets. Use an Electron build that includes Keycloak browser sign-in.

After creating the namespace and required Secrets as described below, run from this folder:

```bash
python3 scripts/preflight.py -f prod-values.yaml -f .private/values.images.json
helm upgrade --install hypertask ./chart --namespace hypertask \
  -f prod-values.yaml -f .private/values.images.json --wait --timeout 15m
```

The previous flat image layout is recorded in [published images](PUBLISHED-IMAGES.md). This chart uses one HyperCloud image and three infrastructure images.

This folder installs the **backend** behind your cluster's existing HTTPS ingress. Electron stays on employee computers. The chart runs PostgreSQL/pgvector, Redis and SeaweedFS separately. HyperCloud provides the `auth` (GoTrue), `sync` (AppFlowy Cloud), `server` (shared rooms and schedules), `admin` (optional console), and `gateway` (nginx) roles. Each role runs in its own Deployment using the same image digest. No external Helm dependencies or certificate downloads run at installation time.

Use a hostname already covered by your wildcard certificate, for example **hypertask.apps.company.internal** for **\*.apps.company.internal**. Add internal DNS pointing that name at the ingress address. Users connect on **443**. You do not need a new certificate if the existing certificate covers that name and employee computers trust its CA.

This is a fresh, single-replica data deployment, not an HA database setup. It does not copy data from the existing Docker Compose environment. Do not mount old Compose volumes directly without a planned migration.

## 1. Prepare the images on a connected Linux builder

Required tools: Docker, Python 3.8+, JFrog CLI configured for Artifactory, Helm 3.17+, kubectl, openssl. Run commands below from this folder. The offline cluster needs access to its internal registry, DNS, storage and identity provider only.

For MMEMS, workloads and init containers pull from `artifactory.rafael.co.il/mems-docker-local-ww/` using `nave-pull-secret`. The unified image is published as `danan/hypercloud:<semver>-<yyyymmdd>.<n>`. The three infrastructure mirrors keep their source paths and tags. They are `docker.io/pgvector/pgvector:0.8.0-pg16`, `docker.io/library/redis:7.4.2-alpine`, and `docker.io/chrislusf/seaweedfs:3.85`. The lock file groups these under `infra` and the AppFlowy/GoTrue images copied into HyperCloud under `bundled`.

```bash
jf rt ping
bash scripts/mirror-images.sh --hypercloud-tag 1.1.0-20261201.2
```

Build `hypercloud:1.1.0-20261201.2` from the [HyperCloud build instructions](../hypercloud/server/README.md) before publishing. The script checks the bundled source labels against the lock file and mirrors the unified image and the three infrastructure pins. Omit `--hypercloud-tag` to mirror just the infrastructure. It checks each tag before pushing and writes the verified digests to `.private/values.images.json`. It reuses matching platform content and rejects a conflicting tag. Docker may wrap matching platform content in a different OCI manifest when publishing. Grant mirror publishers Artifactory deploy permission without delete or overwrite permission to enforce immutability even with concurrent publishers.

Copy the entire folder **and that generated image-values file** to the offline administration machine. Ensure its registry has the mirrored images before disconnecting. For a different internal registry use `--prefix registry.company.internal/team/`; MMEMS must keep its mandated Artifactory prefix. Images are currently pinned for **linux/amd64**. Bring the CLI binaries into the offline environment ahead of time.

## 2. Set hostname, storage and existing certificate

```bash
# Edit prod-values.yaml: global.host, global.storageClassName,
# ingress.className, ingress.tls.secretName, controller namespace, Keycloak.
kubectl create namespace hypertask
```

For Traefik, set `ingress.className: traefik`, replace the nginx annotations with the Traefik annotations shown in `values.traefik.example.yaml`, and set the controller namespace to `kube-system` in `prod-values.yaml`. Use a StorageClass installed in your cluster (for example Longhorn or local-path). Default requested capacity: PostgreSQL 20Gi, Redis 2Gi, files 50Gi. Tune SeaweedFS volume count/size with `storage.maxVolumes` and `storage.fileSizeLimitMB` as usage grows. Local-path storage ties data to one node; use replicated storage and backups where required.

TLS certificates and pull secrets are namespaced. If the wildcard secret is elsewhere, copy it without displaying credentials:

```bash
python3 scripts/copy-secret.py nave-pull-secret --from-namespace newsletter
python3 scripts/copy-secret.py wildcard-apps-tls --from-namespace ingress-nginx
```

Change source namespace and certificate name to your actual cluster. Skip each copy when the correct Secret already exists in `hypertask`. A copied TLS secret does **not** follow renewal automatically: configure secret replication, renew the copy when needed, or use the ingress controller's default wildcard certificate.

If the controller already serves the correct wildcard as its default, set `ingress.tls.secretName: ""` and `ingress.tls.useControllerDefaultCertificate: true` in `prod-values.yaml` instead of copying the TLS secret. The chart does not issue certificates or install cert-manager/ingress controllers.

## 3. Create application credentials once

```bash
python3 scripts/generate-secrets.py --keycloak
kubectl create -f .private/hypertask-secret.json
```

The production values enable Keycloak; the generator prompts privately for its client secret. If choosing a different authentication configuration, adjust these settings deliberately before deployment. For company email, set `smtp.enabled`, `smtp.host`, `smtp.port`, `smtp.from` and `smtp.tlsKind` from the relay configuration. Add `--smtp` if the relay requires credentials. Secret values never belong in Helm values or Git. Back up the private JSON securely and retain these credentials across upgrades. The generator refuses to overwrite an existing file. Do not regenerate the database password or JWT key when upgrading.

The chart defaults (used without the production values) permit email/password signup and auto-confirms it without SMTP for initial testing. It does not send login emails. For company identity use the Keycloak profile below. Without SMTP, password resets and email invitations will not work.

## 4. Configure company Keycloak

Use the existing internal Keycloak; it can federate users from AD. The backend does not need a second Keycloak installation.

Create an **OpenID Connect** client with:

| Setting | Value |
| --- | --- |
| Client ID | hypertask-gotrue |
| Client authentication | On (confidential client) |
| Standard flow | On |
| Authorization | Off |
| Root URL | https://hypertask.apps.company.internal |
| Valid redirect URI | https://hypertask.apps.company.internal/gotrue/callback |
| Web origin, if required | https://hypertask.apps.company.internal |

Use the exact hostname from `prod-values.yaml`. Copy the client's secret into the application Secret using the private prompt above. Set `keycloak.issuerUrl` and `keycloak.clientId` directly in `prod-values.yaml`; no Keycloak overlay file is needed.

The Keycloak profile disables email authentication and allows accounts to be created on first successful provider login. Keycloak must return a user subject and email; configure the profile/email scopes and company account access there. GoTrue performs the provider exchange and issues its own signed session JWT for the backend. **This does not accept arbitrary JWTs.**

If Keycloak or the SMTP relay uses a private CA, list the existing CA ConfigMap and Secret keys in `global.trustedCa.sources`. An init container appends them to the image's public roots, and auth, sync, admin, server and pgAdmin use the combined bundle:

```yaml
global:
  trustedCa:
    sources:
      - {configMap: keycloak-ca, key: ca.crt}
      - {secret: rf-ca-cert, key: rf-ca.crt}
```

Copy those objects into the `hypertask` namespace first (`scripts/copy-secret.py` copies a Secret). A ready PEM bundle in one ConfigMap still works through `global.trustedCa.existingConfigMap`.

On an updated Electron build, set the HTTPS server in **Settings → Storage & server** and choose **Sign in with Keycloak**. The browser returns a one-time code to `hypertask-flutter://keycloak-callback?attempt=…`, covered by the default `auth.additionalRedirects`. For a custom list, add `hypertask-flutter://keycloak-callback?attempt=*`. Employee Windows machines must trust your company certificate authority.

## 5. Check and install

Select the intended kubeconfig/context first. The preflight reads the target cluster and does not apply resources.

```bash
helm lint chart --strict -f prod-values.yaml -f .private/values.images.json
python3 scripts/preflight.py -f prod-values.yaml -f .private/values.images.json
helm upgrade --install hypertask ./chart --namespace hypertask \
  -f prod-values.yaml -f .private/values.images.json \
  --wait --timeout 15m
```

Supply the same production values and generated digest overrides to lint, preflight and Helm. For another registry, also pass its repository prefix to preflight with `--registry-prefix`.

```bash
kubectl -n hypertask get pods,svc,ingress,pvc
curl --fail https://hypertask.apps.company.internal/healthz
curl --fail https://hypertask.apps.company.internal/gotrue/health
curl --fail https://hypertask.apps.company.internal/health
```

Use normal certificate verification; install your company CA on the administration machine when required. Configure Electron's **Storage & server** URL to `https://hypertask.apps.company.internal`. WebSockets use `wss://hypertask.apps.company.internal/ws`. No NodePort or port forwarding is required.

## Operation

- Save the exact values, image digests, application credentials and database/file backups for each release. Back up PostgreSQL and the SeaweedFS PVC consistently; test restores. Redis uses AOF persistence.
- PVCs are retained by Helm uninstall and ArgoCD pruning. Uninstalling does not remove data. Reinstalling into retained claims requires deliberate PVC adoption or the `postgres.existingClaim`, `redis.existingClaim`, `storage.existingClaim` settings. Never delete PVCs to fix a rollout.
- Upgrading from HyperCloud 1.0: rename `hypercloud.tickMs` to `hypercloud.maintenanceMs` in your values file. In 1.1, updates are pushed through PostgreSQL notifications, and this interval only drives schedules and lease expiry.
- Upgrades: mirror the pinned infrastructure versions and a new immutable HyperCloud tag, retain the application Secret and PVCs, then use the same Helm command. The chart keeps Service names and URL paths while renaming Deployments by role. Changing Secret or CA ConfigMap contents requires a controlled restart of the affected workloads; do not casually rotate database/JWT/S3 keys.
- NetworkPolicy permits communication within the backend release and controller ingress to nginx. HyperCloud has dedicated rules for nginx, PostgreSQL, AppFlowy Cloud and cluster DNS. Other components retain egress to services such as Keycloak and SMTP.
- AI/indexing and public identity providers are disabled. The optional web frontend is off and has no prebuilt image in this bundle. To enable it, supply a separately published same-origin `/app`-compatible image in `images.web` and set `web.enabled=true`.
- Admin console is at `/console` and may be disabled with `admin.enabled=false`. Restrict access according to your company's policy. The chart does not create an administrator user or SMTP server.
- Database web UI: `pgadmin.enabled=true` serves pgAdmin 4 at `/pgadmin/` on the same host, with the HyperTask database preregistered as a shared server. With Keycloak enabled, sign-in is Keycloak only and requires a matching claim in `pgadmin.allowedClaims` (for example `{email: [dba@company.internal]}`). Add `https://<host>/pgadmin/oauth2/authorize` to the Keycloak client's redirect URIs. Connecting to the database still asks for `POSTGRES_PASSWORD` from the application Secret. pgAdmin keeps its settings on a 1Gi PVC.
- Optional ArgoCD: adapt `argocd/application.example.yaml` to the repository/path holding this folder and your non-secret image/site values. Sync manually after committing the configuration. Secrets remain external to Git.

## HyperCloud server

The `server` role serves REST at `/hypercloud/api/v1/` and WebSocket connections at `/hypercloud/ws` through the `gateway` role. Its pod runs as a non-root user on a read-only filesystem, reads `JWT_SECRET` and `POSTGRES_PASSWORD` from the existing stack Secret, and uses the existing database and workspace service. The NetworkPolicy allows nginx ingress and PostgreSQL, AppFlowy Cloud and cluster DNS egress. The server applies its migrations at startup. Adjust replicas, lease time, offline expiry and scheduler polling in `hypercloud` values. The gateway generates nginx configuration from Service addresses and mounts an `emptyDir` for its PID, configuration and temporary files.

HyperCloud supports shared rooms and schedules. Workers run on the bot owner's desktop: HyperTask 0.12.0 and later claim the owner's runs, ask the owner to approve each shared-room request, and show Shared rooms and Schedules in the Bots tab. See the [HyperCloud server README](../hypercloud/server/README.md) for the API, worker protocol, trust boundaries, local build and real-service tests.

For rendering checks without publishing images: `python3 tests/validate.py` (Helm and PyYAML required). Render-test image tags are for tests only and must never be deployed. See `VALIDATION.md` for what was actually checked.

Additional validation: `python3 tests/preflight-checks.py` exercises simulated cluster reads and real certificate matching. The opt-in `python3 tests/smoke-compose.py` runs an isolated Docker backend test on a Linux test host using the local unified image and pinned infrastructure, then removes its own containers and volumes. It does not deploy to Kubernetes.

The portable copy includes `bundle.sha256`; run `sha256sum --check bundle.sha256` from this folder to verify its static files.
