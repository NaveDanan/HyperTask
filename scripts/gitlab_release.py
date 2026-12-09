#!/usr/bin/env python3
"""Create a GitLab release for the exact commit that triggered this pipeline."""

import json
import os
import sys
import urllib.error
import urllib.request


def request(url, token, payload=None):
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    headers = {"JOB-TOKEN": token}
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers)
    with urllib.request.urlopen(req, timeout=30) as response:
        return json.load(response)


def main():
    api = os.environ["CI_API_V4_URL"].rstrip("/")
    project = os.environ["CI_PROJECT_ID"]
    sha = os.environ["CI_COMMIT_SHA"]
    pipeline = os.environ["CI_PIPELINE_IID"]
    if not pipeline.isdecimal():
        raise ValueError("CI_PIPELINE_IID must be a number")
    tag = f"v0.13.{pipeline}"
    releases = f"{api}/projects/{project}/releases"
    token = os.environ["CI_JOB_TOKEN"]

    # A retry is safe only when the existing release points to this same commit.
    try:
        existing = request(f"{releases}/{tag}", token)
    except urllib.error.HTTPError as error:
        if error.code != 404:
            raise
    else:
        if existing.get("commit", {}).get("id") != sha:
            raise RuntimeError(f"{tag} already exists for a different commit")
        print(f"Release {tag} already exists for {sha}")
        return

    # GitLab ignores ref if the tag already exists, so check it before creating
    # a release and never publish one for an unrelated commit.
    try:
        existing_tag = request(f"{api}/projects/{project}/repository/tags/{tag}", token)
    except urllib.error.HTTPError as error:
        if error.code != 404:
            raise
    else:
        if existing_tag.get("commit", {}).get("id") != sha:
            raise RuntimeError(f"Tag {tag} already exists for a different commit")

    result = request(releases, token, {
        "name": f"HyperTask {tag}",
        "tag_name": tag,
        "ref": sha,
        "description": f"Automated release for commit {sha}.\n\nPipeline: {os.environ['CI_PIPELINE_URL']}",
    })
    if result.get("commit", {}).get("id") != sha:
        raise RuntimeError(f"Release {tag} does not point to the pipeline commit")
    print(f"Created release {tag} for {sha}")


if __name__ == "__main__":
    try:
        main()
    except (KeyError, ValueError, RuntimeError, urllib.error.URLError) as error:
        print(f"Release failed: {error}", file=sys.stderr)
        sys.exit(1)
