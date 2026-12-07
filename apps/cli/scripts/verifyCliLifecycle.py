"""Check real installer lifecycle on the candidate; second archive is a fixture."""
import hashlib
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile

HERE = Path(__file__).resolve().parent
archive = Path(sys.argv[1]).resolve()

def sha(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()

with tempfile.TemporaryDirectory(prefix='ocean-release-lifecycle-') as tmp:
    root = Path(tmp).resolve()
    home = root / 'home'
    home.mkdir()
    project = root / 'project'
    project.mkdir()
    prefix = root / 'prefix'
    state = home / '.ocean'
    state.mkdir()
    receipt = state / 'preserve.txt'
    receipt.write_text('persistent user data')
    env = {'PATH': os.environ['PATH'], 'HOME': str(home), 'USERPROFILE': str(home), 'NO_COLOR': '1'}
    def run(*args, ok=True):
        result = subprocess.run(args, cwd=project, env=env, text=True, capture_output=True, timeout=120)
        assert (result.returncode == 0) == ok, (args, result.stdout, result.stderr)
        return result.stdout
    def install(*args, ok=True):
        return run(sys.executable, str(HERE / 'installCli.py'), '--prefix', str(prefix), *args, ok=ok)
    command = prefix / 'bin/ocean'
    current = prefix / 'lib/ocean/current'
    first = sha(archive)
    install('install', str(archive), first)
    original = run(str(command), '--version')
    assert 'Usage: ocean' in run(str(command), '--help')
    assert current.readlink() == Path('versions') / first
    install('install', str(archive), '0' * 64, ok=False)
    assert current.readlink() == Path('versions') / first
    install('rollback', '0' * 64, ok=False)
    # A checksum authenticates bytes, not safety: reject traversal even when the supplied digest matches.
    bad = root / 'bad.tar.gz'
    with tarfile.open(bad, 'w:gz') as t:
        import io
        item = tarfile.TarInfo('../outside')
        payload = b'escape'
        item.size = len(payload)
        t.addfile(item, io.BytesIO(payload))
    install('install', str(bad), sha(bad), ok=False)
    assert current.readlink() == Path('versions') / first
    assert run(str(command), '--version') == original
    # A second distinct archive of the same executable tests switching, not
    # compatibility across actual historical releases (none established yet).
    source = root / 'second'
    source.mkdir()
    with tarfile.open(archive) as t:
        t.extractall(source, filter='data')
    (source / 'lifecycle-fixture.txt').write_text('second artifact fixture')
    second = root / 'second.tar.gz'
    with tarfile.open(second, 'w:gz') as t:
        t.add(source, arcname='.')
    second_id = sha(second)
    assert second_id != first
    install('install', str(second), second_id)
    assert current.readlink() == Path('versions') / second_id
    assert (current / 'lifecycle-fixture.txt').is_file()
    assert run(str(command), '--version') == original
    install('rollback', first)
    assert current.readlink() == Path('versions') / first
    assert not (current / 'lifecycle-fixture.txt').exists()
    assert run(str(command), '--version') == original
    install('uninstall')
    assert not os.path.lexists(command) and not os.path.lexists(current)
    assert not list((prefix / 'lib/ocean/versions').iterdir())
    assert receipt.read_text() == 'persistent user data'
    install('uninstall')
    # An unrelated executable must never be overwritten or removed.
    command.write_text('unmanaged')
    install('install', str(archive), first, ok=False)
    install('uninstall', ok=False)
    assert command.read_text() == 'unmanaged'
    print('PASS checksum, install, failed switch, second artifact, rollback, uninstall and preservation')
