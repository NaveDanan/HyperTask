# Published backend images

Release: **hypercloud-1.1.0-20261201.1**

HyperCloud ships as one application image plus three infrastructure images. The optional database web UI (pgAdmin, `pgadmin.enabled`) adds a fifth. All five linux/amd64 images are in Artifactory. Each pushed manifest was read back, and its config digest matches the local build. No existing tag was overwritten.

| Component | Image |
| --- | --- |
| hypercloud (auth, sync, server, admin, gateway roles) | `artifactory.rafael.co.il/mems-docker-local-ww/danan/hypercloud:1.1.0-20261201.1` |
| postgres | `artifactory.rafael.co.il/mems-docker-local-ww/docker.io/pgvector/pgvector:0.8.0-pg16` |
| redis | `artifactory.rafael.co.il/mems-docker-local-ww/docker.io/library/redis:7.4.2-alpine` |
| storage | `artifactory.rafael.co.il/mems-docker-local-ww/docker.io/chrislusf/seaweedfs:3.85` |
| pgadmin (optional database web UI) | `artifactory.rafael.co.il/mems-docker-local-ww/docker.io/dpage/pgadmin4:9.19.0` |

`prod-values.yaml` pins these digests. Deploy with Helm:

```bash
helm upgrade --install hypertask ./chart --namespace hypertask \
  -f prod-values.yaml --wait --timeout 15m
```

Before you deploy, set the site hostname, the existing TLS secret, the storage class and the Keycloak realm/client. Create the application Secret and the namespace pull secret as described in the README. Every workload uses `nave-pull-secret`, and each new target namespace needs its own copy.

The registry and source digests are recorded in `PUBLISHED-IMAGES.json`. These values contain no registry credentials. Publishing the images did not install any Kubernetes resources.
