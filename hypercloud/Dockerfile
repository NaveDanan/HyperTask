ARG NODE_BASE=node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f
ARG SYNC_IMAGE=appflowyinc/appflowy_cloud:0.9.51@sha256:8509c1faf1777e339f91bf2f4303e13ec466d23575b1ccd1dbd9fc0055a2d430
ARG AUTH_IMAGE=appflowyinc/gotrue:0.8.0@sha256:c4a12b7adc41b0872604b9aec5af0649d576dd4d914468896048c88192e1ec0c
ARG ADMIN_IMAGE=appflowyinc/admin_frontend:0.9.51@sha256:6ab50d27544f66e381f835a403744f9d4ae913e5c2e4925b72de97c75929d6f6

FROM ${SYNC_IMAGE} AS sync
FROM ${AUTH_IMAGE} AS auth
FROM ${ADMIN_IMAGE} AS admin

FROM ${NODE_BASE} AS linkage
COPY --from=sync /usr/local/bin/appflowy_cloud /opt/hypercloud/sync/appflowy_cloud
COPY --from=auth /auth /opt/hypercloud/auth/auth
COPY --from=admin /usr/local/bin/admin_frontend /opt/hypercloud/admin/admin_frontend
RUN --network=none set -eu; \
    echo 'AppFlowy Cloud:'; ldd /opt/hypercloud/sync/appflowy_cloud; \
    echo 'Admin frontend:'; ldd /opt/hypercloud/admin/admin_frontend; \
    echo 'GoTrue:'; \
    if ! ldd /opt/hypercloud/auth/auth >/tmp/gotrue-ldd 2>&1; then \
      grep -Eq '^[[:space:]]*not a dynamic executable$' /tmp/gotrue-ldd || { cat /tmp/gotrue-ldd; exit 1; }; \
    fi; \
    cat /tmp/gotrue-ldd; rm /tmp/gotrue-ldd

FROM linkage AS packages
RUN apt-get -o Acquire::Retries=0 -o Acquire::http::Timeout=20 -o APT::Update::Error-Mode=any update \
    && apt-get install -y --no-install-recommends libssl3 ca-certificates nginx-light \
    && rm -rf /var/lib/apt/lists/*
RUN --network=none set -eu; \
    for binary in /opt/hypercloud/sync/appflowy_cloud /opt/hypercloud/admin/admin_frontend; do \
      ldd "$binary" >/tmp/hypercloud-ldd; cat /tmp/hypercloud-ldd; \
      if grep -Fq 'not found' /tmp/hypercloud-ldd; then exit 1; fi; \
    done; \
    rm /tmp/hypercloud-ldd

FROM ${NODE_BASE} AS dependencies
WORKDIR /app
COPY server/package-lock.json ./
COPY server/node_modules ./installed
RUN --network=none node --input-type=module -e '\
  import { cpSync, mkdirSync, readFileSync } from "node:fs"; \
  import { dirname } from "node:path"; \
  const lock = JSON.parse(readFileSync("package-lock.json", "utf8")); \
  for (const [path, entry] of Object.entries(lock.packages)) { \
    if (!path || entry.dev) continue; \
    mkdirSync(dirname(path), { recursive: true }); \
    cpSync(path.replace(/^node_modules\//, "installed/"), path, { recursive: true }); \
  }'

FROM packages AS runtime
ARG SYNC_IMAGE
ARG AUTH_IMAGE
ARG ADMIN_IMAGE
LABEL org.opencontainers.image.title="HyperCloud" \
      io.hypercloud.bundled.sync="${SYNC_IMAGE}" \
      io.hypercloud.bundled.auth="${AUTH_IMAGE}" \
      io.hypercloud.bundled.admin="${ADMIN_IMAGE}"
ENV NODE_ENV=production
WORKDIR /opt/hypercloud
COPY --from=auth /migrations ./auth/migrations
COPY --from=admin /app/assets ./admin/assets
COPY --from=dependencies /app/node_modules ./server/node_modules
COPY server/package.json ./server/
COPY server/dist ./server/dist
COPY gateway ./gateway
COPY HyperCloudWait.mjs ./
COPY --chmod=0755 hypercloud.sh /usr/local/bin/hypercloud
COPY licenses /usr/share/hypercloud/licenses
RUN --network=none sed -i 's/\r$//' /usr/local/bin/hypercloud && cp -L /usr/share/doc/nginx/copyright /usr/share/hypercloud/licenses/nginx-copyright.txt
USER 1000:1000
EXPOSE 3000 8000 8080 8081 9999
ENTRYPOINT ["hypercloud"]
CMD ["server"]
