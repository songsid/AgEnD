#!/bin/sh
# M-4720: a BROWSER stand-in for the offline OAuth flow of mcp-auth-server.py. It follows /authorize's redirect to Claude
# Code's own loopback callback, as a person's browser would. Loopback only (the rig runs in a namespace with no network).
url=$1
next=$(curl -s -o /dev/null -w '%{redirect_url}' "$url")
[ -n "$next" ] && curl -s -o /dev/null "$next"
exit 0
