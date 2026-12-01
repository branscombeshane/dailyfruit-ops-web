#!/usr/bin/env python3
"""Build blendid-test/index.html: Blendid's site (BlendidOps site/index.html) pointed at the Supabase server, for checking
on copied data before the switch.  Usage: python3 -I tools/make_blendid_test.py <path to BlendidOps/site/index.html>
Changes only: API_URL -> the Supabase blendid function, icons from ops.blendid.co.za, no manifest (not installable), a red
TEST strip, noindex. Its service worker and new-version check find nothing here and do nothing."""
import re, sys, os
s = open(sys.argv[1], encoding='utf-8').read()
s, n = re.subn(r"const APP_CONFIG = \{ API_URL: '[^']*' \};", "const APP_CONFIG = { API_URL: 'https://cswxhdjnpnnfidouhcpd.supabase.co/functions/v1/blendid' };", s)
if n != 1: raise SystemExit('no APP_CONFIG API_URL line')
s = s.replace('"icons/', '"https://ops.blendid.co.za/icons/').replace("'icons/", "'https://ops.blendid.co.za/icons/")
s, n = re.subn(r'\s*<link rel="manifest"[^>]*>', '', s)
s, n = re.subn(r'<title>[^<]*</title>', '<title>TEST - Blendid (new server)</title>\n<meta name="robots" content="noindex, nofollow">', s, count=1)
if n != 1: raise SystemExit('no <title>')
head_end = s.index('</head>')
body, n = re.subn(r'<body([^>]*)>', r'<body\1>\n<div style="position:fixed;bottom:0;left:0;right:0;z-index:99999;background:#c62828;color:#fff;font:600 12px/20px sans-serif;text-align:center;pointer-events:none;">TEST COPY on the new server - nothing here reaches the live Blendid app</div>', s[head_end:], count=1)
if n != 1: raise SystemExit('no <body>')
s = s[:head_end] + body
os.makedirs('blendid-test', exist_ok=True)
open('blendid-test/index.html', 'w', encoding='utf-8').write(s)
print('blendid-test/index.html written,', len(s), 'bytes')
