#!/usr/bin/env bash
# Applies the eight pending branches in order. One that is already on the server prints "PATCH DOES NOT FIT - nothing changed" and the next is tried. Nothing is deployed here.
cd /opt/jokas/app || exit 1
echo "==> documents-1"
git fetch -q origin documents-1 && git show FETCH_HEAD:infra/vps/apply-documents-1.sh | bash 2>&1 | grep -E 'applied|DOES NOT FIT|FAILED|fetch failed' | sed 's/^/    /'
echo "==> fin-documents-1"
git fetch -q origin fin-documents-1 && git show FETCH_HEAD:infra/vps/apply-fin-documents-1.sh | bash 2>&1 | grep -E 'applied|DOES NOT FIT|FAILED|fetch failed' | sed 's/^/    /'
echo "==> report-documents-1"
git fetch -q origin report-documents-1 && git show FETCH_HEAD:infra/vps/apply-report-documents-1.sh | bash 2>&1 | grep -E 'applied|DOES NOT FIT|FAILED|fetch failed' | sed 's/^/    /'
echo "==> snapshots-1"
git fetch -q origin snapshots-1 && git show FETCH_HEAD:infra/vps/apply-snapshots-1.sh | bash 2>&1 | grep -E 'applied|DOES NOT FIT|FAILED|fetch failed' | sed 's/^/    /'
echo "==> payroll-cost-centre-1"
git fetch -q origin payroll-cost-centre-1 && git show FETCH_HEAD:infra/vps/apply-payroll-cost-centre-1.sh | bash 2>&1 | grep -E 'applied|DOES NOT FIT|FAILED|fetch failed' | sed 's/^/    /'
echo "==> pos-inbox-cost-centre-1"
git fetch -q origin pos-inbox-cost-centre-1 && git show FETCH_HEAD:infra/vps/apply-pos-inbox-cost-centre-1.sh | bash 2>&1 | grep -E 'applied|DOES NOT FIT|FAILED|fetch failed' | sed 's/^/    /'
echo "==> documents-page-1"
git fetch -q origin documents-page-1 && git show FETCH_HEAD:infra/vps/apply-documents-page-1.sh | bash 2>&1 | grep -E 'applied|DOES NOT FIT|FAILED|fetch failed' | sed 's/^/    /'
echo "==> budget-level-1"
git fetch -q origin budget-level-1 && git show FETCH_HEAD:infra/vps/apply-budget-level-1.sh | bash 2>&1 | grep -E 'applied|DOES NOT FIT|FAILED|fetch failed' | sed 's/^/    /'
echo "==> finished. Nothing has been deployed yet."
