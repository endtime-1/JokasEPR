#!/usr/bin/env bash
# Applies every pending branch in order. A branch that is already on the server, or whose base is missing, prints "PATCH DOES NOT FIT - nothing changed" and the next one is tried. Nothing is deployed here.
cd /opt/jokas/app || exit 1
echo "==> ui-look-10"
git fetch -q origin ui-look-10 && git show FETCH_HEAD:infra/vps/apply-ui-look-10.sh | bash 2>&1 | grep -E 'applied|DOES NOT FIT|FAILED|fetch failed' | sed 's/^/    /'
echo "==> ui-look-11"
git fetch -q origin ui-look-11 && git show FETCH_HEAD:infra/vps/apply-ui-look-11.sh | bash 2>&1 | grep -E 'applied|DOES NOT FIT|FAILED|fetch failed' | sed 's/^/    /'
echo "==> soya-2"
git fetch -q origin soya-2 && git show FETCH_HEAD:infra/vps/apply-soya-2.sh | bash 2>&1 | grep -E 'applied|DOES NOT FIT|FAILED|fetch failed' | sed 's/^/    /'
echo "==> budget-alerts-1"
git fetch -q origin budget-alerts-1 && git show FETCH_HEAD:infra/vps/apply-budget-alerts-1.sh | bash 2>&1 | grep -E 'applied|DOES NOT FIT|FAILED|fetch failed' | sed 's/^/    /'
echo "==> alerts-quiet-1"
git fetch -q origin alerts-quiet-1 && git show FETCH_HEAD:infra/vps/apply-alerts-quiet-1.sh | bash 2>&1 | grep -E 'applied|DOES NOT FIT|FAILED|fetch failed' | sed 's/^/    /'
echo "==> terms-1"
git fetch -q origin terms-1 && git show FETCH_HEAD:infra/vps/apply-terms-1.sh | bash 2>&1 | grep -E 'applied|DOES NOT FIT|FAILED|fetch failed' | sed 's/^/    /'
echo "==> calendar-1"
git fetch -q origin calendar-1 && git show FETCH_HEAD:infra/vps/apply-calendar-1.sh | bash 2>&1 | grep -E 'applied|DOES NOT FIT|FAILED|fetch failed' | sed 's/^/    /'
echo "==> customer-analysis-1"
git fetch -q origin customer-analysis-1 && git show FETCH_HEAD:infra/vps/apply-customer-analysis-1.sh | bash 2>&1 | grep -E 'applied|DOES NOT FIT|FAILED|fetch failed' | sed 's/^/    /'
echo "==> supplier-analysis-1"
git fetch -q origin supplier-analysis-1 && git show FETCH_HEAD:infra/vps/apply-supplier-analysis-1.sh | bash 2>&1 | grep -E 'applied|DOES NOT FIT|FAILED|fetch failed' | sed 's/^/    /'
echo "==> finished. Nothing has been deployed yet."
