"""Native kernel PTY smoke test; no network, credentials, or model invocation.
Committed UTF-8 input is tested; graphical IME preedit is not simulated.
"""
import errno
import fcntl
import os
import pathlib
import pty
import re
import select
import signal
import struct
import sys
import termios
import time

ROOT = pathlib.Path(__file__).resolve().parents[3]
OUTPUT = pathlib.Path(sys.argv[1]).resolve()
OUTPUT.mkdir(parents=True, exist_ok=True)
CSI = re.compile(rb'\x1b\[[0-?]*[ -/]*[@-~]')

def plain(data):
    return CSI.sub(b'', data).decode('utf-8', errors='replace')

def composer_equals(data, expected, removed):
    # A read may contain several complete Ink repaint frames. Assert the
    # exact current composer row, never an earlier cursor-only frame.
    frame = plain(data).rsplit('Ocean Code', 1)[-1]
    rows = re.findall(r'(?m)^❯[ \t]+([^\r\n]*)\r?\n─+(?:\r?\n|$)', frame)
    return bool(rows) and rows[-1].rstrip() == expected and removed not in rows[-1]

def run(theme, columns):
    pid, fd = pty.fork()
    if pid == 0:
        fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack('HHHH', 40, columns, 0, 0))
        env = {k: v for k, v in os.environ.items() if k in ('PATH', 'HOME', 'USER', 'TMPDIR', 'PNPM_HOME', 'LANG', 'LC_ALL')}
        env.update(TERM='xterm-256color', COLORTERM='truecolor', OCEAN_CLI_THEME=theme, LANG='en_US.UTF-8')
        if theme == 'terminal':
            env['NO_COLOR'] = '1'
        else:
            env['FORCE_COLOR'] = '3'
        os.chdir(ROOT)
        os.execvpe('pnpm', ['pnpm', '--dir', 'apps/cli', 'exec', 'tsx', 'scripts/native-terminal-fixture.tsx'], env)
    trace = bytearray()
    offset = 0
    def wait(predicate, label, seconds=20):
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            if predicate(bytes(trace[offset:])):
                return
            if select.select([fd], [], [], 0.1)[0]:
                try:
                    chunk = os.read(fd, 65536)
                except OSError as error:
                    if error.errno == errno.EIO:
                        raise AssertionError('PTY child exited: ' + plain(trace)) from error
                    raise
                if not chunk:
                    raise AssertionError('PTY child exited: ' + plain(trace))
                trace.extend(chunk)
        raise AssertionError(label + ': ' + plain(trace[-4000:]))
    def send(value):
        nonlocal offset
        offset = len(trace)
        os.write(fd, value)
    try:
        wait(lambda b: 'Ocean Code' in plain(b) and 'Type your query' in plain(b), 'initial render')
        wait(lambda b: b'\x1b[?25l' in b, 'native cursor hidden')
        wait(lambda b: not (termios.tcgetattr(fd)[3] & (termios.ICANON | termios.ECHO)), 'native terminal raw input acquired')
        assert b'\x1b[?25h' not in trace, 'duplicate native cursor visible during editing'
        assert '─' * (columns - 1) in plain(trace), 'terminal width'
        if theme != 'terminal':
            rgb = b'168;61;9' if theme == 'light' else b'237;91;18'
            assert b'\x1b[38;2;' + rgb + b'm' in trace, 'brand truecolor missing'
            assert b'\x1b[48;2;237;91;18m' in trace, 'selection truecolor missing'
        else:
            assert not re.search(rb'\x1b\[(?:38|48);2;', trace), 'unexpected RGB color in NO_COLOR'
        send('你好世界'.encode())
        wait(lambda b: '你好世界' in plain(b), 'committed Chinese input')
        send(b'\x7f')
        wait(lambda b: composer_equals(b, '你好世', '你好世界'), 'Chinese backspace')
        send(b'\r')
        wait(lambda b: 'Accepted: 你好世' in plain(b), 'Chinese submit')
        send('中👨‍👩‍👧‍👦é'.encode())
        wait(lambda b: '中👨‍👩‍👧‍👦é' in plain(b), 'complete grapheme input')
        send(b'\x1b[D')
        time.sleep(0.12)
        send(b'\x7f')
        wait(lambda b: composer_equals(b, '中é', '👨‍👩‍👧‍👦'), 'whole Emoji deletion')
        send(b'X')
        wait(lambda b: '中Xé' in plain(b), 'insertion at grapheme boundary')
        send(b'\x04')
        wait(lambda b: composer_equals(b, '中X', 'é'), 'forward deletion')
        send(b'\r')
        wait(lambda b: 'Accepted: 中X' in plain(b), 'Unicode edit submit')
        send(b'/')
        wait(lambda b: re.search(r'/new\s+Start a new', plain(b)), 'command menu')
        menu = bytes(trace[offset:])
        assert '/sessions' not in plain(menu), 'reference six-row window'
        assert 'Showing 1-10' not in plain(menu), 'legacy count row'
        assert re.search(r'❯ /help\s+Show', plain(menu)), 'selected command pointer'
        if theme != 'terminal':
            # The cursor can still use the brand fill; the command row cannot.
            selected_row = next(line for line in menu.split(b'\n') if re.search(r'❯ /help\s+Show', plain(line)))
            assert not re.search(rb'\x1b\[(?:48;[25];[0-9;]+|4[0-7]|10[0-7])m', selected_row), 'unexpected command selection background'
            accent = b'168;61;9' if theme == 'light' else b'237;91;18'
            assert b'\x1b[38;2;' + accent + b'm' in selected_row, 'Ocean accent foreground'
            assert re.search(rb'\x1b\[1m(?:\x1b\[[0-9;]+m)*/help', selected_row), 'selected command bold'
        send(b'\x1b[B')
        wait(lambda b: re.search(r'❯ /login\s+Sign in', plain(b)), 'command selection')
        send(b'\r')
        wait(lambda b: 'Accepted: /login' in plain(b), 'command submit')
        assert b'\x1b[?25h' not in trace, 'native cursor must stay hidden throughout active input'
        print(f'PASS {theme} {columns} columns', flush=True)
    finally:
        (OUTPUT / f'{theme}-{columns}.ansi').write_bytes(trace)
        (OUTPUT / f'{theme}-{columns}.txt').write_text(plain(trace), encoding='utf-8')
        try:
            os.kill(pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        os.close(fd)
        os.waitpid(pid, 0)

for theme in ('light', 'dark', 'terminal'):
    for columns in (40, 80, 120):
        run(theme, columns)
print('Native PTY matrix: 9/9 passed')
