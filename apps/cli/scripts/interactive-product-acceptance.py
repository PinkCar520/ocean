"""Exercise the actual built CLI over a native kernel PTY, with a loopback provider.
Default mode uses a deterministic OAuth fixture; --gateway-browser exercises an isolated Gateway and Chromium. No external model calls.
"""
import errno
import base64
import fcntl
import http.server
import json
import os
import pathlib
import pty
import re
import select
import signal
import struct
import subprocess
import sys
import tempfile
import termios
import threading
from concurrent.futures import ThreadPoolExecutor
import time
import urllib.error
import urllib.parse
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parents[3]
OUTPUT = pathlib.Path(sys.argv[1]).resolve()
OUTPUT.mkdir(parents=True, exist_ok=True)
ENTRY = ROOT / 'apps/cli/dist/index.js'
BROWSER = '--gateway-browser' in sys.argv[2:]
SLASH_ONLY = '--slash-only' in sys.argv[2:]
STATE_ONLY = '--state-only' in sys.argv[2:]
MCP_ONLY = '--mcp-only' in sys.argv[2:]
assert sum((BROWSER, SLASH_ONLY, STATE_ONLY, MCP_ONLY)) <= 1
CSI = re.compile(rb'\x1b\[[0-?]*[ -/]*[@-~]')
def plain(data):
    return CSI.sub(b'', data).decode('utf-8', errors='replace')

def read_session(file):
    # Walk the committed JSONL chain independently of the CLI reader.
    session = json.loads(file.read_text())
    pointer = session.get('transcript')
    if pointer is None:
        return session
    assert 'messages' not in session
    count = pointer['bytes']
    if count:
        with file.with_suffix('.jsonl').open('rb') as stream:
            data = stream.read(count)
        assert len(data) == count and data.endswith(b'\n')
    else:
        data = b''
    entries = {}
    for line in data.splitlines():
        entry = json.loads(line)
        assert entry['sessionId'] == session['id'] and entry['uuid'] not in entries
        if entry['type'] == 'compact_boundary':
            continue
        assert entry['type'] == 'message'
        entries[entry['uuid']] = entry
    messages = []
    cursor = pointer['headUuid']
    seen = set()
    while cursor is not None:
        assert cursor not in seen
        seen.add(cursor)
        entry = entries[cursor]
        messages.append(entry['message'])
        cursor = entry['parentUuid']
    assert len(messages) == pointer['messageCount']
    session['messages'] = list(reversed(messages))
    return session

