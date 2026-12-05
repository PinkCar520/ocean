#!/usr/bin/env python3
"""Install a trusted Ocean CLI release archive without modifying shell configuration.

Python 3.12+ and Node 24 are required. Supply a SHA-256 digest obtained through
a trusted release channel; a checksum is not a publisher signature.
"""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile

DIGEST = re.compile(r'^[a-f0-9]{64}$')
COMMAND = '../lib/ocean/current/dist/index.js'

def digest(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()

def directory(path):
    path.mkdir(mode=0o700, exist_ok=True)
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o022:
        raise ValueError('Unsafe installation directory: ' + str(path))

def replace_link(path, target):
    with tempfile.TemporaryDirectory(prefix='.switch-', dir=path.parent) as tmp:
        link = Path(tmp) / 'link'
        link.symlink_to(target)
        os.replace(link, path)

def existing_link(path, expected):
    if not os.path.lexists(path):
        return False
    if not path.is_symlink() or not expected(os.readlink(path)):
        raise ValueError('Refusing to replace unmanaged path: ' + str(path))
    return True

def verify_release(path):
    metadata = json.loads((path / 'ocean-release.json').read_text())
    manifest = json.loads((path / 'package.json').read_text())
    arch = {'x86_64': 'x64', 'aarch64': 'arm64', 'arm64': 'arm64'}.get(platform.machine())
    expected_os = {'Linux': 'linux', 'Darwin': 'darwin'}.get(platform.system())
    if not arch or not expected_os or metadata.get('platform') != expected_os or metadata.get('arch') != arch:
        raise ValueError('Release platform/architecture mismatch')
    if metadata.get('nodeMajor') != 24 or not re.fullmatch(r'[a-f0-9]{40}', metadata.get('revision', '')):
        raise ValueError('Invalid release metadata')
    if manifest.get('name') != '@ocean/cli' or manifest.get('version') != metadata.get('version') or manifest.get('bin', {}).get('ocean') != './dist/index.js':
        raise ValueError('Invalid release manifest')
    entry = path / 'dist/index.js'
    if not entry.is_file() or entry.is_symlink():
        raise ValueError('Missing release executable')
    node = subprocess.check_output(['node', '--version'], text=True, timeout=10).strip()
    if not node.startswith('v24.'):
        raise ValueError('Node 24 is required for this release')
    with tempfile.TemporaryDirectory(prefix='ocean-install-probe-') as tmp:
        env = {'PATH': os.environ['PATH'], 'HOME': tmp, 'USERPROFILE': tmp, 'NO_COLOR': '1'}
        result = subprocess.check_output(['node', str(entry), '--version'], cwd=tmp, env=env, text=True, timeout=15).strip()
        if result != metadata['version']:
            raise ValueError('Executable version mismatch')

def safe_extract(archive, dest):
    with tarfile.open(archive, 'r:gz') as tar:
        count, total = 0, 0
        def validate(member, target):
            nonlocal count, total
            count += 1
            total += member.size
            if count > 100000 or total > 1024 ** 3:
                raise ValueError('Archive exceeds extraction limits')
            if not (member.isfile() or member.isdir() or member.issym() or member.islnk()):
                raise ValueError('Unsupported archive entry')
            return tarfile.data_filter(member, target)
        tar.extractall(dest, filter=validate)
    for root, dirs, files in os.walk(dest, followlinks=False):
        for name in dirs + files:
            item = Path(root) / name
            if item.is_symlink() and not item.resolve(strict=True).is_relative_to(dest):
                raise ValueError('External dependency symlink')

def manage(args):
    prefix = Path(args.prefix).expanduser().absolute()
    # An installation prefix must be user-owned and cannot be a symlink.
    prefix.mkdir(parents=True, exist_ok=True, mode=0o700)
    directory(prefix)
    if prefix.resolve() != prefix:
        raise ValueError('Installation prefix must be canonical; no symlinked ancestors')
    lib = prefix / 'lib'
    directory(lib)
    store = lib / 'ocean'
    directory(store)
    versions = store / 'versions'
    directory(versions)
    bin_dir = prefix / 'bin'
    directory(bin_dir)
    current = store / 'current'
    command = bin_dir / 'ocean'
    lock_path = store / '.install.lock'
    fd = os.open(lock_path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'r+') as lock:
        info = os.fstat(lock.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077 or info.st_nlink != 1:
            raise ValueError('Unsafe installation lock')
        fcntl.flock(lock, fcntl.LOCK_EX)
        current_exists = existing_link(current, lambda t: bool(re.fullmatch(r'versions/[a-f0-9]{64}', t)))
        command_exists = existing_link(command, lambda t: t == COMMAND)
        if args.action == 'uninstall':
            if command_exists:
                command.unlink()
            if current_exists:
                current.unlink()
            for item in versions.iterdir():
                if DIGEST.fullmatch(item.name) and item.is_dir() and not item.is_symlink():
                    shutil.rmtree(item)
            return
        if not DIGEST.fullmatch(args.sha256):
            raise ValueError('Supply a lowercase SHA-256 digest')
        target = versions / args.sha256
        if args.action == 'install':
            with tempfile.TemporaryDirectory(prefix='.stage-', dir=store) as tmp:
                stage = Path(tmp)
                archive = stage / 'archive.tar.gz'
                shutil.copyfile(args.archive, archive)
                if digest(archive) != args.sha256:
                    raise ValueError('Archive SHA-256 mismatch')
                extracted = stage / 'release'
                extracted.mkdir()
                safe_extract(archive, extracted)
                verify_release(extracted)
                if not os.path.lexists(target):
                    os.rename(extracted, target)
        if not target.is_dir() or target.is_symlink():
            raise ValueError('Requested release is not installed')
        verify_release(target)
        # An invalid candidate cannot change the active version. The command
        # symlink remains fixed while the active version switches atomically.
        if not command_exists:
            replace_link(command, COMMAND)
        replace_link(current, 'versions/' + args.sha256)
        print(command)

def main():
    if sys.version_info < (3, 12) or os.name != 'posix':
        raise SystemExit('Requires Python 3.12+ on Linux or macOS')
    parser = argparse.ArgumentParser()
    parser.add_argument('--prefix', default='~/.local/ocean')
    sub = parser.add_subparsers(dest='action', required=True)
    install = sub.add_parser('install')
    install.add_argument('archive')
    install.add_argument('sha256')
    rollback = sub.add_parser('rollback')
    rollback.add_argument('sha256')
    sub.add_parser('uninstall')
    args = parser.parse_args()
    try:
        manage(args)
    except (OSError, ValueError, subprocess.SubprocessError, tarfile.TarError) as exc:
        parser.exit(1, str(exc) + '\n')

if __name__ == '__main__':
    main()
