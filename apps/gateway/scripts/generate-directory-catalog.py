#!/usr/bin/env python3
"""Map a certified-directory export onto compact catalog rows.

Usage: generate-directory-catalog.py <export.json> <out.json>
Fixed endpoints become connection rows; hosted/channel endpoints
are client_review; entries without a fixed endpoint and pack-only
entries keep their component types for instruction mapping.
"""
import collections
import hashlib
import json
import re
import sys

CATMAP = {
    'engineering': 'code', 'marketing': 'sales-marketing',
    'sales': 'sales-marketing', 'finance': 'finance', 'legal': 'work',
    'operations': 'work', 'data': 'data', 'product': 'work',
    'it-security': 'infra', 'customer-support': 'communication',
    'hr': 'work', 'design': 'design',
}


SECRET_RE = re.compile(
    r'(zpka|sk|ghp|github_pat|xox[baprs]|AKIA)[-_A-Za-z0-9]{8,}')


def redact(text):
    return SECRET_RE.sub('[redacted]', text)


def slugify(s):
    return re.sub(r'[^a-z0-9]+', '-', (s or 'entry').lower()).strip('-')[:60] or 'entry'


def main():
    data = json.load(open(sys.argv[1]))
    if isinstance(data, dict):
        data = data['data']
    rows = []
    for e in data:
        comps = e.get('components') or []
        mcp = [c for c in comps if c['type'] == 'mcp_server']
        fixed = [c for c in mcp if (c.get('endpoint') or {}).get('type') == 'fixed']
        oneof = [c for c in mcp if (c.get('endpoint') or {}).get('type') == 'one_of']
        types = sorted(set(c['type'] for c in comps))
        endpoint = auth = restriction = None
        if fixed:
            c = fixed[0]
            endpoint = re.sub(
                r'([?&])(tracker|api_key|apikey|key|token)=[^&]*&?',
                r'\1', c['endpoint']['url']).rstrip('?&')
            auth = 'none' if c.get('sign_in') == 'none' else 'oauth-discovery'
            if (c.get('oauth_client') or {}).get('type') == 'customer_provided':
                auth, restriction = 'oauth-preregistered', 'preregistered_oauth'
            host = re.sub(r'https?://([^/]+).*', r'\1', endpoint)
            if host.endswith('.claude.com') or '/claude' in endpoint \
                    or 'claude-marketplace' in endpoint:
                restriction = 'client_review'
        elif oneof:
            # Region choice is not modelled yet: keep only the first
            # option as the endpoint so injection never fans out.
            opts = oneof[0]['endpoint'].get('options') or []
            if opts:
                endpoint = opts[0]['url']
                auth = 'none' if oneof[0].get('sign_in') == 'none' else 'oauth-discovery'
        elif mcp:
            restriction, auth = 'generated_endpoint', 'oauth-discovery'
            endpoint = 'https://example.invalid/mcp'
        elif 'desktop_extension' in types:
            restriction = 'local_app'
        else:
            restriction = 'local_package'
        summary = redact((e.get('summary') or e['name']).strip())[:280]
        desc = redact((e.get('description') or summary).strip())[:900]
        tools = sorted({t['name'] for c in mcp for t in c.get('tools') or []})[:64]
        links = e.get('links') or {}
        home = links.get('documentation') or links.get('homepage') \
            or (e.get('publisher') or {}).get('url')
        icons = (e.get('media') or {}).get('icons') or []
        icon = icons[0].get('url') if icons else None
        if icon and 'faviconV2' in icon:
            # Request a retina-sized source so list and detail
            # rendering stay sharp on high-density displays.
            icon = re.sub(r'([?&]size=)\d+', r'\g<1>128', icon)
        if not icon and (home or endpoint):
            host = re.sub(r'https?://([^/]+).*', r'\1', home or endpoint)
            if '.' in host and not host.endswith('.invalid'):
                icon = ('https://t0.gstatic.com/faviconV2?client=SOCIAL'
                        '&type=FAVICON&fallback_opts=TYPE,SIZE,URL'
                        f'&url=https://{host}&size=128')
        rows.append({
            'k': f"official.dir-{slugify(e.get('slug') or e['name'])}-"
                 f"{hashlib.sha1(e['id'].encode()).hexdigest()[:6]}",
            'n': e['name'][:120],
            'p': ((e.get('publisher') or {}).get('name') or 'Directory')[:120],
            's': summary, 'd': desc,
            'c': CATMAP.get((e.get('taxonomy') or {}).get('work_department'), 'work'),
            'e': endpoint, 'a': auth, 'r': restriction, 'f': types,
            't': tools, 'comp': [c['name'] for c in comps][:80],
            'tier': e.get('verified_tier'), 'h': home, 'i': icon,
            'added': e.get('added_time'),
            'tax': {k: (v if isinstance(v, list) else [v] if v else [])
                    for k, v in (e.get('taxonomy') or {}).items()},
        })
    json.dump(rows, open(sys.argv[2], 'w'), ensure_ascii=False, separators=(',', ':'))
    print(len(rows), collections.Counter(r['r'] for r in rows))


if __name__ == '__main__':
    main()
