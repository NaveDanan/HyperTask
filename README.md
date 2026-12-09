# HyperTask

HyperTask is a self-hostable productivity workspace developed by NaveDanan. Its desktop client uses Electron and React with a Rust core.

## Development

See the [Electron development guide](frontend/hypertask_electron/README.md) for setup and commands. The [status](frontend/hypertask_electron/docs/STATUS.md) describes the implemented features and remaining placeholders.

## License and attribution

HyperTask is derived from [Hypertask](https://github.com/Hypertask-IO/Hypertask) and retains its contributors' copyright notices and [GNU Affero General Public License v3](LICENSE). Individual dependencies and assets may have their own licenses.

## GitLab automatic releases

A push or merge to `main` runs `.gitlab-ci.yml` on an Ubuntu shell runner tagged
`ubuntu`. The runner needs Python 3, network access to the GitLab API, and trust
for the GitLab server's TLS certificate. Register and enable a runner for this
project; if its tag differs, update the job tag or the runner configuration.

The job creates a GitLab release and tag pointing to the pipeline's exact commit.
Versions are `v0.13.<CI_PIPELINE_IID>`: the pipeline number is unique within the
GitLab project, so numbers can have gaps. This starts a new `0.13` series after
the existing `v0.12.1` tag. A retry of the same job accepts an existing release
only if it points to the same commit; an unrelated existing tag or release makes
the job fail. The job token needs permission to create releases and tags, including
any protected-tag rules. No additional token is configured in the repository.

This creates GitLab release metadata and source archives; it does not build or
attach desktop installers, update the application version, or deploy the app.
A push containing multiple commits creates one release for the resulting pipeline.
