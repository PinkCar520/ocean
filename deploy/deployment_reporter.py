#!/usr/bin/env python3
"""Independent, bounded production deployment reporter; never changes containers."""
import fcntl
import json
import os
from pathlib import Path
import stat
import sys

from deployment_outbox import atomic_json, directory, events, read, recover_when_idle
from github_deployments import ApiError, Client, installation_token, object_id
from release_protocol import sequence

ROOT = Path("/opt/ocean")
STATES = {"deploying": "in_progress", "healthy": "success", "failed": "failure", "interrupted": "failure"}

def load_state(path):
    if not path.exists():
        return {"version": 1, "attempts": {}, "active": None}
    state = read(path)
    if state.get("version") != 1:
        raise ValueError("unknown reporter journal version")
    return state

def sync(config, client):
    path = directory(config) / "reporter-state.json"
    state = load_state(path)
    def save():
        atomic_json(path, state)
    for event in events(config):
        tag, revision, phase = event["tag"], event["revision"], event["status"]
        entry = state["attempts"].setdefault(tag, {
            "revision": revision, "id": None, "create_pending": False,
            "done": [], "pending_status": None,
        })
        if entry["revision"] != revision:
            raise ValueError("reporter attempt revision conflict")
        if phase in entry["done"]:
            continue
        if entry["id"] is None:
            found = client.find(tag, revision)
            if found is not None:
                entry["id"] = object_id(found)
                entry["create_pending"] = False
                save()
            else:
                if entry["create_pending"]:
                    raise RuntimeError("uncertain deployment creation; lookup will retry; operator review if absent")
                # Persist intent before a mutating request. If its response is lost,
                # next run searches by payload identity instead of blindly creating.
                entry["create_pending"] = True
                save()
                try:
                    entry["id"] = client.create(tag, revision)
                except ApiError as error:
                    if 400 <= error.status < 500 and error.status not in {408, 409}:
                        entry["create_pending"] = False
                        save()
                    raise
                entry["create_pending"] = False
                save()
        def send(target, status, description):
            intent = {"id": target, "state": status, "description": description}
            if client.has_status(target, status, description):
                if entry["pending_status"] == intent:
                    entry["pending_status"] = None
                    save()
                return
            if entry["pending_status"] not in (None, intent):
                raise RuntimeError("another status request is unresolved")
            if entry["pending_status"] == intent:
                raise RuntimeError("uncertain status creation; lookup will retry; operator review if absent")
            entry["pending_status"] = intent
            save()
            try:
                client.set_status(target, status, description)
            except ApiError as error:
                if 400 <= error.status < 500 and error.status not in {408, 409}:
                    entry["pending_status"] = None
                    save()
                raise
            entry["pending_status"] = None
            save()
        description = f"Ocean {tag} {phase}"
        send(entry["id"], STATES[phase], description)
        if phase == "healthy":
            active = state["active"]
            if active and active != tag:
                if sequence(active) >= sequence(tag):
                    raise RuntimeError("refusing to replace newer active deployment")
                previous = state["attempts"][active]
                send(previous["id"], "inactive", f"Ocean superseded by {tag}")
            state["active"] = tag
        # A failed candidate never inactivates the last verified healthy deployment.
        entry["done"].append(phase)
        save()
        print("Deployment report synchronized: " + tag + " " + phase, flush=True)

def private_file(path):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o077:
        raise RuntimeError("reporter credential file must be root-owned and private")

def main():
    os.umask(0o077)
    if os.geteuid() != 0 or len(sys.argv) != 1:
        raise RuntimeError("reporter requires root and no arguments")
    config = ROOT / "config"
    settings = config / "deployment-reporter.json"
    key = ROOT / "secrets/github-deployment-app.pem"
    private_file(settings)
    private_file(key)
    cfg = read(settings)
    if set(cfg) != {"app_id", "installation_id"}:
        raise ValueError("unexpected reporter settings")
    with (config / "deployment-reporter.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        recover_when_idle(config)
        # Do not mint a token if all events are already confirmed.
        journal = load_state(directory(config) / "reporter-state.json")
        if all(e["status"] in journal["attempts"].get(e["tag"], {}).get("done", [])
               for e in events(config)):
            return
        client = Client(installation_token(cfg["app_id"], cfg["installation_id"], key))
        sync(config, client)

if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print("Deployment reporting failed: " + (str(error) if isinstance(error, ApiError) else type(error).__name__),
              file=sys.stderr)
        sys.exit(1)
