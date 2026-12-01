{{- define "hypertask.fullname" -}}
{{- default .Release.Name .Values.fullnameOverride | trunc 44 | trimSuffix "-" -}}
{{- end -}}
{{- define "hypertask.labels" -}}
app.kubernetes.io/name: hypertask
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | quote }}
{{- end -}}
{{- define "hypertask.selector" -}}
app.kubernetes.io/name: hypertask
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}
{{- define "hypertask.origin" -}}
{{- printf "https://%s" (required "global.host is required" .Values.global.host) -}}
{{- end -}}
{{- define "hypertask.image" -}}
{{- $image := index .root.Values.images .component -}}
{{- $repository := required (printf "images.%s.repository is required" .component) $image.repository -}}
{{- $prefix := .root.Values.global.imageRegistryPrefix -}}
{{- if and $prefix (not (hasPrefix $prefix $repository)) -}}
{{- fail (printf "Image %s must be mirrored under global.imageRegistryPrefix" .component) -}}
{{- end -}}
{{- if $image.digest -}}
{{- if not (regexMatch "^sha256:[a-f0-9]{64}$" $image.digest) -}}{{- fail "Image digest must be a SHA-256 digest" -}}{{- end -}}
{{- printf "%s@%s" $repository $image.digest -}}
{{- else -}}
{{- $tag := required (printf "images.%s.tag is required" .component) $image.tag -}}
{{- if or (eq $tag "latest") (contains "REPLACE" $tag) -}}
{{- fail "Run scripts/mirror-images.sh and supply its generated values.images.json; do not deploy placeholder or latest tags" -}}
{{- end -}}
{{- printf "%s:%s" $repository $tag -}}
{{- end -}}
{{- end -}}
{{- define "hypertask.pullSecrets" -}}
{{- with .Values.global.imagePullSecrets }}
imagePullSecrets:
{{- toYaml . | nindent 2 }}
{{- end }}
{{- end -}}

{{- define "hypertask.role" -}}
{{- default . (index (dict "gotrue" "auth" "cloud" "sync" "proxy" "gateway" "hypercloud" "server") .) -}}
{{- end -}}

{{- define "hypertask.roleSecurity" -}}
runAsNonRoot: true
runAsUser: 1000
runAsGroup: 1000
readOnlyRootFilesystem: true
allowPrivilegeEscalation: false
capabilities: {drop: [ALL]}
{{- end -}}

{{/*
Trusted CAs. Each source (a ConfigMap or Secret key, newsletter-style) plus the legacy
existingConfigMap bundle is appended to the image's public CA store by an init container,
so SSL_CERT_FILE keeps public roots while adding the company CAs.
*/}}
{{- define "hypertask.trustedCa.sources" -}}
{{- $ca := .Values.global.trustedCa -}}
{{- $sources := list -}}
{{- if $ca.existingConfigMap -}}{{- $sources = append $sources (dict "configMap" $ca.existingConfigMap "key" $ca.key) -}}{{- end -}}
{{- range ($ca.sources | default list) -}}{{- $sources = append $sources . -}}{{- end -}}
{{- toJson $sources -}}
{{- end -}}

{{- define "hypertask.trustedCa.enabled" -}}
{{- if fromJsonArray (include "hypertask.trustedCa.sources" .) }}true{{ end -}}
{{- end -}}

{{- define "hypertask.trustedCa.initContainer" -}}
- name: trusted-ca
  image: {{ .image | quote }}
  command: [sh, -c]
  args:
    - |
      set -eu
      { cat /etc/ssl/certs/ca-certificates.crt
        for source in /etc/hyper-ca-sources/*/ca.crt; do echo; cat "$source"; done
      } > /etc/hyper-ca/ca-bundle.crt
  securityContext:
    {{- .securityContext | nindent 4 }}
  resources:
    requests: {cpu: 10m, memory: 16Mi}
    limits: {cpu: 100m, memory: 64Mi}
  volumeMounts:
    - {name: trusted-ca, mountPath: /etc/hyper-ca}
    {{- range $index, $source := fromJsonArray (include "hypertask.trustedCa.sources" .root) }}
    - {name: trusted-ca-{{ $index }}, mountPath: /etc/hyper-ca-sources/{{ $index }}, readOnly: true}
    {{- end }}
{{- end -}}

{{- define "hypertask.trustedCa.mount" -}}
- {name: trusted-ca, mountPath: /etc/hyper-ca, readOnly: true}
{{- end -}}

{{- define "hypertask.trustedCa.volumes" -}}
- name: trusted-ca
  emptyDir: {sizeLimit: 4Mi}
{{- range $index, $source := fromJsonArray (include "hypertask.trustedCa.sources" .) }}
- name: trusted-ca-{{ $index }}
  {{- if $source.secret }}
  secret:
    secretName: {{ $source.secret }}
  {{- else }}
  configMap:
    name: {{ required "Each global.trustedCa.sources entry needs configMap or secret" $source.configMap }}
  {{- end }}
    items: [{key: {{ required "Each global.trustedCa.sources entry needs key" $source.key }}, path: ca.crt}]
{{- end }}
{{- end -}}