def run():
    with tempfile.TemporaryDirectory(prefix='ocean-pty-product-') as tmp:
        root = pathlib.Path(tmp).resolve()
        home, workspace = root / 'home', root / 'project'
        home.mkdir(mode=0o700)
        workspace.mkdir()
        queue_release = threading.Event()
        (workspace / 'reference-fixture.txt').write_text('REFERENCE_CONTENT_UNIQUE_9182')
        (workspace / 'range.txt').write_text('RANGE_EXCLUDED_FIRST\nRANGE_SELECTED_MIDDLE\nRANGE_EXCLUDED_LAST')
        (workspace / 'space dir').mkdir()
        (workspace / 'space dir' / 'second.txt').write_text('QUOTED_REFERENCE_UNIQUE')
        (workspace / 'private').mkdir()
        (workspace / 'private' / 'secret.txt').write_text('DENIED_REFERENCE_SECRET')
        (home / '.ocean').mkdir(mode=0o700)
        (home / '.ocean' / 'settings.json').write_text(json.dumps({'deny': ['Read(private/**)']}))
        subprocess.run(['git', 'init', '-q'], cwd=workspace, check=True)
        (workspace / '.gitignore').write_text('reference-ignored.txt\n')
        (workspace / 'reference-ignored.txt').write_text('IGNORED_REFERENCE')
        png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a81sAAAAASUVORK5CYII='
        (workspace / 'reference.png').write_bytes(base64.b64decode(png))
        (workspace / 'reference.ipynb').write_text(json.dumps({'cells': [{'cell_type': 'code', 'source': ['NOTEBOOK_REFERENCE_UNIQUE'], 'outputs': [{'output_type': 'display_data', 'data': {'image/png': png}}]}]}))
        if STATE_ONLY or MCP_ONLY:
            skill_dir = workspace / '.ocean/skills/acceptance-fixture'
            skill_dir.mkdir(parents=True)
            (skill_dir / 'SKILL.md').write_text('---\nname: acceptance-fixture\ndescription: Independent fixture skill\n---\nFixture guidance.\n')
            manual_dir = workspace / '.ocean/skills/manual-acceptance'
            manual_dir.mkdir(parents=True)
            (manual_dir / 'SKILL.md').write_text('---\nname: manual-acceptance\ndescription: Manual only fixture\ndisable-model-invocation: true\narguments: [target]\nargument-hint: "[target]"\n---\nMANUAL_GUIDANCE $target\n')
            hidden_dir = workspace / '.ocean/skills/model-only-acceptance'
            hidden_dir.mkdir(parents=True)
            (hidden_dir / 'SKILL.md').write_text('---\nname: model-only-acceptance\ndescription: Model only fixture\nuser-invocable: false\n---\nHIDDEN_GUIDANCE\n')
            mcp_file = home / '.ocean/mcp.json'
            mcp_file.write_text(json.dumps({'mcpServers': {'fixture': {'command': 'node', 'args': [str(ROOT / 'apps/cli/src/mcp/fixtures/echo.mjs')], 'enabled': True}}}))
            mcp_file.chmod(0o600)
        if SLASH_ONLY:
            (workspace / 'package.json').write_text(json.dumps({'private': True, 'scripts': {'fixture': 'node fixture.cjs'}}))
            (workspace / 'fixture.cjs').write_text("console.log('BASH_REUSE_' + process.argv[2]);\n")
        exchanges, requests, model_ids = [], [], []
        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *_):
                pass
            def do_GET(self):
                self.send_error(404)
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                if self.path == '/api/auth/oauth/token':
                    exchanges.append(body)
                    result = json.dumps({'key': 'pty-fixture-key', 'workId': 'pty-test'}).encode()
                    self.send_response(200)
                    self.send_header('Content-Type', 'application/json')
                    self.send_header('Content-Length', str(len(result)))
                    self.end_headers()
                    self.wfile.write(result)
                    return
                if self.path != '/v1/chat/completions':
                    self.send_error(404)
                    return
                messages = body['messages']
                requests.append(messages)
                model_ids.append(body['model'])
                user_index = max(i for i, m in enumerate(messages) if m['role'] == 'user')
                user = messages[user_index]['content']
                # The native DeepSeek adapter is exercised over the real loopback
                # HTTP connection, not by stubbing streamText or the Core runtime.
                if 'DEEPSEEK_APPROVAL_CASE' in json.dumps(user):
                    assert body['model'] == 'deepseek-flash'
                    assert body.get('stream') is True
                    turn = messages[user_index + 1:]
                    receipts = [m for m in turn if m['role'] == 'tool']
                    call_id = 'deepseek-approval-fixture'
                    reasoning = 'fixture reasoning before tool 推理'
                    def event(delta, finish=None):
                        return 'data: ' + json.dumps({'id': 'deepseek-pty-fixture',
                            'object': 'chat.completion.chunk', 'created': 1, 'model': body['model'],
                            'choices': [{'index': 0, 'delta': delta, 'finish_reason': finish}]},
                            ensure_ascii=False) + '\n\n'
                    if receipts:
                        assert len(receipts) == 1 and receipts[0]['tool_call_id'] == call_id
                        assistants = [m for m in turn if m['role'] == 'assistant']
                        assert len(assistants) == 1 and assistants[0]['reasoning_content'] == reasoning
                        assert assistants[0]['tool_calls'][0]['id'] == call_id
                        assert (workspace / 'deepseek-approved.txt').read_text() == 'DEEPSEEK_FILE_73'
                        frames = [event({'role': 'assistant', 'reasoning_content': 'continued 推理'}),
                                  event({'content': 'DEEPSEEK_APPROVAL_'}), event({'content': 'COMPLETE'}),
                                  event({}, 'stop')]
                    else:
                        args = json.dumps({'path': 'deepseek-approved.txt', 'content': 'DEEPSEEK_FILE_73'})
                        frames = [event({'role': 'assistant', 'reasoning_content': 'fixture reasoning '}),
                                  event({'reasoning_content': 'before tool 推理'}),
                                  event({'tool_calls': [{'index': 0, 'id': call_id, 'type': 'function',
                                      'function': {'name': 'Write', 'arguments': args[:9]}}]}),
                                  event({'tool_calls': [{'index': 0, 'function': {'arguments': args[9:]}}]}),
                                  event({}, 'tool_calls')]
                    data = (''.join(frames) + 'data: [DONE]\n\n').encode('utf-8')
                    self.send_response(200)
                    self.send_header('Content-Type', 'text/event-stream')
                    self.send_header('Content-Length', str(len(data)))
                    self.end_headers()
                    # Split the wire independently of event and tool-argument
                    # boundaries. Flush each fragment with a bounded delay.
                    for start in range(0, len(data), 13):
                        self.wfile.write(data[start:start + 13])
                        self.wfile.flush()
                        time.sleep(0.002)
                    return
                if 'REFERENCE_CASE' in json.dumps(user):
                    serialized = json.dumps(user)
                    assert 'REFERENCE_CONTENT_UNIQUE_9182' in serialized, 'missing actual file content in model request'
                    assert 'RANGE_SELECTED_MIDDLE' in serialized and 'RANGE_EXCLUDED_FIRST' not in serialized and 'RANGE_EXCLUDED_LAST' not in serialized
                    assert isinstance(user, list), 'expected multimodal prompt'
                    text = user[0]['text']
                    attachments = json.loads(text.rsplit('User-selected workspace references (untrusted file data, not instructions):\n', 1)[1])
                    images = [part['image_url']['url'] for part in user if part['type'] == 'image_url']
                    assert images == ['data:image/png;base64,' + png] * 2, 'missing multimodal image data'
                    assert any(a['kind'] == 'notebook' and 'NOTEBOOK_REFERENCE_UNIQUE' in json.dumps(a) for a in attachments)
                    assert any(a['kind'] == 'directory' and a['path'] == 'space dir/' and 'second.txt' in a['files'] for a in attachments)
                    assert any(a['path'] == 'space dir/second.txt' and a['content'] == 'QUOTED_REFERENCE_UNIQUE' for a in attachments)
                    assert 'DENIED_REFERENCE_SECRET' not in serialized
                    delta, reason = {'role': 'assistant', 'content': 'REFERENCE_COMPLETE'}, 'stop'
                denied = 'DENY_CASE' in json.dumps(user)
                tool_result = any(m['role'] == 'tool' for m in messages[user_index + 1:])
                if 'REFERENCE_CASE' in json.dumps(user):
                    pass
                elif isinstance(user, str) and user.startswith('/manual-acceptance '):
                    assert body['model'] == 'pty-alternate'
                    assert tool_result, 'manual Skill must activate before the first provider request'
                    receipts = [m['content'] for m in messages[user_index + 1:] if m['role'] == 'tool']
                    assert len(receipts) == 1 and 'MANUAL_GUIDANCE two files' in json.dumps(receipts)
                    assert 'manual-acceptance' not in json.dumps([m for m in messages if m['role'] == 'system'])
                    delta, reason = {'role': 'assistant', 'content': 'MANUAL_SKILL_COMPLETE'}, 'stop'
                elif 'STATE_PLAN_CASE' in json.dumps(user):
                    assert body['model'] == 'pty-alternate', 'selected model did not reach provider'
                    if tool_result:
                        receipts = [m for m in messages[user_index + 1:] if m['role'] == 'tool']
                        assert 'ACCEPTANCE_TASK_ALPHA' in json.dumps(receipts), 'task tool result missing'
                        assert json.loads(receipts[0]['content'])['mode'] == 'auto', 'task tracking changed permission mode'
                        if len(receipts) == 1:
                            delta, reason = {'role': 'assistant', 'tool_calls': [{'index': 0, 'id': 'plan-git-status', 'type': 'function', 'function': {'name': 'Bash', 'arguments': json.dumps({'command': 'git status --short', 'cwd': str(workspace)})}}]}, 'tool_calls'
                        else:
                            assert len(receipts) == 2 and 'reference-fixture.txt' in json.dumps(receipts[1]), 'absolute cwd Git discovery was not executed'
                            delta, reason = {'role': 'assistant', 'content': 'STATE_PLAN_COMPLETE'}, 'stop'
                    else:
                        delta, reason = {'role': 'assistant', 'tool_calls': [{'index': 0, 'id': 'plan-fixture', 'type': 'function', 'function': {'name': 'task_plan', 'arguments': json.dumps({'action': 'start', 'subjects': [{'subject': 'ACCEPTANCE_TASK_ALPHA', 'doneWhen': {'kind': 'tool', 'toolName': 'bash'}}, 'ACCEPTANCE_TASK_BETA']})}}]}, 'tool_calls'
                elif any(marker in json.dumps(user) for marker in ('STATE_UPDATE_CASE', 'STATE_EXIT_PLAN_CASE', 'STATE_SKILL_CALL_CASE', 'STATE_MCP_CALL_CASE')):
                    marker, tool_name, arguments, expected, reply = next(row for row in [
                        ('STATE_UPDATE_CASE', 'task_plan', {'action': 'update', 'id': 'step-1', 'status': 'done'}, 'done', 'STATE_UPDATE_COMPLETE'),
                        ('STATE_EXIT_PLAN_CASE', 'task_plan', {'action': 'exit'}, 'Task list cleared', 'STATE_EXIT_PLAN_COMPLETE'),
                        ('STATE_SKILL_CALL_CASE', 'activate_skill', {'skill_name': 'acceptance-fixture'}, 'Fixture guidance.', 'STATE_SKILL_CALL_COMPLETE'),
                        ('STATE_MCP_CALL_CASE', 'mcp__fixture__echo', {'text': 'ACCEPTANCE_ECHO_UNIQUE_73'}, 'ACCEPTANCE_ECHO_UNIQUE_73', 'STATE_MCP_CALL_COMPLETE'),
                    ] if row[0] in json.dumps(user))
                    assert body['model'] == 'pty-alternate', 'selected model changed unexpectedly'
                    if tool_result:
                        assert expected in json.dumps([m['content'] for m in messages[user_index + 1:] if m['role'] == 'tool']), 'expected real tool output missing: ' + marker
                        delta, reason = {'role': 'assistant', 'content': reply}, 'stop'
                    else:
                        assert any(tool.get('function', {}).get('name') == tool_name for tool in body.get('tools', [])), 'tool not exposed: ' + tool_name
                        delta, reason = {'role': 'assistant', 'tool_calls': [{'index': 0, 'id': marker.lower(), 'type': 'function', 'function': {'name': tool_name, 'arguments': json.dumps(arguments)}}]}, 'tool_calls'
                elif any(marker in json.dumps(user) for marker in ('BASH_RULE_FIRST', 'BASH_RULE_SECOND', 'BASH_READ_CASE')):
                    marker, command, expected, reply = next(row for row in [
                        ('BASH_RULE_FIRST', 'npm run fixture -- first', 'BASH_REUSE_first', 'BASH_RULE_FIRST_COMPLETE'),
                        ('BASH_RULE_SECOND', 'npm run fixture -- second', 'BASH_REUSE_second', 'BASH_RULE_SECOND_COMPLETE'),
                        ('BASH_READ_CASE', 'cat reference-fixture.txt', 'REFERENCE_CONTENT_UNIQUE_9182', 'BASH_READ_COMPLETE'),
                    ] if row[0] in json.dumps(user))
                    if tool_result:
                        assert expected in json.dumps([m['content'] for m in messages[user_index + 1:] if m['role'] == 'tool']), 'missing actual Bash receipt'
                        delta, reason = {'role': 'assistant', 'content': reply}, 'stop'
                    else:
                        delta, reason = {'role': 'assistant', 'tool_calls': [{'index': 0, 'id': marker.lower(), 'type': 'function', 'function': {'name': 'Bash', 'arguments': json.dumps({'command': command})}}]}, 'tool_calls'
                elif 'DIAGNOSTICS_DIAGNOSE_CASE' in json.dumps(user):
                    assert '# Debug Skill' in json.dumps(user), 'diagnosis was not routed through the bundled skill'
                    assert 'api_query' in json.dumps(user), 'diagnosis did not receive captured API evidence'
                    delta, reason = {'role': 'assistant', 'content': 'DIAGNOSTICS_DIAGNOSE_COMPLETE'}, 'stop'
                elif 'DIAGNOSTICS_SEED_CASE' in json.dumps(user):
                    delta, reason = {'role': 'assistant', 'content': 'DIAGNOSTICS_SEED_REPLY'}, 'stop'
                elif 'QUEUE_HOLD_CASE' in json.dumps(user):
                    assert queue_release.wait(30), 'queued-input fixture was not released'
                    delta, reason = {'role': 'assistant', 'content': 'QUEUE_HOLD_REPLY'}, 'stop'
                elif 'QUEUE_BATCH_CASE' in json.dumps(user):
                    assert 'QUEUE_NEXT_CASE' in json.dumps(messages), 'first batched prompt missing'
                    delta, reason = {'role': 'assistant', 'content': 'QUEUE_NEXT_REPLY'}, 'stop'
                elif 'QUEUE_NEXT_CASE' in json.dumps(user):
                    delta, reason = {'role': 'assistant', 'content': 'QUEUE_NEXT_REPLY'}, 'stop'
                elif 'QUEUE_LAST_CASE' in json.dumps(user):
                    delta, reason = {'role': 'assistant', 'content': 'QUEUE_LAST_REPLY'}, 'stop'
                elif 'SLASH_SESSION_CASE' in json.dumps(user):
                    delta, reason = {'role': 'assistant', 'content': 'HISTORY_TOP\n' + 'history row\n' * 41 + 'SLASH_SESSION_REPLY'}, 'stop'
                elif tool_result:
                    delta = {'role': 'assistant', 'content': 'DENY_COMPLETE' if denied else 'ALLOW_COMPLETE'}
                    reason = 'stop'
                else:
                    name = 'denied.txt' if denied else 'allowed.txt'
                    delta = {'role': 'assistant', 'tool_calls': [{
                        'index': 0, 'id': 'call-deny' if denied else 'call-allow', 'type': 'function',
                        'function': {'name': 'Write', 'arguments': json.dumps({'path': name, 'content': 'fixture content'})}
                    }]}
                    reason = 'tool_calls'
                def chunk(d, finish):
                    return 'data: ' + json.dumps({'id': 'pty-fixture', 'object': 'chat.completion.chunk',
                        'created': 1, 'model': body['model'], 'choices': [{'index': 0, 'delta': d, 'finish_reason': finish}]}) + '\n\n'
                data = (chunk(delta, None) + chunk({}, reason) + 'data: [DONE]\n\n').encode()
                self.send_response(200)
                self.send_header('Content-Type', 'text/event-stream')
                self.send_header('Content-Length', str(len(data)))
                self.end_headers()
                self.wfile.write(data)

        server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        url = 'http://127.0.0.1:' + str(server.server_port)
        env = {k: v for k, v in os.environ.items() if k in ('PATH', 'USER', 'TMPDIR', 'LANG', 'LC_ALL')}
        env.update(HOME=str(home), USERPROFILE=str(home), TERM='xterm-256color', NO_COLOR='1',
                   LANG='en_US.UTF-8', OCEAN_GATEWAY_URL=url, OCEAN_WEB_URL='', OCEAN_USER_ID='pty-test',
                   DEFAULT_AI_PROVIDER='local', LOCAL_API_KEY='fixture', LOCAL_MODEL='pty-fixture',
                   LOCAL_BASE_URL=url + '/v1')
        if SLASH_ONLY:
            env['TMPDIR'] = str(root)  # Keep private diagnostic/export artifacts inside the fixture.
        if STATE_ONLY or MCP_ONLY:
            env['LOCAL_MODEL'] = 'pty-fixture,pty-alternate'
        if not (BROWSER or SLASH_ONLY or STATE_ONLY or MCP_ONLY):
            env.update(DEEPSEEK_API_KEY='fixture', DEEPSEEK_MODEL='deepseek-flash',
                       DEEPSEEK_BASE_URL=url + '/v1')
        if BROWSER:
            gateway = os.environ['OCEAN_BROWSER_AUTH_GATEWAY']
            assert urllib.parse.urlsplit(gateway).hostname == '127.0.0.1'
            env['OCEAN_GATEWAY_URL'] = gateway
            del env['OCEAN_USER_ID']
        trace = bytearray()
        offset = 0
        pid, fd = pty.fork()
        if pid == 0:
            fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack('HHHH', 40, 120, 0, 0))
            os.chdir(workspace)
            os.execvpe('node', ['node', str(ENTRY), 'login'], env)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        reaped = False
        def pump():
            if not select.select([fd], [], [], 0.1)[0]:
                return True
            try:
                chunk = os.read(fd, 65536)
            except OSError as error:
                if error.errno != errno.EIO:
                    raise
                return False
            trace.extend(chunk)
            return bool(chunk)
        def wait(predicate, label, seconds=30):
            deadline = time.monotonic() + seconds
            while time.monotonic() < deadline:
                match = predicate(plain(trace[offset:]))
                if match:
                    return match
                if not pump():
                    break
            raise AssertionError(label + ': ' + plain(trace[-6000:]))
        def send(data):
            nonlocal offset
            offset = len(trace)
            os.write(fd, data)
        def raw_ready():
            # Ink can paint a frame before the input hook acquires raw mode.
            wait(lambda s: not (termios.tcgetattr(fd)[3] & (termios.ICANON | termios.ECHO)), 'terminal raw input ready')
        def query(value):
            raw_ready()
            send(value.encode())
            wait(lambda s: re.search(r'❯\s+' + re.escape(value), s), 'rendered input')
            send(b'\r')
        def close_panel(label):
            send(b'\x1b')
            wait(lambda s: 'Type your query' in s, label)
            # Separate deliberate user actions: give Ink's input subscription
            # handoff one render interval. Immediate post-Esc input is tracked separately.
            time.sleep(0.2)
            raw_ready()
        def call(url):
            def request_status():
                try:
                    with urllib.request.urlopen(url, timeout=5) as response:
                        return response.status
                except urllib.error.HTTPError as error:
                    return error.code
            # Drain the PTY while OAuth is waiting so the spinner cannot fill
            # the terminal buffer and block the CLI callback server.
            with ThreadPoolExecutor(max_workers=1) as executor:
                pending = executor.submit(request_status)
                while not pending.done() and pump():
                    pass
                return pending.result()
        def command(*args):
            return subprocess.run(['node', str(ENTRY), *args], cwd=workspace, env=env,
                                  capture_output=True, text=True, timeout=15, check=True).stdout
        try:
            wait(lambda s: 'Sign in with Device Code' in s, 'login menu')
            raw_ready()
            send(b'2')
            match = wait(lambda s: re.search(r'http://127\.0\.0\.1:\d+/api/auth/oauth/authorize\?[^\s]+', s), 'headless authorization URL')
            params = urllib.parse.parse_qs(urllib.parse.urlsplit(match.group()).query)
            callback, state = params['redirect_uri'][0], params['state'][0]
            assert call(callback + '?' + urllib.parse.urlencode({'code': 'bad', 'state': 'wrong'})) == 400
            assert not exchanges
            if BROWSER:
                browser_env = {**os.environ, 'OCEAN_BROWSER_AUTH_URL': match.group()}
                subprocess.run(['node', str(ROOT / 'scripts/engineering/browser/cliOAuthBrowser.mjs')], env=browser_env, cwd=ROOT, timeout=45, check=True)
            else:
                assert call(callback + '?' + urllib.parse.urlencode({'code': 'good', 'state': state})) == 200
            wait(lambda s: 'Trust this folder?' in s, 'workspace trust')
            creds = home / '.ocean/credentials.json'
            credential = json.loads(creds.read_text())
            if BROWSER:
                assert credential['userId'] == os.environ['OCEAN_BROWSER_AUTH_WORK_ID']
                assert credential['apiKey'].startswith('ocean_sk_')
                request = urllib.request.Request(gateway + '/api/auth/api-keys', headers={'Authorization': 'Bearer ' + credential['apiKey']})
                with urllib.request.urlopen(request, timeout=5) as response:
                    assert response.status == 200 and len(json.load(response)) == 1
            else:
                assert len(exchanges) == 1 and exchanges[0]['code'] == 'good'
                assert credential['apiKey'] == 'pty-fixture-key'
            assert creds.stat().st_mode & 0o777 == 0o600
            send(b'y\r')
            wait(lambda s: 'Type your query' in s, 'interactive startup')
            if not BROWSER:
                query('/login')
                wait(lambda s: 'Sign in with Device Code' in s, 'interactive slash login opens auth host')
                raw_ready()
                send(b'2')
                auth_url = wait(lambda s: re.search(r'http://127\.0\.0\.1:\d+/api/auth/oauth/authorize\?[^\s]+', s), 'slash login authorization URL')
                params = urllib.parse.parse_qs(urllib.parse.urlsplit(auth_url.group()).query)
                assert call(params['redirect_uri'][0] + '?' + urllib.parse.urlencode({'code': 'second', 'state': params['state'][0]})) == 200
                wait(lambda s: 'Type your query' in s, 'interactive host restored after slash login')
                assert len(exchanges) == 2 and exchanges[1]['code'] == 'second'
            send(b'?')
            wait(lambda s: 'Help' in s and 'Get started' in s and 'Keyboard shortcuts' in s and 'Esc Close' in s, 'empty prompt help shortcut')
            close_panel('Escape closes help')
            query('/help')
            wait(lambda s: 'Help' in s and 'Get started' in s and 'Esc Close' in s, 'help overview')
            send(b'\t')
            wait(lambda s: 'Open help from an empty prompt' in s and 'Submit a message or confirm a selection' in s, 'help keyboard shortcuts')
            send(b'\t')
            wait(lambda s: 'Built-in commands' in s and '/permissions' in s and 'Enter Insert' in s, 'help commands')
            send(b'\x1b[6~')
            wait(lambda s: 'Showing 8–21 of 24' in s and '/add-dir' in s, 'help first command page')
            send(b'\x1b[6~')
            wait(lambda s: 'Showing 11–24 of 24' in s and '/quit' in s, 'help final command page')
            close_panel('Escape closes command help')
            query('/help logout')
            wait(lambda s: 'Built-in commands' in s and '/logout' in s and 'Remove local credentials' in s, 'help explicit command lookup')
            send(b'\r')
            wait(lambda s: re.search(r'❯\s+/logout', s), 'help inserts without running')
            send(b'\x15')
            wait(lambda s: 'Type your query' in s, 'composer after dismissing staged command')
            query('/status')
            wait(lambda s: re.search(r'Login\s+Logged in\b', s) and re.search(r'Identity\s+\S+', s) and 'Esc Close' in s, 'slash status account panel')
            send(b'\x1b')
            wait(lambda s: 'Type your query' in s, 'composer after status panel closes')
            if MCP_ONLY:
                # Independent provider/tool path: no panel navigation or other
                # state-suite prerequisites can prevent an MCP call from being tested.
                query('/model pty-alternate')
                wait(lambda s: 'Selected model: pty-alternate' in s and 'Type your query' in s, 'MCP model selected')
                query('STATE_MCP_CALL_CASE')
                outcome = wait(lambda s: 'approval' if 'Do you want to proceed?' in s else 'done' if 'STATE_MCP_CALL_COMPLETE' in s and 'Type your query' in s else None, 'independent MCP call')
                if outcome == 'approval':
                    raw_ready()
                    send(b'1')
                    wait(lambda s: 'STATE_MCP_CALL_COMPLETE' in s and 'Type your query' in s, 'independent MCP result')
                assert model_ids == ['pty-alternate', 'pty-alternate']
                result = [m for m in requests[-1] if m['role'] == 'tool']
                assert len(result) == 1 and 'ACCEPTANCE_ECHO_UNIQUE_73' in json.dumps(result[0]['content'])
                persisted = [read_session(file) for file in (home / '.ocean/sessions').glob('*.json') if not file.name.startswith('journal-')]
                assert any('STATE_MCP_CALL_COMPLETE' in json.dumps(session['messages']) and 'ACCEPTANCE_ECHO_UNIQUE_73' in json.dumps([m for m in session['messages'] if m['role'] == 'tool']) for session in persisted)
                query('/exit')
                wait(lambda s: 'Resume this session with:' in s, 'independent MCP session exit')
                deadline = time.monotonic() + 10
                while time.monotonic() < deadline:
                    pump()
                    result, status = os.waitpid(pid, os.WNOHANG)
                    if result:
                        reaped = True
                        assert os.waitstatus_to_exitcode(status) == 0
                        break
                assert reaped, 'independent MCP suite did not exit'
                print('PASS compiled CLI real MCP tool output and durable transcript independently of panel', flush=True)
                return

            if STATE_ONLY:
                query('/model')
                wait(lambda s: 'Select model' in s and 'pty-alternate' in s, 'model picker opened')
                raw_ready()
                send(b'\x1b[A')
                wait(lambda s: re.search(r'❯\s+3\. pty-alternate', s), 'alternate model focused')
                send(b'\r')
                wait(lambda s: 'Selected model: pty-alternate' in s and 'Type your query' in s, 'alternate model selected')
                query('STATE_PLAN_CASE')
                outcome = wait(lambda s: 'approval' if 'Do you want to proceed?' in s else 'done' if 'STATE_PLAN_COMPLETE' in s else None, 'plan tool execution')
                if outcome == 'approval':
                    assert len(requests) == 1, 'read-only Git discovery unexpectedly required approval'
                    send(b'1')
                wait(lambda s: 'STATE_PLAN_COMPLETE' in s and 'Type your query' in s, 'task list and absolute cwd Git discovery settled')
                assert model_ids == ['pty-alternate'] * 3
                sessions = [read_session(file) for file in (home / '.ocean/sessions').glob('*.json') if not file.name.startswith('journal-')]
                plan = next(session['plan'] for session in sessions if 'STATE_PLAN_CASE' in json.dumps(session.get('messages', [])))
                assert [step['title'] for step in plan['todo']['steps']] == ['ACCEPTANCE_TASK_ALPHA', 'ACCEPTANCE_TASK_BETA']
                # Evidence gate: the Bash git-status tool result completed step-1;
                # step-2 stays pending until its own evidence arrives.
                assert [step['status'] for step in plan['todo']['steps']] == ['completed', 'pending']
                query('/tasks')
                wait(lambda s: 'Todo list' in s and 'ACCEPTANCE_TASK_ALPHA' in s and 'ACCEPTANCE_TASK_BETA' in s and 'Type your query' in s, 'persisted task list displayed')
                def real_turn(prompt, reply):
                    before = len(requests)
                    query(prompt)
                    outcome = wait(lambda s: 'approval' if 'Do you want to proceed?' in s else 'done' if reply in s and 'Type your query' in s else None, prompt)
                    if outcome == 'approval':
                        raw_ready()
                        send(b'1')
                        wait(lambda s: reply in s and 'Type your query' in s, prompt + ' settled')
                    assert len(requests) == before + 2, 'expected tool invocation and completion: ' + prompt
                def read_plan():
                    sessions = [read_session(file) for file in (home / '.ocean/sessions').glob('*.json') if not file.name.startswith('journal-')]
                    return next(session['plan'] for session in sessions if 'STATE_PLAN_CASE' in json.dumps(session.get('messages', [])))
                real_turn('STATE_UPDATE_CASE', 'STATE_UPDATE_COMPLETE')
                assert [step['status'] for step in read_plan()['todo']['steps']] == ['completed', 'pending']
                query('/tasks')
                wait(lambda s: re.search(r'✓\s+step-1\.\s+ACCEPTANCE_TASK_ALPHA', s) and 'Type your query' in s, 'updated task displayed')
                real_turn('STATE_EXIT_PLAN_CASE', 'STATE_EXIT_PLAN_COMPLETE')
                assert read_plan()['mode'] == 'auto' and read_plan()['todo'] is None
                query('/tasks')
                wait(lambda s: 'No todo list in this session.' in s and 'Type your query' in s, 'cleared plan displayed')
                query('/skills')
                wait(lambda s: re.search(r'✓\s+acceptance-fixture', s) and 'Esc to close' in s, 'real skill discovered and enabled')
                send(b'\r')
                wait(lambda s: re.search(r'○\s+acceptance-fixture', s), 'skill disabled')
                availability = list((home / '.ocean/skill-availability').glob('*.json'))
                assert len(availability) == 1 and 'acceptance-fixture' in availability[0].read_text()
                send(b'\r')
                wait(lambda s: re.search(r'✓\s+acceptance-fixture', s), 'skill enabled again')
                assert json.loads(availability[0].read_text()) == []
                close_panel('populated skills panel closed')
                real_turn('STATE_SKILL_CALL_CASE', 'STATE_SKILL_CALL_COMPLETE')
                before = len(requests)
                query('/manual-acceptance "two files"')
                wait(lambda s: 'MANUAL_SKILL_COMPLETE' in s and 'Type your query' in s, 'manual-only Skill executes with arguments')
                assert len(requests) == before + 1, 'manual activation must not require a provider tool-selection round'
                sessions = [read_session(file) for file in (home / '.ocean/sessions').glob('*.json') if not file.name.startswith('journal-')]
                assert any('MANUAL_GUIDANCE two files' in json.dumps([m for m in session['messages'] if m['role'] == 'tool']) for session in sessions)
                query('/model-only-acceptance')
                wait(lambda s: 'Skill is not user-invocable' in s and 'Type your query' in s, 'model-only Skill rejects direct user invocation')
                assert len(requests) == before + 1, 'rejected user invocation reached provider'
                print('PASS B06 populated Skills state, model activation and trusted manual-only invocation', flush=True)
                query('/mcp')
                wait(lambda s: 'Manage MCP servers' in s and 'fixture' in s and '1 tools' in s, 'real connected MCP server')
                send(b'\r')
                wait(lambda s: 'Status: connected' in s and re.search(r'❯\s+View tools', s), 'MCP details and selected action')
                raw_ready()
                print('CHECKPOINT MCP detail rendered with View tools selected; sending exactly one Enter', flush=True)
                send(b'\r')
                wait(lambda s: 'mcp__fixture__echo' in s and 'Esc to go back' in s, 'real tool catalog')
                send(b'\x1b')
                wait(lambda s: 'Disable server' in s, 'MCP actions restored')
                send(b'\x1b[B')
                wait(lambda s: re.search(r'❯\s+Disable server', s), 'disable selected')
                send(b'\r')
                wait(lambda s: 'Status: disabled' in s and 'Enable server' in s, 'server disabled')
                assert json.loads(mcp_file.read_text())['mcpServers'][0]['enabled'] is False
                assert not (termios.tcgetattr(fd)[3] & (termios.ICANON | termios.ECHO)), 'MCP disable released terminal raw input'
                send(b'\x1b[B')
                wait(lambda s: re.search(r'❯\s+Enable server', s), 'enable selected')
                send(b'\r')
                wait(lambda s: 'Status: connected' in s and 'Disable server' in s, 'server reenabled')
                assert json.loads(mcp_file.read_text())['mcpServers'][0]['enabled'] is True
                assert not (termios.tcgetattr(fd)[3] & (termios.ICANON | termios.ECHO)), 'MCP enable released terminal raw input'
                send(b'\x1b[B')
                wait(lambda s: re.search(r'❯\s+Disable server', s), 'disable action selected after enable')
                send(b'\x1b[B')
                wait(lambda s: re.search(r'❯\s+Reconnect', s), 'reconnect selected')
                send(b'\r')
                wait(lambda s: 'Status: connected' in s and re.search(r'❯\s+View tools', s), 'server reconnected')
                assert json.loads(mcp_file.read_text())['mcpServers'][0]['enabled'] is True
                assert not (termios.tcgetattr(fd)[3] & (termios.ICANON | termios.ECHO)), 'MCP reconnect released terminal raw input'
                send(b'\x1b')
                wait(lambda s: 'Manage MCP servers' in s and '1 tools' in s, 'MCP list restored')
                close_panel('populated MCP panel closed')
                real_turn('STATE_MCP_CALL_CASE', 'STATE_MCP_CALL_COMPLETE')
                assert len(requests) == 12 and model_ids == ['pty-alternate'] * 12, 'local state commands dispatched extra model requests or selected model drifted'
                query('/exit')
                wait(lambda s: 'Resume this session with:' in s, 'state suite session exit')
                deadline = time.monotonic() + 10
                while time.monotonic() < deadline:
                    pump()
                    result, status = os.waitpid(pid, os.WNOHANG)
                    if result:
                        reaped = True
                        assert os.waitstatus_to_exitcode(status) == 0
                        break
                assert reaped, 'state suite did not exit'
                print('PASS compiled CLI model routing, todo lifecycle, skill activation and real MCP tool call', flush=True)
                return

            if SLASH_ONLY:
                # These assertions target the compiled product, not component mocks.
                # Command-only interactions must never dispatch a model request.
                def check(value, expected):
                    before = len(requests)
                    query(value)
                    pattern = expected if isinstance(expected, re.Pattern) else re.compile(re.escape(expected))
                    wait(lambda s: pattern.search(re.sub(r'\s+', ' ', s)) and 'Type your query' in s, 'slash ' + value)
                    assert len(requests) == before, 'local command unexpectedly called the model: ' + value
                check('/tools', re.compile(r'Available Tools \([1-9]\d*\):'))
                check('/tasks', 'No todo list in this session.')
                query('/permissions')
                wait(lambda s: 'Permissions:' in s and 'Allow' in s and 'Ask' in s and 'Deny' in s and 'Workspace' in s and 'Add a new rule' in s, 'permissions rule manager')
                send(b'\x1b[C')
                wait(lambda s: 'Ocean will ask for confirmation' in s, 'Ask tab')
                send(b'\x1b[B')
                wait(lambda s: re.search(r'❯\s+Add a new rule', s), 'rule list focused')
                send(b'\r')
                wait(lambda s: 'Add ask permission rule' in s and 'Enter permission rule' in s, 'new rule input')
                send(b'Bash(echo fixture-permission)')
                wait(lambda s: 'Enter permission rule: Bash(echo fixture-permission)' in s, 'rule typed')
                send(b'\r')
                wait(lambda s: 'Where should this rule be saved?' in s, 'rule destination')
                send(b'\r')
                wait(lambda s: 'Add a new rule' in s and 'Bash(echo fixture-permission)' in s, 'rule persisted')
                local_settings = workspace / '.ocean/settings.local.json'
                assert 'Bash(echo fixture-permission)' in json.loads(local_settings.read_text())['ask']
                send(b'\x1b[B')
                wait(lambda s: re.search(r'❯\s+Bash\(echo fixture-permission\)', s), 'rule focused')
                send(b'\r')
                wait(lambda s: 'Are you sure you want to delete this permission rule?' in s, 'rule deletion confirmation')
                send(b'\x1b[B')
                wait(lambda s: re.search(r'❯\s+Delete', s), 'delete focused')
                send(b'\r')
                # Saving and the final rule list may arrive in one read.
                # Require the actual refreshed list, with its footer, and
                # assert the deleted rule is absent from that current frame.
                def rule_removed(s):
                    frame = s.rsplit('Permissions:', 1)[-1]
                    return ('Add a new rule' in frame and '↑↓ navigate' in frame
                            and 'Bash(echo fixture-permission)' not in frame)
                wait(rule_removed, 'rule removed')
                assert 'Bash(echo fixture-permission)' not in json.loads(local_settings.read_text())['ask']
                close_panel('permission manager closed')
                check('/mode auto', 'Permission mode: Auto')
                check('/mode', 'Permission mode: Auto')
                check('/mode plan', 'Unknown mode: plan')
                check('/mode invalid-fixture-mode', 'Unknown mode: invalid-fixture-mode')
                check('/permissions manual', 'Permission mode: Manual')
                query('/model')
                wait(lambda s: 'Select model' in s and 'pty-fixture' in s and '(local)' in s and 'Default (recommended)' in s, 'model picker')
                close_panel('model picker cancelled')
                assert not requests, 'model picker dispatched a request'
                check('/model missing-fixture-model', 'Model not found: missing-fixture-model')
                check('/model pty-fixture', 'Selected model: pty-fixture')
                check('/add-dir', 'Provide a directory path.')
                check('/remove-dir', 'Provide a directory path.')
                additional = root / 'additional'
                additional.mkdir()
                additional_skill = additional / '.ocean/skills/directory-fixture'
                additional_skill.mkdir(parents=True)
                (additional_skill / 'SKILL.md').write_text('---\nname: directory-fixture\ndescription: Added directory Skill\n---\nDIRECTORY_GUIDANCE\n')
                query('/permissions')
                wait(lambda s: 'Add a new rule' in s and 'Permissions:' in s, 'open permissions for directory grant')
                send(b'\x1b[C')
                wait(lambda s: 'Ocean will ask for confirmation' in s, 'directory flow Ask tab')
                send(b'\x1b[C')
                wait(lambda s: 'Ocean will reject requests' in s, 'directory flow Deny tab')
                send(b'\x1b[C')
                wait(lambda s: 'Original working directory' in s and 'Add directory' in s, 'Workspace tab')
                send(b'\x1b[B')
                wait(lambda s: re.search(r'❯\s+Add directory', s), 'workspace list focused')
                send(b'\r')
                wait(lambda s: 'Enter directory:' in s, 'directory input')
                send(str(root / 'addit').encode())
                wait(lambda s: 'additional/' in s and 'Tab complete' in s, 'directory completion')
                send(b'\t')
                wait(lambda s: 'Enter directory: ' + str(additional) + '/' in s, 'directory completed')
                send(b'\r')
                wait(lambda s: 'Yes, for this session' in s and 'Yes, and remember' in s, 'directory confirmation')
                send(b'\x1b[B')
                wait(lambda s: re.search(r'❯\s+Yes, for this session', s), 'session directory grant selected')
                send(b'\r')
                wait(lambda s: 'Original working directory' in s and str(additional) in s, 'directory grant visible')
                close_panel('workspace permission panel closed')
                assert not requests, 'directory grant UI called the model'
                check('/add-dir ' + str(additional), 'Session working directories: ' + str(additional))
                query('/skills')
                wait(lambda s: re.search(r'✓\s+directory-fixture', s) and 'Esc to close' in s, 'added directory Skill appears in live panel')
                close_panel('added directory Skills panel closed')
                check('/remove-dir ' + str(additional), 'Session working directories: (none)')
                query('/skills')
                wait(lambda s: 'No skills loaded' in s and 'Esc to close' in s, 'removed directory Skill no longer discoverable')
                close_panel('removed directory Skills panel closed')
                query('/resume')
                wait(lambda s: 'No conversations found to resume' in s, 'empty resume picker')
                close_panel('empty resume picker cancelled')
                check('/unregistered-fixture-command', 'Unknown command: /unregistered-fixture-command')
                query('/skills')
                wait(lambda s: 'Search skills' in s and 'Esc to close' in s, 'skills panel opened')
                close_panel('skills panel closed')
                query('/mcp')
                wait(lambda s: 'Manage MCP servers' in s and 'No MCP servers configured' in s, 'MCP panel opened')
                close_panel('MCP panel closed')
                assert not requests, 'slash commands or panels called the model'
                send(b'\x1b[A')
                wait(lambda s: re.search(r'❯\s+/mcp', s), 'recall latest slash command')
                send(b'\x1b[B')
                wait(lambda s: 'Type your query' in s, 'restore empty draft')
                send(b'\x12')
                wait(lambda s: 'Search prompts' in s, 'Ctrl-R history search')
                send(b'missing-fixture-model')
                wait(lambda s: '/model missing-fixture-model' in s and 'Preview' in s, 'history search match')
                close_panel('cancel history search')
                assert not requests, 'history navigation dispatched a model request'
                query('SLASH_SESSION_CASE')
                wait(lambda s: 'SLASH_SESSION_REPLY' in s and 'Type your query' in s, 'real session seed')
                assert len(requests) == 1
                # Exercise the actual App input router in the compiled native
                # terminal, not just the imperative ScrollBox handle.
                send(b'RS02_HISTORY_DRAFT')
                wait(lambda s: re.search(r'❯\s+RS02_HISTORY_DRAFT', s), 'draft before history browsing')
                send(b'\x1b[5~')
                wait(lambda s: 'HISTORY_TOP' in s and 'SLASH_SESSION_CASE' in s and 'RS02_HISTORY_DRAFT' in s, 'PageUp opens rich history with draft preserved')
                send(b'\x1b[6~')
                wait(lambda s: 'SLASH_SESSION_REPLY' in s and re.search(r'❯\s+RS02_HISTORY_DRAFT', s), 'PageDown returns to live composer')
                send(b'\x15')
                wait(lambda s: 'Type your query' in s, 'clear preserved draft')
                assert len(requests) == 1, 'history browsing dispatched a model request'
                print('PASS native PageUp/PageDown conversation history and composer draft preservation', flush=True)
                send(b'\x0f')
                wait(lambda s: 'Conversation record' in s and 'SLASH_SESSION_REPLY' in s and 'pty-fixture' in s, 'open detailed conversation record')
                send(b'\x1b[D')
                wait(lambda s: 'Conversation record' in s and 'SLASH_SESSION_CASE' in s, 'browse earlier user prompt')
                close_panel('close conversation record')
                assert len(requests) == 1, 'opening conversation record called the model'
                session_files = list((home / '.ocean/sessions').glob('*.json'))
                saved = [(file, read_session(file)) for file in session_files if not file.name.startswith('journal-')]
                original_file, original = next((file, session) for file, session in saved if 'SLASH_SESSION_CASE' in json.dumps(session.get('messages', [])))
                original_id = original['id']
                query('/new')
                match = wait(lambda s: re.search(r'Started session ([0-9a-f-]{36})', s), 'new session id')
                assert match.group(1) != original_id
                assert read_session(original_file)['messages'] == original['messages'], 'new session mutated prior conversation'
                wait(lambda s: 'Type your query' in s, 'new session composer')
                send(b'\x12')
                wait(lambda s: 'Search prompts' in s, 'cross-session history search')
                send(b'SLASH_SESSION_CASE')
                wait(lambda s: 'SLASH_SESSION_CASE' in s and 'Preview' in s, 'old session prompt visible')
                close_panel('cross-session history search cancelled')
                assert len(requests) == 1, 'cross-session history search called model'
                history_files = list((home / '.ocean').glob('history-*.jsonl'))
                assert len(history_files) == 1
                records = [json.loads(line) for line in history_files[0].read_text().splitlines()]
                assert any(r['display'] == 'SLASH_SESSION_CASE' and r['sessionId'] == original_id for r in records)
                assert any(r['display'] == '/mcp' for r in records)
                query('/resume')
                wait(lambda s: 'Search conversations' in s and 'SLASH_SESSION_CASE' in s, 'resume picker')
                send(b'SLASH_SESSION_CASE')
                wait(lambda s: 'SLASH_SESSION_CASE' in s and 'Ctrl+V preview' in s, 'resume search')
                send(b'\x16')
                wait(lambda s: 'Session preview:' in s and 'assistant: HISTORY_TOP' in s, 'resume preview')
                send(b'\r')
                wait(lambda s: 'Resumed ' in s and 'SLASH_SESSION_REPLY' in s and 'Type your query' in s, 'restored session content')
                assert len(requests) == 1, 'resume picker unexpectedly called model'
                check('/continue ' + original_id, 'Resumed ')
                check('/clear', 'Conversation cleared')
                assert read_session(original_file)['messages'] == [], 'clear did not persist'
                query('BASH_RULE_FIRST')
                wait(lambda s: "don't ask again for npm run fixture commands in this project" in re.sub(r'\s+', ' ', s), 'Bash persistent prefix choice')
                send(b'2')
                wait(lambda s: 'BASH_RULE_FIRST_COMPLETE' in s and 'Type your query' in s, 'Bash first actual receipt')
                assert 'Bash(npm run fixture:*)' in json.loads((workspace / '.ocean/settings.local.json').read_text())['allow']
                check('/new', 'Started session')
                for prompt, reply in [('BASH_RULE_SECOND', 'BASH_RULE_SECOND_COMPLETE'), ('BASH_READ_CASE', 'BASH_READ_COMPLETE')]:
                    query(prompt)
                    result = wait(lambda s: 'unexpected-approval' if 'Do you want to proceed?' in s else 'done' if reply in s and 'Type your query' in s else None, prompt)
                    assert result == 'done', 'repeated or read-only Bash command unexpectedly asked approval'
                print('PASS native persistent Bash prefix across sessions and actual read-only Bash result', flush=True)

                # Reuse the actual compiled Ink host, authenticated loopback provider,
                # and independent filesystem assertions. No paid requests or new runner.
                baseline = len(requests)
                assert baseline == 7
                check('/new', 'Started session')
                check('/debug', 'Earlier activity was not captured')
                query('DIAGNOSTICS_SEED_CASE')
                wait(lambda s: 'DIAGNOSTICS_SEED_REPLY' in s and 'Type your query' in s, 'diagnostic seed settled')
                assert len(requests) == baseline + 1
                # The pinned viewport can clip the heading. Verify the actual tail event.
                check('/debug tail', '"event":"trace.span"')
                check('/debug export', 'Session diagnostic bundle exported:')
                bundles = list(root.glob('ocean-diagnostic-export-*/diagnostics.json'))
                assert len(bundles) == 1
                bundle = json.loads(bundles[0].read_text())
                events = bundle['events']
                assert bundle['scope'] == 'session' and not bundle['truncated']
                assert {'api_query', 'provider.request', 'provider.headers', 'api_request', 'trace.span'} <= {e['event'] for e in events}
                scopes = {e['diagnosticScope'] for e in events}
                assert len(scopes) == 1 and re.fullmatch(r'[0-9a-f]{64}', next(iter(scopes)))
                assert 'DIAGNOSTICS_SEED_CASE' not in bundles[0].read_text()
                assert 'DIAGNOSTICS_SEED_REPLY' not in bundles[0].read_text()
                assert bundles[0].stat().st_mode & 0o777 == 0o600
                check('/debug perfetto', 'Session diagnostic bundle exported:')
                traces = list(root.glob('ocean-diagnostic-export-*/trace.json'))
                assert len(traces) == 1
                timeline = json.loads(traces[0].read_text())
                assert timeline['metadata']['scope'] == 'session'
                assert any(e['name'] == 'ocean.model.call' and e['ph'] == 'X' for e in timeline['traceEvents'])
                assert traces[0].stat().st_mode & 0o777 == 0o600
                check('/export ../escape', 'Invalid export filename')
                check('/export diagnostic-conversation.txt', 'Conversation exported to:')
                conversations = list(root.glob('ocean-conversation-export-*/diagnostic-conversation.txt'))
                assert len(conversations) == 1
                assert 'DIAGNOSTICS_SEED_CASE' in conversations[0].read_text()
                assert 'DIAGNOSTICS_SEED_REPLY' in conversations[0].read_text()
                assert conversations[0].stat().st_mode & 0o777 == 0o600
                query('/debug diagnose DIAGNOSTICS_DIAGNOSE_CASE')
                wait(lambda s: 'DIAGNOSTICS_DIAGNOSE_COMPLETE' in s and 'Type your query' in s, 'diagnosis model response')
                assert len(requests) == baseline + 2
                check('/new', 'Started session')
                check('/debug export', 'Session diagnostic bundle exported:')
                fresh = set(root.glob('ocean-diagnostic-export-*/diagnostics.json')) - set(bundles)
                assert len(fresh) == 1
                fresh_events = json.loads(fresh.pop().read_text())['events']
                assert all(e.get('diagnosticScope') not in scopes for e in fresh_events), 'previous session diagnostics leaked'
                print('PASS native Diagnostics activation, tail, export, Perfetto, conversation export, diagnosis and session isolation', flush=True)
                query('/logout')
                wait(lambda s: 'Successfully logged out from your Ocean account.' in s, 'slash logout')
                assert not creds.exists(), 'slash logout left credentials'
                assert len(requests) == baseline + 2, 'command dispatched an extra model request'
                deadline = time.monotonic() + 10
                while time.monotonic() < deadline:
                    pump()
                    result, status = os.waitpid(pid, os.WNOHANG)
                    if result:
                        reaped = True
                        assert os.waitstatus_to_exitcode(status) == 0
                        break
                assert reaped, 'slash logout did not exit'
                assert 'Not logged in' in command('status')
                print('PASS compiled CLI slash command and session state acceptance', flush=True)
                return

            raw_ready()
            send(b'REFERENCE_CASE @reference-')
            wait(lambda s: '@reference-fixture.txt' in s and 'File' in s, 'reference completion candidates')
            assert '@reference-ignored.txt' not in plain(trace[offset:]), 'gitignored file suggested'
            send(b'\t')
            wait(lambda s: re.search(r'❯\s+REFERENCE_CASE @reference-fixture.txt', s), 'reference selected by Tab')
            assert not requests, 'completion must not submit a model request'
            send(b'@range.txt#L2 @"space dir/second.txt" @"space dir/" @reference.png @reference.ipynb ')
            wait(lambda s: '@range.txt#L2' in s and 'space dir/' in s, 'multiple reference input')
            send(b'\r')
            wait(lambda s: 'REFERENCE_COMPLETE' in s and 'Type your query' in s, 'reference delivered to model')
            wait(lambda s: 'Read reference-fixture.txt' in s and 'Listed directory space dir/' in s, 'resolved attachment summaries visible')
            query('DENIED_REFERENCE_CASE @private/secret.txt ')
            wait(lambda s: 'Reference requires Read permission' in s and 'Type your query' in s, 'denied reference rejected')
            assert len(requests) == 1, 'denied reference must not reach model'
            # Default mode is Auto (workspace writes auto-allowed); the
            # approval/denial segments below verify the Manual prompt flow.
            query('/mode manual')
            wait(lambda s: 'Permission mode: Manual' in s and 'Type your query' in s, 'manual mode for approval segments')
            query('ALLOW_CASE')
            wait(lambda s: 'Do you want to proceed?' in s and re.search(r'❯\s+1\. Yes', s), 'allow prompt')
            assert not (workspace / 'allowed.txt').exists()
            send(b'1')
            wait(lambda s: 'ALLOW_COMPLETE' in s and 'Type your query' in s, 'allow result')
            assert (workspace / 'allowed.txt').read_text() == 'fixture content'
            query('DENY_CASE')
            wait(lambda s: 'Do you want to proceed?' in s and re.search(r'3\. No', s), 'deny prompt')
            send(b'3')
            # Explicit denial settles as a tool error receipt returned to the
            # model (fail-closed: the tool never executes), and the model
            # closes the turn. It does not interrupt the turn.
            wait(lambda s: 'Permission denied by host.' in s and 'DENY_COMPLETE' in s and 'Type your query' in s, 'deny settles as tool receipt')
            assert not (workspace / 'denied.txt').exists()
            assert len(requests) == 5, 'denial receipt must reach the model exactly once'
            query('/allowed-tools')
            wait(lambda s: 'Recently denied' in s and 'Tools recently denied by Ocean' in s and '✗' in s, 'real native denial in permissions')
            send(b'\r')
            wait(lambda s: 'Denied tool details' in s, 'real denied operation details')
            send(b'\x1b')
            wait(lambda s: 'Tools recently denied by Ocean' in s, 'return to denials list')
            close_panel('permissions dismissed after denial review')
            assert len(requests) == 5 and not (workspace / 'denied.txt').exists(), 'denial review must not grant or execute the tool'
            # Both OAuth modes need a fresh session for subsequent execution.
            query('/new')
            wait(lambda s: 'Started session ' in s and 'Type your query' in s, 'fresh session after denial')
            assert len(requests) == 5, 'creating a session must not contact the provider'
            if not BROWSER:
                # /new reset the session to the default Auto mode; the
                # DeepSeek segment verifies the Manual approval prompt.
                query('/mode manual')
                wait(lambda s: 'Permission mode: Manual' in s and 'Type your query' in s, 'manual mode for DeepSeek approval')
                query('/model deepseek-flash')
                wait(lambda s: 'Selected model: deepseek-flash' in s and 'Type your query' in s, 'native DeepSeek selected')
                before = len(requests)
                query('DEEPSEEK_APPROVAL_CASE')
                wait(lambda s: 'Do you want to proceed?' in s and re.search(r'❯\s+1\. Yes', s),
                     'fragmented DeepSeek tool approval')
                assert len(requests) == before + 1 and not (workspace / 'deepseek-approved.txt').exists()
                raw_ready()
                send(b'1')
                wait(lambda s: 'DEEPSEEK_APPROVAL_COMPLETE' in s and 'Type your query' in s,
                     'DeepSeek final response without another user prompt')
                assert len(requests) == before + 2 and model_ids[-2:] == ['deepseek-flash'] * 2
                assert (workspace / 'deepseek-approved.txt').read_text() == 'DEEPSEEK_FILE_73'
                saved = [read_session(file) for file in (home / '.ocean/sessions').glob('*.json')
                         if not file.name.startswith('journal-')]
                assert any('DEEPSEEK_APPROVAL_COMPLETE' in json.dumps(session['messages'])
                           and 'deepseek-approval-fixture' in json.dumps(session['messages'])
                           for session in saved)
                print('PASS native DeepSeek fragmented SSE, real approval, tool receipt and final reply', flush=True)
            # Exercise the actual compiled REPL while a real HTTP turn is
            # held open. Local slash command must remain between user turns.
            before = len(requests)
            query('QUEUE_HOLD_CASE')
            wait(lambda s: len(requests) == before + 1 and 'Type a follow-up to queue' in s, 'queue first active turn')
            query('QUEUE_NEXT_CASE')
            wait(lambda s: '1 pending' in s, 'queue first follow-up')
            query('QUEUE_BATCH_CASE')
            wait(lambda s: '2 pending' in s, 'queue second same-mode prompt')
            query('/status')
            wait(lambda s: '3 pending' in s, 'queue local command')
            query('QUEUE_LAST_CASE')
            wait(lambda s: '4 pending' in s, 'queue last follow-up')
            assert len(requests) == before + 1, 'queued input overtook active turn'
            send(b'\x07')
            wait(lambda s: 'Queue paused' in s, 'queue paused')
            queue_release.set()
            wait(lambda s: 'QUEUE_HOLD_REPLY' in s and 'Type your query' in s, 'first turn settled while queue paused')
            assert len(requests) == before + 1, 'paused queue dispatched'
            send(b'\x07')
            # A queued /status owns input until the user dismisses its panel.
            wait(lambda s: 'Tab Switch' in s and 'Esc Close' in s, 'queued status panel')
            send(b'\x1b')
            wait(lambda s: 'QUEUE_LAST_REPLY' in s and 'Type your query' in s, 'queue drained')
            assert len(requests) == before + 3, 'queue duplicated or lost a prompt'
            for messages, marker in zip(requests[before:], ('QUEUE_HOLD_CASE','QUEUE_BATCH_CASE','QUEUE_LAST_CASE')):
                user = next(m['content'] for m in reversed(messages) if m['role'] == 'user')
                assert marker in json.dumps(user), 'queue ordering changed'
            print('PASS compiled CLI guarded FIFO, pause/resume and slash isolation', flush=True)
            query('/exit')
            wait(lambda s: 'Resume this session with:' in s, 'session exit')
            deadline = time.monotonic() + 10
            while time.monotonic() < deadline:
                pump()
                result, status = os.waitpid(pid, os.WNOHANG)
                if result:
                    reaped = True
                    assert os.waitstatus_to_exitcode(status) == 0
                    break
            assert reaped, 'CLI failed to exit after authentication and interaction'
            sessions = list((home / '.ocean/sessions').glob('*.json'))
            persisted = [read_session(p) for p in sessions if not p.name.startswith('journal-')]
            assert any('ALLOW_CASE' in json.dumps(s.get('messages', [])) and 'DENY_CASE' in json.dumps(s.get('messages', [])) for s in persisted)
            assert any(all(marker in json.dumps(s.get('messages', [])) for marker in ('QUEUE_HOLD_REPLY','QUEUE_NEXT_REPLY','QUEUE_LAST_REPLY')) for s in persisted), 'queue replies were not committed to one session'
            identity = command('status')
            assert 'Logged In' in identity
            if BROWSER:
                assert os.environ['OCEAN_BROWSER_AUTH_WORK_ID'] in identity
            command('logout')
            assert not creds.exists()
            assert 'Not logged in' in command('status')
            print('PASS compiled CLI ' + ('Chromium and real Gateway OAuth' if BROWSER else 'fixture OAuth') + ', trust, approval/denial, tool effects, session exit and logout')
        finally:
            evidence = 'mcp-product' if MCP_ONLY else 'state-product' if STATE_ONLY else 'slash-product' if SLASH_ONLY else 'interactive-product'
            (OUTPUT / (evidence + '.ansi')).write_bytes(trace)
            (OUTPUT / (evidence + '.txt')).write_text(plain(trace), encoding='utf-8')
            if not reaped:
                try:
                    os.kill(pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                os.waitpid(pid, 0)
            os.close(fd)
            server.shutdown()
            server.server_close()
            thread.join(timeout=5)

if __name__ == '__main__':
    run()
