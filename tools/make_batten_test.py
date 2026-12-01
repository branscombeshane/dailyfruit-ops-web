#!/usr/bin/env python3
"""Build batten-test/index.html: Batten's switch-over page (branscombecosting branch claude/batten-switch, which already
points at the Supabase server), for checking on copied data before the switch.
Usage: python3 -I tools/make_batten_test.py <path to that index.html>
Changes only: its scripts, icons and logo from costing.branscombe.co.za, no manifest (not installable), a red TEST strip,
noindex. Its new-version check only compares this page with itself."""
import re, sys, os
s = open(sys.argv[1], encoding='utf-8').read()
if 'cswxhdjnpnnfidouhcpd.supabase.co/functions/v1/batten' not in s:
    raise SystemExit('this page does not point at the Supabase batten server')
B = 'https://costing.branscombe.co.za/'
for a, b in [('src="batten-drawings.js"', 'src="' + B + 'batten-drawings.js"'), ('src="svg2pdf.umd.min.js"', 'src="' + B + 'svg2pdf.umd.min.js"'),
             ("fetch('branscombe-logo.png')", "fetch('" + B + "branscombe-logo.png')"), ('href="/favicon.ico"', 'href="' + B + 'favicon.ico"'),
             ('href="/icons/', 'href="' + B + 'icons/')]:
    if a not in s: raise SystemExit('not found: ' + a)
    s = s.replace(a, b)
s = re.sub(r'(src|href)="(batten-render\.js|branscombe-logo\.png)"', lambda m: m.group(1) + '="' + B + m.group(2) + '"', s)
s, n = re.subn(r'\s*<link rel="manifest"[^>]*>', '', s)
s, n = re.subn(r'<title>[^<]*</title>', '<title>TEST - Batten (new server)</title>\n<meta name="robots" content="noindex, nofollow">', s, count=1)
if n != 1: raise SystemExit('no <title>')
head_end = s.index('</head>')
body, n = re.subn(r'<body([^>]*)>', r'<body\1>\n<div style="position:fixed;bottom:0;left:0;right:0;z-index:99999;background:#c62828;color:#fff;font:600 12px/20px sans-serif;text-align:center;pointer-events:none;">TEST COPY on the new server - nothing here reaches the live Batten app</div>', s[head_end:], count=1)
if n != 1: raise SystemExit('no <body>')
s = s[:head_end] + body
os.makedirs('batten-test', exist_ok=True)
open('batten-test/index.html', 'w', encoding='utf-8').write(s)
print('batten-test/index.html written,', len(s), 'bytes')
