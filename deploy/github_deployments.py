"""GitHub App authentication and narrowly scoped Deployments REST client."""
import base64
import json
import re
import subprocess
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, build_opener, HTTPRedirectHandler, ProxyHandler

from release_protocol import REPOSITORY, REVISION

API = "https://api.github.com"
REPO = "/repos/" + REPOSITORY
TASK = "ocean-production-reporter"
ENVIRONMENT = "production"
MAX_BODY = 4 * 1024 * 1024

class ApiError(RuntimeError):
    def __init__(self, status=0):
        self.status = status
        super().__init__("GitHub API request failed: HTTP " + str(status))

class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

def b64(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=")

def jwt(app_id, key, now=None):
    now = int(time.time()) if now is None else int(now)
    if not isinstance(app_id, str) or not re.fullmatch(r"[A-Za-z0-9._-]+", app_id):
        raise ValueError("invalid app identifier")
    header = b64(b'{"alg":"RS256","typ":"JWT"}')
    claims = b64(json.dumps({"iat": now - 60, "exp": now + 540, "iss": app_id}).encode())
    message = header + b"." + claims
    result = subprocess.run(["openssl", "dgst", "-sha256", "-sign", str(key)],
                            input=message, capture_output=True, timeout=10,
                            env={"PATH": "/usr/bin:/bin"})
    if result.returncode != 0:
        raise RuntimeError("GitHub App JWT signing failed")
    return (message + b"." + b64(result.stdout)).decode("ascii")

def request(method, path, token, body=None):
    if not path.startswith(REPO + "/deployments") and not re.fullmatch(r"/app/installations/[0-9]+/access_tokens", path):
        raise ValueError("unapproved GitHub API endpoint")
    if not isinstance(token, str) or not re.fullmatch(r"[A-Za-z0-9._~+/-]+=*", token):
        raise ValueError("invalid bearer credential")
    payload = None if body is None else json.dumps(body).encode()
    req = Request(API + path, data=payload, method=method, headers={
        "Authorization": "Bearer " + token,
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
        "User-Agent": "Ocean-Deployment-Reporter",
    })
    # Never follow redirects or inherited proxy settings, and never log response bodies.
    try:
        with build_opener(ProxyHandler({}), NoRedirect()).open(req, timeout=15) as response:
            raw = response.read(MAX_BODY + 1)
            if len(raw) > MAX_BODY:
                raise ApiError()
            return json.loads(raw)
    except HTTPError as error:
        raise ApiError(error.code) from None
    except (URLError, OSError, ValueError):
        raise ApiError() from None

def installation_token(app_id, installation_id, key):
    if type(installation_id) is not int or installation_id <= 0:
        raise ValueError("invalid installation identifier")
    result = request("POST", f"/app/installations/{installation_id}/access_tokens",
                     jwt(app_id, key), {"repositories": [REPOSITORY.split("/")[1]],
                                        "permissions": {"deployments": "write"}})
    permissions = result.get("permissions", {})
    if permissions.get("deployments") != "write" or set(permissions) - {"deployments", "metadata"} or permissions.get("metadata", "read") != "read":
        raise RuntimeError("unexpected GitHub App token permissions")
    repositories = result.get("repositories")
    if repositories is not None and {r["full_name"] for r in repositories} != {REPOSITORY}:
        raise RuntimeError("unexpected GitHub App repository scope")
    token = result["token"]
    if not isinstance(token, str) or not re.fullmatch(r"[A-Za-z0-9._~+/-]+=*", token):
        raise RuntimeError("invalid installation token")
    return token

def marker(tag, revision):
    return {"ocean_reporter": 1, "tag": tag, "revision": revision}

def object_id(value):
    if type(value) is not int or value <= 0:
        raise ValueError("invalid GitHub deployment ID")
    return value

class Client:
    def __init__(self, token):
        self.token = token

    def call(self, method, path, body=None):
        return request(method, REPO + path, self.token, body)

    def pages(self, path, **query):
        # Fail closed at the bound; absence is not proven after a truncated list.
        for page in range(1, 11):
            rows = self.call("GET", path + "?" + urlencode(dict(query, per_page=100, page=page)))
            if not isinstance(rows, list) or len(rows) > 100:
                raise RuntimeError("invalid GitHub collection")
            yield from rows
            if len(rows) < 100:
                return
        raise RuntimeError("GitHub deployment lookup exceeded page limit")

    def find(self, tag, revision):
        matches = []
        for row in self.pages("/deployments", sha=revision, environment=ENVIRONMENT, task=TASK):
            payload = row.get("payload")
            if isinstance(payload, str):
                try:
                    payload = json.loads(payload)
                except ValueError:
                    continue
            if (row.get("sha") == revision and row.get("environment") == ENVIRONMENT
                    and row.get("task") == TASK and payload == marker(tag, revision)):
                matches.append(object_id(row["id"]))
        if len(matches) > 1:
            raise RuntimeError("duplicate reporter deployment identity; operator review required")
        return matches[0] if matches else None

    def create(self, tag, revision):
        if not REVISION.fullmatch(revision):
            raise ValueError("invalid deployment revision")
        row = self.call("POST", "/deployments", {
            "ref": revision, "task": TASK, "environment": ENVIRONMENT,
            "auto_merge": False, "required_contexts": [],
            "description": "Ocean production " + tag,
            "payload": marker(tag, revision), "production_environment": True,
            "transient_environment": False,
        })
        if row.get("sha") != revision or row.get("environment") != ENVIRONMENT:
            raise RuntimeError("unexpected deployment response")
        return object_id(row["id"])

    def has_status(self, deployment, state, description):
        return any(row.get("state") == state and row.get("description") == description
                   for row in self.pages(f"/deployments/{object_id(deployment)}/statuses"))

    def set_status(self, deployment, state, description):
        if state not in {"in_progress", "success", "failure", "inactive"}:
            raise ValueError("invalid deployment status")
        row = self.call("POST", f"/deployments/{object_id(deployment)}/statuses", {
            "state": state, "description": description, "environment": ENVIRONMENT,
            "auto_inactive": False,
        })
        if row.get("state") != state or row.get("description") != description:
            raise RuntimeError("unexpected deployment status response")
