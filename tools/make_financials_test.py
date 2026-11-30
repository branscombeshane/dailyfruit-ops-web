#!/usr/bin/env python3
"""Build financials-test/index.html: the Financials site's switch-over release (DFMasterPrivate branch claude/supabase-switch,
which already points at the Supabase server), for checking on copied data before the switch.
Usage: python3 -I tools/make_financials_test.py <path to that index.html>
Changes only: icons from pckprd.dailyfruit.co.za, no manifest (not installable), a red TEST strip, noindex. Its
service worker and new-version check find nothing here and do nothing."""
import re, sys, os
s = open(sys.argv[1], encoding='utf-8').read()
if 'cswxhdjnpnnfidouhcpd.supabase.co/functions/v1/financials' not in s:
    raise SystemExit('this page does not point at the Supabase packing server')
s = s.replace('"icons/', '"https://master.dailyfruit.co.za/icons/').replace("'icons/", "'https://master.dailyfruit.co.za/icons/")
s, n = re.subn(r'\s*<link rel="manifest"[^>]*>', '', s)
s, n = re.subn(r'<title>[^<]*</title>', '<title>TEST - Financials (new server)</title>\n<meta name="robots" content="noindex, nofollow">', s, count=1)
if n != 1: raise SystemExit('no <title>')
head_end = s.index('</head>')
body, n = re.subn(r'<body([^>]*)>', r'<body\1>\n<div style="position:fixed;bottom:0;left:0;right:0;z-index:99999;background:#c62828;color:#fff;font:600 12px/20px sans-serif;text-align:center;pointer-events:none;">TEST COPY on the new server - nothing here reaches the live Financials app</div>', s[head_end:], count=1)
if n != 1: raise SystemExit('no <body>')
s = s[:head_end] + body
os.makedirs('financials-test', exist_ok=True)
open('financials-test/index.html', 'w', encoding='utf-8').write(s)
print('financials-test/index.html written,', len(s), 'bytes')
